// PayPal Checkout (Orders v2) over plain fetch. Server-side create, capture and refund, plus webhook verification.
// Card details never touch this server: the client pays on PayPal's own page (PayPal account, debit or credit card).
// Credentials come from the environment only and are never logged or returned. USD only.
//   PAYPAL_CLIENT_ID, PAYPAL_CLIENT_SECRET, PAYPAL_ENV=sandbox|live (PAYPAL_MODE is still read), PAYPAL_WEBHOOK_ID
const { usd } = require("./paymentRules");

function configured() {
  return !!(process.env.PAYPAL_CLIENT_ID && process.env.PAYPAL_CLIENT_SECRET);
}

function isLive() {
  return String(process.env.PAYPAL_ENV || process.env.PAYPAL_MODE || "sandbox").trim().toLowerCase() === "live";
}

function base() {
  return isLive() ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com";
}

async function token() {
  const auth = Buffer.from(`${process.env.PAYPAL_CLIENT_ID}:${process.env.PAYPAL_CLIENT_SECRET}`).toString("base64");
  const res = await fetch(`${base()}/v1/oauth2/token`, {
    method: "POST",
    headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=client_credentials",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new Error("PayPal sign-in failed");
  return data.access_token;
}

// -> { ok, status, data }. requestId makes a repeated call return the first result instead of acting twice.
async function api(method, path, body, requestId) {
  const t = await token();
  const headers = { Authorization: `Bearer ${t}`, "Content-Type": "application/json" };
  if (requestId) headers["PayPal-Request-Id"] = String(requestId).slice(0, 100);
  const res = await fetch(`${base()}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  return { ok: !!res.ok, status: res.status, data: data || {} };
}

// A short message that is safe to show an admin: PayPal's own words, never our credentials.
function problem(r, fallback) {
  const d = r.data || {};
  const detail = Array.isArray(d.details) && d.details[0] ? (d.details[0].description || d.details[0].issue) : null;
  return String(detail || d.message || d.name || fallback).slice(0, 300);
}

// amountCents: the server's figure. customId: our Payment id, returned on the capture so we can match it.
async function createOrder({ amountCents, description, customId, returnUrl, cancelUrl, requestId }) {
  const r = await api("POST", "/v2/checkout/orders", {
    intent: "CAPTURE",
    purchase_units: [{
      custom_id: customId,
      description: String(description || "AuraMed").slice(0, 120),
      amount: { currency_code: "USD", value: usd(amountCents) },
    }],
    // The experience context goes under payment_source.paypal, which is the supported Orders v2 shape.
    // Order-level application_context is deprecated and live PayPal rejects landing_page GUEST_CHECKOUT in it
    // outright (400 INVALID_PARAMETER_VALUE on /application_context/landing_page, see CLAUDE.md). Here it is
    // accepted: landing_page GUEST_CHECKOUT puts the card form first, so a buyer with no PayPal account sees
    // "Pay with Debit or Credit Card" rather than the login box, and user_action PAY_NOW keeps the final
    // button "Pay Now". This shape answers 200 with a "payer-action" link rather than 201 with "approve",
    // which is why the link lookup below accepts either.
    payment_source: {
      paypal: {
        experience_context: {
          return_url: returnUrl, cancel_url: cancelUrl,
          landing_page: "GUEST_CHECKOUT", user_action: "PAY_NOW", shipping_preference: "NO_SHIPPING",
        },
      },
    },
  }, requestId);
  const link = (r.data.links || []).find((l) => l.rel === "approve" || l.rel === "payer-action");
  // Carry PayPal's own words so a rejected order is diagnosable from the log. Everything here comes from the
  // response body (status, name, debug_id, details); our credentials and the access token are never in it.
  if (!r.ok || !r.data.id || !link) {
    const d = r.data || {};
    const name = d.name ? String(d.name).slice(0, 60) : (r.ok ? "NO_APPROVAL_LINK" : "UNKNOWN");
    const dbg = d.debug_id ? ` debug_id=${String(d.debug_id).slice(0, 40)}` : "";
    const why = problem(r, r.ok ? "the response carried no approval link" : "PayPal gave no reason");
    throw new Error(`PayPal could not start the payment (HTTP ${r.status} ${name}${dbg}): ${why}`);
  }
  return { id: r.data.id, approvalUrl: link.href };
}

// Captures an approved order. Repeating it with the same requestId is safe.
// -> { completed: boolean, capture: { id, amountCents, currency, customId } | null, error? }
async function captureOrder(orderId, requestId) {
  const r = await api("POST", `/v2/checkout/orders/${encodeURIComponent(orderId)}/capture`, null, requestId);
  const order = r.data;
  const cap = order.purchase_units && order.purchase_units[0] && order.purchase_units[0].payments
    && order.purchase_units[0].payments.captures && order.purchase_units[0].payments.captures[0];
  if (!r.ok || order.status !== "COMPLETED" || !cap || cap.status !== "COMPLETED") {
    return { completed: false, capture: null, error: problem(r, "The payment was not completed") };
  }
  const value = cap.amount && cap.amount.value != null ? String(cap.amount.value) : "";
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value);
  const amountCents = m ? Number(m[1]) * 100 + Number((m[2] || "").padEnd(2, "0") || 0) : NaN;
  return {
    completed: true,
    capture: { id: cap.id || null, amountCents, currency: cap.amount && cap.amount.currency_code, customId: cap.custom_id || (order.purchase_units[0] && order.purchase_units[0].custom_id) || null },
  };
}

// Refunds part or all of a capture. requestId (and customId) identify the action, so a repeat refunds nothing more.
// -> { ok: true, status: "COMPLETED" | "PENDING", refundId } | { ok: false, error }
async function refundCapture(captureId, amountCents, { requestId, customId, note } = {}) {
  const r = await api("POST", `/v2/payments/captures/${encodeURIComponent(captureId)}/refund`, {
    amount: { value: usd(amountCents), currency_code: "USD" },
    custom_id: customId ? String(customId).slice(0, 127) : undefined,
    note_to_payer: note ? String(note).slice(0, 255) : undefined,
  }, requestId);
  const status = r.data.status;
  if (r.ok && (status === "COMPLETED" || status === "PENDING")) return { ok: true, status, refundId: r.data.id || null };
  return { ok: false, error: problem(r, status ? `PayPal refund status: ${status}` : "PayPal did not accept the refund") };
}

// Asks PayPal whether a webhook really came from PayPal. Without PAYPAL_WEBHOOK_ID nothing is trusted.
async function verifyWebhook(headers, event) {
  const webhookId = process.env.PAYPAL_WEBHOOK_ID;
  if (!webhookId || !configured()) return false;
  const h = (k) => headers[k] || headers[k.toLowerCase()];
  try {
    const r = await api("POST", "/v1/notifications/verify-webhook-signature", {
      auth_algo: h("paypal-auth-algo"), cert_url: h("paypal-cert-url"), transmission_id: h("paypal-transmission-id"),
      transmission_sig: h("paypal-transmission-sig"), transmission_time: h("paypal-transmission-time"),
      webhook_id: webhookId, webhook_event: event,
    });
    return r.ok && r.data.verification_status === "SUCCESS";
  } catch (err) {
    return false;
  }
}

module.exports = { configured, isLive, createOrder, captureOrder, refundCapture, verifyWebhook };
