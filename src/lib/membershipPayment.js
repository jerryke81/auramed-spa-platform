// Payment adapter for membership purchases.
//   - PayPal is used only when PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET are set.
//   - Otherwise the MANUAL adapter is used: the purchase stays PENDING and the
//     team activates it after payment (admin > Members > "Mark paid and activate").
// Both return plain objects, so routes never branch on provider details.

function paypalConfigured() {
  return !!(process.env.PAYPAL_CLIENT_ID && process.env.PAYPAL_CLIENT_SECRET);
}

function paypalBase() {
  return process.env.PAYPAL_MODE === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com";
}

async function paypalToken() {
  const auth = Buffer.from(`${process.env.PAYPAL_CLIENT_ID}:${process.env.PAYPAL_CLIENT_SECRET}`).toString("base64");
  const res = await fetch(`${paypalBase()}/v1/oauth2/token`, {
    method: "POST",
    headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=client_credentials",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new Error("PayPal sign-in failed");
  return data.access_token;
}

const manual = {
  name: "MANUAL",
  // -> { method, ref: null, approvalUrl: null }
  async createCheckout() {
    return { method: "MANUAL", ref: null, approvalUrl: null };
  },
};

const paypal = {
  name: "PAYPAL",
  // m: { id, tier, months, priceUsd (string "25.00") }; urls: { returnUrl, cancelUrl }
  async createCheckout(m, urls) {
    const token = await paypalToken();
    const res = await fetch(`${paypalBase()}/v2/checkout/orders`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        intent: "CAPTURE",
        purchase_units: [{
          custom_id: m.id,
          description: `AuraMed ${m.tier} membership, ${m.months} month${m.months === 1 ? "" : "s"}`,
          amount: { currency_code: "USD", value: String(m.priceUsd) },
        }],
        application_context: { return_url: urls.returnUrl, cancel_url: urls.cancelUrl, user_action: "PAY_NOW" },
      }),
    });
    const order = await res.json().catch(() => ({}));
    const link = (order.links || []).find((l) => l.rel === "approve" || l.rel === "payer-action");
    if (!res.ok || !order.id || !link) throw new Error("PayPal could not start the payment");
    return { method: "PAYPAL", ref: order.id, approvalUrl: link.href };
  },
  // Captures an approved order and checks it really is paid and for the right amount.
  // -> { paid: boolean }
  async capture(ref, expectedUsd) {
    const token = await paypalToken();
    const res = await fetch(`${paypalBase()}/v2/checkout/orders/${encodeURIComponent(ref)}/capture`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    });
    const order = await res.json().catch(() => ({}));
    if (!res.ok || order.status !== "COMPLETED") return { paid: false };
    const cap = order.purchase_units && order.purchase_units[0] && order.purchase_units[0].payments
      && order.purchase_units[0].payments.captures && order.purchase_units[0].payments.captures[0];
    const amountOk = !!cap && cap.status === "COMPLETED" && cap.amount && cap.amount.currency_code === "USD"
      && String(cap.amount.value) === String(expectedUsd);
    return { paid: amountOk };
  },
};

function getAdapter() {
  return paypalConfigured() ? paypal : manual;
}

module.exports = { getAdapter, paypalConfigured, manual, paypal };
