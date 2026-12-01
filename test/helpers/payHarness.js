// Shared setup for the payment tests: the routes on a local port, an in-memory database, and a stateful PayPal and
// Brevo mock. No network, no real mail, no real money. Require this BEFORE anything that loads the routes.
const assert = require("node:assert/strict");

process.env.JWT_SECRET = "test-secret";
process.env.JWT_EXPIRES_IN = "1h";
process.env.SITE_URL = "https://site.example.test";
process.env.ADMIN_SITE_URL = "https://site.example.test";
process.env.PAYPAL_ENV = "sandbox";
delete process.env.MAIL_TEST_RECIPIENT;

const { emptyDb, install } = require("./fakePrisma");
const db = emptyDb();
install(db);

const express = require("express");
require("express-async-errors");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/api/payments", require("../../src/routes/payments"));
app.use("/api/bookings", require("../../src/routes/bookings"));
app.use("/api/account", require("../../src/routes/account"));
app.use("/api/coupons", require("../../src/routes/coupons"));
app.use("/api/cancellations", require("../../src/routes/cancellations"));
app.use("/api/notices", require("../../src/routes/notices"));
app.use("/api/sessions", require("../../src/routes/sessions"));
app.use("/api/dashboard", require("../../src/routes/dashboard"));
app.use("/api/memberships", require("../../src/routes/memberships"));
app.use("/api/products", require("../../src/routes/products"));
app.use("/api/gift-cards", require("../../src/routes/giftCards"));
app.use("/api/shipping-regions", require("../../src/routes/shippingRegions"));
app.use("/api/shop", require("../../src/routes/shop"));
app.use("/api/orders", require("../../src/routes/orders"));
app.use((err, req, res, next) => { res.status(500).json({ error: "Internal server error" }); });

let base, server;
async function listen() { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; return base; }
function close() { server.close(); }

const realFetch = global.fetch;

// ---------- PayPal + Brevo mock ----------
const pp = {
  orders: new Map(),      // id -> { amount, customId, requestId }
  captures: new Map(),    // order id -> capture
  refunds: [],            // actual refunds made (a repeated request id is not added again)
  refundByRequest: new Map(),
  calls: [],              // every PayPal request: { method, path, body, requestId }
  emails: [],             // Brevo payloads
  seq: 0,
};
const ctl = { failRefund: false, failCapture: false, captureAmount: null, webhookValid: true, brevoDown: false };

function resetMock() {
  pp.orders.clear(); pp.captures.clear(); pp.refunds.length = 0; pp.refundByRequest.clear(); pp.calls.length = 0; pp.emails.length = 0; pp.seq = 0;
  Object.assign(ctl, { failRefund: false, failCapture: false, captureAmount: null, webhookValid: true, brevoDown: false });
}

const reply = (obj, ok = true, status = 200) => ({ ok, status, json: async () => obj });

global.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith(base)) return realFetch(url, opts);
  const body = opts.body && typeof opts.body === "string" && opts.body.startsWith("{") ? JSON.parse(opts.body) : null;
  const h = opts.headers || {};
  if (u.includes("api.brevo.com") || u.includes("brevo")) {
    if (ctl.brevoDown) throw new Error("brevo down");
    pp.emails.push(body);
    return reply({ messageId: "m" + pp.emails.length });
  }
  if (!u.includes("paypal.com")) throw new Error("unexpected fetch " + u);
  const path = u.replace(/^https:\/\/api-m\.(sandbox\.)?paypal\.com/, "");
  const requestId = h["PayPal-Request-Id"] || null;
  if (path === "/v1/oauth2/token") return reply({ access_token: "tkn" });
  pp.calls.push({ method: opts.method, path, body, requestId });

  if (path === "/v2/checkout/orders") {
    const id = "ORD-" + (++pp.seq);
    const unit = body.purchase_units[0];
    pp.orders.set(id, { amount: unit.amount.value, currency: unit.amount.currency_code, customId: unit.custom_id, requestId });
    // Mirrors live PayPal for the payment_source.paypal.experience_context shape we send: HTTP 200 with a
    // "payer-action" link, not 201 with "approve". Verified against api-m.paypal.com on 2026-12-01.
    // (test/clientMember.test.js keeps its own mock returning "approve", so both rels stay covered.)
    return reply({ id, status: "PAYER_ACTION_REQUIRED", links: [{ rel: "payer-action", href: "https://paypal.test/approve/" + id }] }, true, 200);
  }
  let m = /^\/v2\/checkout\/orders\/([^/]+)\/capture$/.exec(path);
  if (m) {
    const order = pp.orders.get(m[1]);
    if (!order) return reply({ name: "RESOURCE_NOT_FOUND" }, false, 404);
    if (ctl.failCapture) return reply({ name: "UNPROCESSABLE_ENTITY", details: [{ issue: "INSTRUMENT_DECLINED", description: "The card was declined." }] }, false, 422);
    if (!pp.captures.has(m[1])) pp.captures.set(m[1], { id: "CAP-" + m[1].split("-")[1], status: "COMPLETED", amount: { currency_code: "USD", value: ctl.captureAmount || order.amount }, custom_id: order.customId });
    const cap = pp.captures.get(m[1]);
    return reply({ id: m[1], status: "COMPLETED", purchase_units: [{ custom_id: order.customId, payments: { captures: [cap] } }] }, true, 201);
  }
  m = /^\/v2\/payments\/captures\/([^/]+)\/refund$/.exec(path);
  if (m) {
    if (ctl.failRefund) return reply({ name: "UNPROCESSABLE_ENTITY", details: [{ issue: "INSUFFICIENT_FUNDS", description: "The merchant account has too little balance for this refund." }] }, false, 422);
    if (requestId && pp.refundByRequest.has(requestId)) return reply(pp.refundByRequest.get(requestId), true, 201);
    const refund = { id: "RF-" + (pp.refunds.length + 1), status: "COMPLETED" };
    pp.refunds.push({ id: refund.id, captureId: m[1], amount: body.amount.value, customId: body.custom_id, requestId });
    if (requestId) pp.refundByRequest.set(requestId, refund);
    return reply(refund, true, 201);
  }
  if (path === "/v1/notifications/verify-webhook-signature") return reply({ verification_status: ctl.webhookValid ? "SUCCESS" : "FAILURE" });
  throw new Error("unexpected PayPal call " + path);
};

