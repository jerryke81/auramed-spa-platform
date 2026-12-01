// Deposits: amounts, the PayPal flow, idempotency, tampering, the off switch, webhooks, decline refunds, role limits.
// PayPal and Brevo are mocked (test/helpers/payHarness.js): no network, no real mail, no real money.
const test = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helpers/payHarness");
const { db, pp, ctl, call, SUPER, STAFF, CLIENT, reset, requestBody, payDeposit, webhook, settle } = H;
const rules = require("../src/lib/paymentRules");

test.before(H.listen);
test.after(H.close);

// ---------- the money maths (pure) ----------

test("amounts are whole cents: the deposit is 25% rounded half up, and the coupon comes off the price first", () => {
  const d = (price, pct) => rules.depositAmounts(price, pct);
  assert.deepEqual(d(12000), { priceCents: 12000, discountCents: 0, discountedCents: 12000, depositCents: 3000, balanceCents: 9000 });
  assert.equal(d(9999).depositCents, 2500, "24.9975 rounds to 25.00");
  assert.equal(d(1010).depositCents, 253, "2.525 rounds half up to 2.53");
  assert.equal(d(3333).depositCents, 833, "8.3325 rounds to 8.33");
  assert.equal(d(1).depositCents, 0);
  assert.equal(d(2).depositCents, 1, "0.5 cent rounds up");
  const withCoupon = d(12000, 20);
  assert.equal(withCoupon.discountCents, 2400);
  assert.equal(withCoupon.discountedCents, 9600);
  assert.equal(withCoupon.depositCents, 2400, "25% of the discounted price");
  assert.equal(withCoupon.balanceCents, 7200);
  assert.equal(d(12000, 100).depositCents, 0);
  assert.equal(rules.usd(5), "0.05");
  assert.equal(rules.usd(12345), "123.45");
  assert.equal(rules.toCents("120"), 12000);
  assert.equal(rules.toCents(19.99), 1999);
  assert.equal(rules.toCents(0.1 + 0.2), 30, "float noise does not leak into cents");
});

test("the cancellation refund is the deposit less 10% of the deposit, 10% rounded half up", () => {
  const r = rules.cancellationRefund;
  assert.deepEqual(r(3000), { depositCents: 3000, feeCents: 300, refundCents: 2700 });
  assert.deepEqual(r(2505), { depositCents: 2505, feeCents: 251, refundCents: 2254 });
  assert.deepEqual(r(5), { depositCents: 5, feeCents: 1, refundCents: 4 });
  assert.deepEqual(r(0), { depositCents: 0, feeCents: 0, refundCents: 0 });
  for (const c of [1, 7, 99, 1234, 99999]) { const x = r(c); assert.equal(x.feeCents + x.refundCents, c, "nothing is lost or invented"); }
});

// ---------- the deposit flow ----------

test("starting a deposit: the server works out the amount, makes a PENDING payment and a PayPal order, and books nothing yet", async () => {
  reset();
  const r = await call("POST", "/api/payments/deposit/start", { token: CLIENT(), body: requestBody() });
  assert.equal(r.status, 201);
  assert.equal(r.json.mode, "PAYPAL");
  assert.equal(r.json.approvalUrl, "https://paypal.test/approve/ORD-1");
  assert.equal(r.json.depositUsd, "30.00");
  assert.equal(r.json.balanceUsd, "90.00");
  assert.equal(r.json.priceUsd, "120.00");
  assert.equal(db.booking.length, 0, "no request exists before the deposit is paid");
  assert.equal(db.payment.length, 1);
  const p = db.payment[0];
  assert.equal(p.status, "PENDING"); assert.equal(p.kind, "DEPOSIT"); assert.equal(p.amountCents, 3000); assert.equal(p.memberId, "c1");
  assert.equal(pp.orders.get("ORD-1").amount, "30.00");
  assert.equal(pp.orders.get("ORD-1").currency, "USD");
  assert.equal(pp.orders.get("ORD-1").customId, p.id);
  assert.equal(p.providerRef, "ORD-1");
  assert.ok(!JSON.stringify(r.json).includes("tax"), "no tax lines");
});

test("amounts sent by the browser are ignored", async () => {
  reset();
  const r = await call("POST", "/api/payments/deposit/start", { token: CLIENT(), body: requestBody({ amount: "0.01", depositCents: 1, depositUsd: "0.01", priceUsd: "1.00", discountPercent: 99, costUsd: 1 }) });
  assert.equal(r.status, 201);
  assert.equal(pp.orders.get("ORD-1").amount, "30.00");
  assert.equal(db.payment[0].amountCents, 3000);
});

test("guest card checkout is asked for under payment_source.paypal.experience_context, never in application_context", async () => {
  reset();
  const r = await call("POST", "/api/payments/deposit/start", { token: CLIENT(), body: requestBody() });
  assert.equal(r.status, 201);
  const create = pp.calls.find((c) => c.method === "POST" && c.path === "/v2/checkout/orders");
  assert.ok(create, "an order was created");
  // Live PayPal answers 400 INVALID_PARAMETER_VALUE for landing_page inside application_context (commit
  // e16692f took the whole checkout down that way), and accepts it here. So both halves are asserted:
  // the deprecated block is absent, and the whole experience_context is pinned so a stray or lost field fails.
  assert.equal(create.body.application_context, undefined, "the deprecated application_context is not sent");
  assert.deepEqual(create.body.payment_source.paypal.experience_context, {
    return_url: "https://site.example.test/api/payments/deposit/return",
    cancel_url: "https://site.example.test/api/payments/deposit/cancel",
    landing_page: "GUEST_CHECKOUT",
    user_action: "PAY_NOW",
    shipping_preference: "NO_SHIPPING",
  });
  // Unchanged by the guest-checkout switch: intent, the amount and the custom id.
  assert.equal(create.body.intent, "CAPTURE");
  assert.deepEqual(create.body.purchase_units[0].amount, { currency_code: "USD", value: "30.00" });
  assert.equal(create.body.purchase_units[0].custom_id, db.payment[0].id);
  // This shape returns "payer-action" rather than "approve". Both are accepted, and the client still gets a link.
  assert.match(r.json.approvalUrl, /^https:\/\//);
});

// Without this, every PayPal rejection looked identical in the log and the reason was lost.
test("a non-2xx PayPal response throws and logs its status, error name, debug id and reason, never a secret", async () => {
  reset();
  const real = global.fetch;
  const realErr = console.error;
  const logged = [];
  console.error = (...a) => { logged.push(a.map((x) => (x && x.stack) || String(x)).join(" ")); };
  global.fetch = async (url, opts) => (String(url).endsWith("/v2/checkout/orders")
    ? {
      ok: false, status: 422, json: async () => ({
        name: "UNPROCESSABLE_ENTITY",
        message: "The requested action could not be performed.",
        debug_id: "d1f2e3c4b5a6",
        details: [{ field: "/application_context/landing_page", issue: "LANDING_PAGE_NOT_SUPPORTED", description: "The landing page is not supported for this merchant." }],
      }),
    }
    : real(url, opts));
  try {
    const r = await call("POST", "/api/payments/deposit/start", { token: CLIENT(), body: requestBody() });
    assert.equal(r.status, 502);
    assert.match(r.json.error, /could not start the payment/, "the client still sees the same plain message");
    const line = logged.find((l) => l.includes("could not start a PayPal order"));
    assert.ok(line, "the failure was logged");
    assert.match(line, /HTTP 422/, "the status is logged");
    assert.match(line, /UNPROCESSABLE_ENTITY/, "PayPal's error name is logged");
    assert.match(line, /debug_id=d1f2e3c4b5a6/, "the debug id is logged, for PayPal support");
    assert.match(line, /not supported for this merchant/, "PayPal's own reason is logged");
    assert.ok(!/secret|tkn|Bearer|Basic |CLIENT_SECRET/.test(line), "no credentials or token in the log");
    assert.equal(db.payment[0].status, "FAILED");
    assert.equal(db.booking.length, 0);
  } finally { global.fetch = real; console.error = realErr; }
});

test("a 2xx PayPal response with no approval link also throws, and says so", async () => {
  reset();
  const real = global.fetch;
  const realErr = console.error;
  const logged = [];
  console.error = (...a) => { logged.push(a.map((x) => (x && x.stack) || String(x)).join(" ")); };
  global.fetch = async (url, opts) => (String(url).endsWith("/v2/checkout/orders")
    ? { ok: true, status: 201, json: async () => ({ id: "ORD-NOLINK", status: "PAYER_ACTION_REQUIRED", links: [{ rel: "self", href: "https://api-m.sandbox.paypal.com/x" }] }) }
    : real(url, opts));
  try {
    const r = await call("POST", "/api/payments/deposit/start", { token: CLIENT(), body: requestBody() });
    assert.equal(r.status, 502);
    const line = logged.find((l) => l.includes("could not start a PayPal order"));
    assert.ok(line, "the failure was logged");
    assert.match(line, /HTTP 201 NO_APPROVAL_LINK/);
    assert.match(line, /carried no approval link/);
    assert.equal(db.payment[0].status, "FAILED");
    assert.equal(db.booking.length, 0);
  } finally { global.fetch = real; console.error = realErr; }
});

test("with payments on, a request cannot be made without a deposit: POST /api/bookings answers 402", async () => {
  reset();
  const r = await call("POST", "/api/bookings", { token: CLIENT(), body: requestBody() });
  assert.equal(r.status, 402);
  assert.equal(r.json.code, "DEPOSIT_REQUIRED");
  assert.equal(db.booking.length, 0);
});

test("PayPal returns the client: the deposit is captured, checked, and ONLY THEN is the request created and the team told", async () => {
  reset();
  const { ret, booking } = await payDeposit();
  assert.equal(ret.status, 302);
  assert.equal(ret.location, "/account/dashboard.html?deposit=paid");
  assert.ok(booking, "the request exists");
  assert.equal(booking.status, "PENDING");
  assert.equal(booking.memberId, "c1");
  assert.equal(booking.guestEmail, "amina@example.test", "contact details come from the account");
  const p = db.payment[0];
  assert.equal(p.status, "PAID"); assert.equal(p.bookingId, booking.id); assert.equal(p.draft, null, "the stored request is dropped once used");
  assert.equal(p.captureId, "CAP-1"); assert.ok(p.capturedAt);
  await settle();
  const subjects = pp.emails.map((e) => e.subject);
  assert.ok(subjects.some((s) => /new booking request|new request|appointment request/i.test(s)) || pp.emails.length >= 2, "staff and client emails went out as before: " + subjects.join(" | "));
  assert.ok(pp.emails.some((e) => e.to[0].email === "amina@example.test"), "the client got their request-received email");
});

test("returning twice, and the webhook as well, creates ONE request and captures ONCE", async () => {
  reset();
  const { orderId, booking } = await payDeposit();
  for (let i = 0; i < 3; i++) assert.equal((await call("GET", "/api/payments/deposit/return?token=" + orderId)).location, "/account/dashboard.html?deposit=paid");
  const w = await webhook("CHECKOUT.ORDER.APPROVED", { id: orderId });
  assert.equal(w.status, 200);
  const w2 = await webhook("PAYMENT.CAPTURE.COMPLETED", { id: "CAP-1", supplementary_data: { related_ids: { order_id: orderId } } });
  assert.equal(w2.status, 200);
  assert.equal(db.booking.length, 1, "one request");
  assert.equal(db.payment.length, 1);
  assert.equal(db.payment[0].bookingId, booking.id);
  assert.equal(pp.orders.size, 1);
  const captureCalls = pp.calls.filter((c) => c.path.endsWith("/capture"));
  assert.ok(captureCalls.every((c) => c.requestId === captureCalls[0].requestId), "every capture carries the same PayPal request id");
});

test("the return and the webhook arriving at the same moment still make exactly one request", async () => {
  reset();
  const start = await call("POST", "/api/payments/deposit/start", { token: CLIENT(), body: requestBody() });
  assert.equal(start.status, 201);
  const results = await Promise.all([
    call("GET", "/api/payments/deposit/return?token=ORD-1"),
    webhook("CHECKOUT.ORDER.APPROVED", { id: "ORD-1" }),
    call("GET", "/api/payments/deposit/return?token=ORD-1"),
    webhook("PAYMENT.CAPTURE.COMPLETED", { id: "CAP-1", supplementary_data: { related_ids: { order_id: "ORD-1" } } }),
  ]);
  assert.ok(results.every((r) => r.status === 200 || r.status === 302));
  assert.equal(db.booking.length, 1);
  assert.equal(db.payment[0].status, "PAID");
  assert.equal(db.payment[0].bookingId, db.booking[0].id);
});

test("a declined or incomplete payment creates nothing, and the payment stays PENDING", async () => {
  reset();
  await call("POST", "/api/payments/deposit/start", { token: CLIENT(), body: requestBody() });
  ctl.failCapture = true;
  const ret = await call("GET", "/api/payments/deposit/return?token=ORD-1");
  assert.equal(ret.location, "/appointment.html?deposit=failed");
  assert.equal(db.booking.length, 0);
  assert.equal(db.payment[0].status, "PENDING");
  ctl.failCapture = false; // they try again on PayPal and it works
  assert.equal((await call("GET", "/api/payments/deposit/return?token=ORD-1")).location, "/account/dashboard.html?deposit=paid");
  assert.equal(db.booking.length, 1);
});

test("PayPal capturing a different amount than the deposit creates nothing and is flagged for a person to check", async () => {
  reset();
  await call("POST", "/api/payments/deposit/start", { token: CLIENT(), body: requestBody() });
  ctl.captureAmount = "1.00";
  const ret = await call("GET", "/api/payments/deposit/return?token=ORD-1");
  assert.equal(ret.location, "/appointment.html?deposit=failed");
  assert.equal(db.booking.length, 0);
  assert.equal(db.payment[0].status, "REVIEW");
  assert.ok(db.notice.some((n) => n.kind === "PAYMENT_ATTENTION" && n.audience === "SUPER_ADMIN"));
  assert.ok(!db.notice.some((n) => /\$|\d+\.\d\d/.test(n.body)), "notices carry no amounts");
});

test("an unknown PayPal token does nothing; closing PayPal frees the request", async () => {
  reset();
  assert.equal((await call("GET", "/api/payments/deposit/return?token=nope")).location, "/appointment.html?deposit=failed");
  assert.equal((await call("GET", "/api/payments/deposit/return")).location, "/appointment.html?deposit=failed");
  await call("POST", "/api/payments/deposit/start", { token: CLIENT(), body: requestBody({ notes: "private note" }) });
  assert.ok(db.payment[0].draft.includes("private note"), "kept only while the client is paying");
  const c = await call("GET", "/api/payments/deposit/cancel?token=ORD-1");
  assert.equal(c.location, "/appointment.html?deposit=cancelled");
  assert.equal(db.payment[0].status, "EXPIRED");
  assert.equal(db.payment[0].draft, null, "the stored request is dropped");
  // after cancelling, a late return does not capture
  assert.equal((await call("GET", "/api/payments/deposit/return?token=ORD-1")).location, "/appointment.html?deposit=failed");
  assert.equal(pp.calls.filter((c2) => c2.path.endsWith("/capture")).length, 0);
});

test("an invalid request is refused before any payment or PayPal order exists", async () => {
  reset();
  const past = await call("POST", "/api/payments/deposit/start", { token: CLIENT(), body: requestBody({ requestedDate: "2020-01-01" }) });
  assert.equal(past.status, 400);
  const noTreatment = await call("POST", "/api/payments/deposit/start", { token: CLIENT(), body: requestBody({ treatmentId: "nope" }) });
  assert.equal(noTreatment.status, 400);
  assert.equal(db.payment.length, 0);
  assert.equal(pp.orders.size, 0);
});

test("a payment that cannot become a request (treatment removed while paying) is refunded in full automatically", async () => {
  reset();
  await call("POST", "/api/payments/deposit/start", { token: CLIENT(), body: requestBody() });
  db.treatment.length = 0; // gone before the client came back
  const ret = await call("GET", "/api/payments/deposit/return?token=ORD-1");
  assert.equal(ret.location, "/appointment.html?deposit=refunded");
  assert.equal(db.booking.length, 0);
  assert.equal(pp.refunds.length, 1);
  assert.equal(pp.refunds[0].amount, "30.00");
  assert.equal(db.payment[0].status, "REFUNDED");
  assert.equal(db.payment[0].refundedCents, 3000);
  assert.ok(db.notice.some((n) => n.kind === "PAYMENT_ATTENTION"));
});

test("when PayPal cannot start the order the client is told, nothing is left behind, and no card data or secret is stored", async () => {
  reset();
  const real = global.fetch;
  global.fetch = async (url, opts) => (String(url).endsWith("/v2/checkout/orders") ? { ok: false, status: 500, json: async () => ({ name: "INTERNAL_SERVER_ERROR" }) } : real(url, opts));
  try {
    const r = await call("POST", "/api/payments/deposit/start", { token: CLIENT(), body: requestBody() });
    assert.equal(r.status, 502);
    assert.match(r.json.error, /could not start the payment/);
    assert.equal(db.payment[0].status, "FAILED");
    assert.equal(db.payment[0].draft, null);
    assert.equal(db.booking.length, 0);
  } finally { global.fetch = real; }
  const dump = JSON.stringify(db.payment);
  assert.ok(!/secret|"tkn"|card/i.test(dump), "no secrets or card data in stored payments");
});

test("rounding on a real price: $99.99 asks PayPal for exactly 25.00", async () => {
  reset({ price: 99.99 });
  const r = await call("POST", "/api/payments/deposit/start", { token: CLIENT(), body: requestBody() });
  assert.equal(r.json.depositUsd, "25.00");
  assert.equal(r.json.balanceUsd, "74.99");
  assert.equal(pp.orders.get("ORD-1").amount, "25.00");
});

test("a zero deposit (free treatment) creates the request straight away without PayPal", async () => {
  reset({ price: 0 });
  const r = await call("POST", "/api/payments/deposit/start", { token: CLIENT(), body: requestBody() });
  assert.equal(r.status, 201);
  assert.equal(r.json.mode, "NO_DEPOSIT");
  assert.equal(db.booking.length, 1);
  assert.equal(pp.orders.size, 0);
});

// ---------- the switch ----------

test("with PAYMENTS_ENABLED off the site behaves as before: no deposit, bookings made directly, payment routes closed", async () => {
  reset({ payments: false });
  assert.equal((await call("GET", "/api/payments/config")).json.enabled, false);
  assert.equal((await call("POST", "/api/payments/quote", { token: CLIENT(), body: { treatmentId: "t1" } })).status, 404);
  assert.equal((await call("POST", "/api/payments/deposit/start", { token: CLIENT(), body: requestBody() })).status, 404);
  const direct = await call("POST", "/api/bookings", { token: CLIENT(), body: requestBody() });
  assert.equal(direct.status, 201, "a request is made with no payment");
  assert.equal(direct.json.status, "PENDING");
  assert.equal(db.payment.length, 0);
  assert.equal(pp.calls.length, 0, "PayPal is never contacted");
  const me = await call("GET", "/api/account/me", { token: CLIENT() });
  assert.deepEqual(me.json.bookings[0].cancel, { available: false });
  // switch on but credentials missing: still no deposit, with a clear answer
  process.env.PAYMENTS_ENABLED = "true"; delete process.env.PAYPAL_CLIENT_SECRET;
  assert.equal((await call("GET", "/api/payments/config")).json.enabled, false);
  assert.equal((await call("POST", "/api/payments/deposit/start", { token: CLIENT(), body: requestBody() })).status, 503);
});

test("the config says payments are on only when the switch AND the credentials are there", async () => {
  reset();
  const c = (await call("GET", "/api/payments/config")).json;
  assert.equal(c.enabled, true);
  assert.equal(c.depositPercent, 25);
});

test("payment routes need the right login: no token 401, an admin token cannot start a client deposit", async () => {
  reset();
  assert.equal((await call("POST", "/api/payments/quote", { body: { treatmentId: "t1" } })).status, 401);
  assert.equal((await call("POST", "/api/payments/deposit/start", { body: requestBody() })).status, 401);
  assert.equal((await call("POST", "/api/payments/deposit/start", { token: SUPER(), body: requestBody() })).status, 403);
  assert.equal((await call("POST", "/api/payments/quote", { token: STAFF(), body: { treatmentId: "t1" } })).status, 403);
});

test("the quote shows the deposit and the balance, from the server's own figures", async () => {
  reset();
  const q = await call("POST", "/api/payments/quote", { token: CLIENT(), body: { treatmentId: "t1" } });
  assert.equal(q.status, 200);
  assert.deepEqual([q.json.priceUsd, q.json.depositUsd, q.json.balanceUsd, q.json.discountUsd], ["120.00", "30.00", "90.00", "0.00"]);
  assert.equal((await call("POST", "/api/payments/quote", { token: CLIENT(), body: { treatmentId: "nope" } })).status, 400);
});

// ---------- webhooks ----------

test("a webhook PayPal cannot confirm is refused and changes nothing", async () => {
  reset();
  await call("POST", "/api/payments/deposit/start", { token: CLIENT(), body: requestBody() });
  ctl.webhookValid = false;
  const w = await webhook("CHECKOUT.ORDER.APPROVED", { id: "ORD-1" });
  assert.equal(w.status, 400);
  assert.equal(db.booking.length, 0);
  delete process.env.PAYPAL_WEBHOOK_ID; ctl.webhookValid = true;
  assert.equal((await webhook("CHECKOUT.ORDER.APPROVED", { id: "ORD-1" })).status, 400, "without a webhook id nothing is trusted");
});

test("the approval webhook alone (the client never came back) captures the deposit and creates the request; a repeated event id is skipped", async () => {
  reset();
  await call("POST", "/api/payments/deposit/start", { token: CLIENT(), body: requestBody() });
  const w = await webhook("CHECKOUT.ORDER.APPROVED", { id: "ORD-1" }, "EVT-A");
  assert.equal(w.status, 200);
  assert.equal(db.booking.length, 1);
  assert.equal(db.payment[0].status, "PAID");
  const again = await webhook("CHECKOUT.ORDER.APPROVED", { id: "ORD-1" }, "EVT-A");
  assert.equal(again.json.duplicate, true);
  assert.equal(db.booking.length, 1);
  assert.equal(db.paymentEvent.length, 1);
});

test("a denied capture webhook fails the pending payment and frees its coupon", async () => {
  reset();
  db.coupon.push({ id: "k1", code: "SAVE20", percent: 20, isActive: true });
  await call("POST", "/api/payments/deposit/start", { token: CLIENT(), body: requestBody({ couponCode: "save20" }) });
  assert.ok(db.coupon[0].reservedUntil, "reserved while paying");
  await webhook("PAYMENT.CAPTURE.DENIED", { supplementary_data: { related_ids: { order_id: "ORD-1" } } });
  assert.equal(db.payment[0].status, "FAILED");
  assert.equal(db.payment[0].draft, null);
  assert.equal(db.coupon[0].reservedUntil, null);
  assert.equal(db.booking.length, 0);
});

test("a refund made in the PayPal dashboard is recorded; this system's own refunds are not counted twice", async () => {
  reset();
  const { booking } = await payDeposit();
  const link = { rel: "up", href: "https://api-m.sandbox.paypal.com/v2/payments/captures/CAP-1" };
  await webhook("PAYMENT.CAPTURE.REFUNDED", { id: "RF-X", amount: { value: "10.00" }, links: [link] });
  assert.equal(db.payment[0].refundedCents, 1000);
  assert.equal(db.payment[0].status, "PARTIALLY_REFUNDED");
  await webhook("PAYMENT.CAPTURE.REFUNDED", { id: "RF-X", amount: { value: "10.00" }, links: [link] }, "EVT-OTHER");
  assert.equal(db.payment[0].refundedCents, 1000, "same refund id: not added again");
  await webhook("PAYMENT.CAPTURE.REFUNDED", { id: "RF-OURS", custom_id: "cancel:abc", amount: { value: "5.00" }, links: [link] });
  assert.equal(db.payment[0].refundedCents, 1000, "a refund carrying our own key is ignored");
  assert.ok(booking);
});

// ---------- decline = full refund ----------

test("declining a request refunds the deposit in full, once, and the client is told", async () => {
  reset();
  const { booking } = await payDeposit();
  await settle(); pp.emails.length = 0;
  const r = await call("PATCH", `/api/bookings/${booking.id}/decline`, { token: SUPER() });
  assert.equal(r.status, 200);
  assert.equal(r.json.status, "DECLINED");
  assert.deepEqual([r.json.refund.status, r.json.refund.amountUsd], ["REFUNDED", "30.00"]);
  assert.equal(pp.refunds.length, 1);
  assert.equal(pp.refunds[0].amount, "30.00");
  assert.equal(pp.refunds[0].requestId, `decline:${booking.id}`);
  assert.equal(db.payment[0].status, "REFUNDED");
  assert.equal(db.payment[0].refundedCents, 3000);
  await settle();
  const mail = pp.emails.find((e) => e.to[0].email === "amina@example.test");
  assert.ok(mail, "the client got the decline email");
  assert.match(mail.htmlContent, /refunded your deposit of \$30\.00 in full/);
  // declining again changes nothing and refunds nothing more
  const again = await call("PATCH", `/api/bookings/${booking.id}/decline`, { token: SUPER() });
  assert.equal(again.json.refund.status, "NONE");
  assert.equal(pp.refunds.length, 1);
});

test("Staff can decline, and the refund happens, but Staff are not shown the amount", async () => {
  reset();
  const { booking } = await payDeposit();
  const r = await call("PATCH", `/api/bookings/${booking.id}/decline`, { token: STAFF() });
  assert.equal(r.json.refund.status, "REFUNDED");
  assert.ok(!("amountUsd" in r.json.refund));
  assert.ok(!r.text.includes("30.00"));
  assert.equal(pp.refunds.length, 1);
});

test("if the decline refund fails the admin is told, the booking is still declined, and declining again retries it", async () => {
  reset();
  const { booking } = await payDeposit();
  ctl.failRefund = true;
  const r = await call("PATCH", `/api/bookings/${booking.id}/decline`, { token: SUPER() });
  assert.equal(r.status, 200);
  assert.equal(r.json.status, "DECLINED");
  assert.equal(r.json.refund.status, "FAILED");
  assert.match(r.json.refund.message, /refund failed/i);
  assert.match(r.json.refund.message, /too little balance/);
  assert.equal(pp.refunds.length, 0);
  assert.equal(db.payment[0].status, "PAID");
  assert.match(db.payment[0].note, /Refund after decline failed/);
  assert.ok(db.notice.some((n) => n.kind === "PAYMENT_ATTENTION" && n.audience === "SUPER_ADMIN"));
  ctl.failRefund = false;
  const retry = await call("PATCH", `/api/bookings/${booking.id}/decline`, { token: SUPER() });
  assert.equal(retry.json.refund.status, "REFUNDED");
  assert.equal(pp.refunds.length, 1);
  assert.equal(db.payment[0].refundedCents, 3000);
});

test("declining a booking with no deposit (made while payments were off) refunds nothing and works as before", async () => {
  reset({ payments: false });
  const made = await call("POST", "/api/bookings", { token: CLIENT(), body: requestBody() });
  const r = await call("PATCH", `/api/bookings/${made.json.id}/decline`, { token: STAFF() });
  assert.equal(r.status, 200);
  assert.equal(r.json.status, "DECLINED");
  assert.equal(r.json.refund.status, "NONE");
  assert.equal(pp.calls.length, 0);
});

// ---------- the Payments page data ----------

test("every online payment appears in the Payments list, Super Admin only, with no stored request, notes or secrets", async () => {
  reset();
  await payDeposit({ notes: "I am allergic to nuts" });
  const second = await call("POST", "/api/payments/deposit/start", { token: CLIENT("c2"), body: requestBody({ notes: "second private note" }) });
  assert.equal(second.status, 201);
  assert.equal((await call("GET", "/api/payments", { token: STAFF() })).status, 403);
  assert.equal((await call("GET", "/api/payments", { token: CLIENT() })).status, 403);
  assert.equal((await call("GET", "/api/payments")).status, 401);
  const list = await call("GET", "/api/payments", { token: SUPER() });
  assert.equal(list.status, 200);
  assert.equal(list.json.length, 2);
  const paid = list.json.find((p) => p.status === "PAID");
  assert.deepEqual([paid.type, paid.client, paid.amountUsd, paid.refundedUsd, paid.requestCreated], ["Deposit", "Amina Otieno", "30.00", "0.00", true]);
  for (const bad of ["allergic", "second private note", "draft", "passwordHash", "secret", "guestEmail"]) assert.ok(!list.text.includes(bad), "list must not contain " + bad);
});

test("an online payment cannot be marked paid by hand", async () => {
  reset();
  await call("POST", "/api/payments/deposit/start", { token: CLIENT(), body: requestBody() });
  const r = await call("POST", `/api/payments/${db.payment[0].id}/capture`, { token: SUPER(), body: { providerRef: "x" } });
  assert.equal(r.status, 409);
  assert.equal(db.payment[0].status, "PENDING");
});

test("dashboard revenue is net of refunds (a cancellation keeps its fee), and unfinished checkouts are not counted as owed", () => {
  const net = rules.netCents;
  assert.equal(net({ amountCents: 3000, refundedCents: 0 }), 3000);
  assert.equal(net({ amountCents: 3000, refundedCents: 2700 }), 300, "the 10% fee is what stays");
  assert.equal(net({ amountCents: 3000, refundedCents: 3000 }), 0, "a full refund (decline) is no revenue");
  assert.equal(net({ amountUsd: 19.99 }), 1999, "older rows have no cents column");
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "../src/routes/dashboard.js"), "utf8");
  assert.match(src, /status: { in: PAID_LIKE }/, "revenue reads paid and refunded payments");
  assert.match(src, /status: "PENDING", kind: null/, "only manual payments count as pending");
});