// ---------- helpers ----------
const tok = (sub, role) => jwt.sign({ sub, role }, process.env.JWT_SECRET, { expiresIn: "1h" });
const SUPER = () => tok("a1", "SUPER_ADMIN");
const STAFF = () => tok("s1", "STAFF");
const CLIENT = (id = "c1") => tok(id, "CLIENT");

async function call(method, path, { token, body, headers } = {}) {
  const res = await realFetch(base + path, {
    method, redirect: "manual",
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: "Bearer " + token } : {}), ...(headers || {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch (e) {}
  return { status: res.status, json, text, location: res.headers.get("location") };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const settle = () => sleep(120); // fire-and-forget emails finish

const dateFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" });
const dayPlus = (n) => dateFmt.format(new Date(Date.now() + n * 86400e3));

function reset({ payments = true, price = 120 } = {}) {
  for (const k of Object.keys(db)) db[k].length = 0;
  resetMock();
  process.env.EMAIL_ENABLED = "true"; process.env.BREVO_API_KEY = "k"; process.env.MAIL_FROM_EMAIL = "from@example.test";
  process.env.PAYPAL_CLIENT_ID = "id"; process.env.PAYPAL_CLIENT_SECRET = "secret"; process.env.PAYPAL_WEBHOOK_ID = "WH-1";
  if (payments) process.env.PAYMENTS_ENABLED = "true"; else delete process.env.PAYMENTS_ENABLED;
  db.member.push({ id: "c1", firstName: "Amina", lastName: "Otieno", email: "amina@example.test", mobile: "555-0101", passwordHash: "H", loyaltyPoints: 0 });
  db.member.push({ id: "c2", firstName: "Brian", lastName: "Kamau", email: "brian@example.test", mobile: "555-0102", passwordHash: "H", loyaltyPoints: 0 });
  db.treatment.push({ id: "t1", name: "Hydrafacial", durationValue: 60, durationUnit: "MINUTES", costUsd: price });
  db.adminUser.push({ id: "a1", name: "Grace Admin", email: "admin@example.test", role: "SUPER_ADMIN", passwordHash: "x" });
  db.adminUser.push({ id: "s1", name: "Sam Staff", email: "staff@example.test", role: "STAFF", passwordHash: "x" });
}

const requestBody = (extra = {}) => ({ treatmentId: "t1", requestedDate: dayPlus(7), requestedTime: "15:00", notificationChannel: "email", ...extra });

// A booking with a paid deposit, set up the real way (start, then PayPal return).
async function payDeposit(over = {}, memberId = "c1") {
  const start = await call("POST", "/api/payments/deposit/start", { token: CLIENT(memberId), body: requestBody(over) });
  assert.equal(start.status, 201, JSON.stringify(start.json));
  const orderId = [...pp.orders.keys()].pop();
  const ret = await call("GET", "/api/payments/deposit/return?token=" + orderId);
  return { start, orderId, ret, booking: db.booking[db.booking.length - 1] };
}

function webhook(type, resource, id = "EVT-" + Math.random().toString(36).slice(2)) {
  return call("POST", "/api/payments/paypal/webhook", { body: { id, event_type: type, resource }, headers: { "paypal-transmission-id": "t", "paypal-transmission-sig": "s", "paypal-transmission-time": "now", "paypal-cert-url": "https://paypal.test/cert", "paypal-auth-algo": "SHA256withRSA" } });
}

module.exports = { db, pp, ctl, listen, close, call, tok, SUPER, STAFF, CLIENT, reset, requestBody, payDeposit, webhook, settle, sleep, dayPlus };
