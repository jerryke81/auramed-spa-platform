// Cancellation requests: the 48-hour rule, nothing cancelled until the Super Admin confirms, the refund (deposit less 10%
// of the deposit) through PayPal, a failed refund leaving the booking alone, and who can see what.
const test = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helpers/payHarness");
const { db, pp, ctl, call, SUPER, STAFF, CLIENT, reset, payDeposit, settle } = H;
const rules = require("../src/lib/paymentRules");
const { listSessions } = require("../src/lib/sessions");

test.before(H.listen);
test.after(H.close);

const HOUR = 3600e3;
// A booking with a paid $30.00 deposit, moved to start `hours` from now.
async function booked(hours = 24 * 7, status = "CONFIRMED", memberId = "c1") {
  const { booking } = await payDeposit({}, memberId);
  booking.requestedDatetime = new Date(Date.now() + hours * HOUR);
  booking.status = status;
  await settle(); pp.emails.length = 0;
  return booking;
}
const ask = (id, token = CLIENT()) => call("POST", `/api/account/bookings/${id}/cancel-request`, { token });

// ---------- the 48-hour rule ----------

test("eligibility: at least 48 hours away is allowed, even 1 minute under is not, and only PENDING or CONFIRMED bookings", () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const at = (ms, status = "CONFIRMED") => rules.cancellationEligibility({ status, requestedDatetime: new Date(now.getTime() + ms) }, now);
  assert.equal(at(48 * HOUR).ok, true, "exactly 48 hours");
  assert.equal(at(48 * HOUR + 1).ok, true);
  assert.deepEqual(at(48 * HOUR - 1), { ok: false, reason: "TOO_LATE" });
  assert.equal(at(47 * HOUR + 59 * 60e3).ok, false);
  assert.equal(at(24 * HOUR).ok, false);
  assert.equal(at(-HOUR).ok, false, "already started");
  assert.equal(at(100 * HOUR, "PENDING").ok, true);
  for (const st of ["DECLINED", "CANCELLED", "COMPLETED"]) assert.deepEqual(at(100 * HOUR, st), { ok: false, reason: "STATUS" });
});

test("a client can ask to cancel 7 days ahead: a pending request is made, NOTHING is cancelled, and only the Super Admin is told", async () => {
  reset();
  const b = await booked();
  const r = await ask(b.id);
  assert.equal(r.status, 201);
  assert.equal(r.json.refundUsd, "27.00", "the client is shown what they would get back");
  assert.equal(db.booking[0].status, "CONFIRMED", "the booking is untouched");
  assert.equal(db.cancellationRequest.length, 1);
  assert.deepEqual([db.cancellationRequest[0].status, db.cancellationRequest[0].openKey, db.cancellationRequest[0].depositCents], ["PENDING", b.id, 3000]);
  assert.equal(pp.refunds.length, 0, "no money moves until confirmed");
  // in-app notice for the Super Admin only
  const n = db.notice.find((x) => x.kind === "CANCELLATION_REQUEST");
  assert.ok(n); assert.equal(n.audience, "SUPER_ADMIN");
  const staffList = await call("GET", "/api/notices", { token: STAFF() });
  assert.ok(!staffList.json.items.some((i) => i.kind === "CANCELLATION_REQUEST"), "Staff do not see it");
  const adminList = await call("GET", "/api/notices", { token: SUPER() });
  assert.ok(adminList.json.items.some((i) => i.kind === "CANCELLATION_REQUEST"));
  // email to the Super Admin only, with the refund shown
  await settle();
  const mails = pp.emails.filter((e) => /asked to cancel/.test(e.subject));
  assert.deepEqual(mails.map((m) => m.to[0].email), ["admin@example.test"]);
  assert.match(mails[0].htmlContent, /\$27\.00/);
});

test("inside 48 hours there is no cancel option: the API refuses and the account page says so", async () => {
  reset();
  const b = await booked(47);
  const r = await ask(b.id);
  assert.equal(r.status, 409);
  assert.equal(r.json.code, "TOO_LATE");
  assert.match(r.json.error, /48 hours/);
  assert.match(r.json.error, /reschedule/i, "points to the existing reschedule-once");
  assert.equal(db.cancellationRequest.length, 0);
  const me = await call("GET", "/api/account/me", { token: CLIENT() });
  const c = me.json.bookings[0].cancel;
  assert.deepEqual([c.available, c.canRequest, c.reason], [true, false, "TOO_LATE"]);
  assert.equal(me.json.bookings[0].canReschedule, true, "the existing reschedule is unchanged");
});

test("the account page offers cancelling, with the refund, only when allowed and not already asked", async () => {
  reset();
  const b = await booked();
  let me = (await call("GET", "/api/account/me", { token: CLIENT() })).json.bookings[0].cancel;
  assert.deepEqual([me.canRequest, me.refundUsd, me.feeUsd, me.feePercent], [true, "27.00", "3.00", 10]);
  await ask(b.id);
  me = (await call("GET", "/api/account/me", { token: CLIENT() })).json.bookings[0].cancel;
  assert.deepEqual([me.canRequest, me.requested], [false, true]);
});

test("asking twice is refused; another client's booking and a finished booking cannot be asked about; payments off closes it", async () => {
  reset();
  const b = await booked();
  assert.equal((await ask(b.id)).status, 201);
  assert.equal((await ask(b.id)).status, 409, "one open request per booking");
  assert.equal(db.cancellationRequest.length, 1);
  assert.equal((await ask(b.id, CLIENT("c2"))).status, 404, "someone else's booking looks like it does not exist");
  assert.equal((await ask("nope")).status, 404);
  assert.equal((await call("POST", `/api/account/bookings/${b.id}/cancel-request`)).status, 401);
  assert.equal((await ask(b.id, STAFF())).status, 403);
  const done = await booked(24 * 7, "DECLINED");
  assert.equal((await ask(done.id)).status, 409);
  process.env.PAYMENTS_ENABLED = "false";
  assert.equal((await ask(b.id)).status, 404, "with the switch off there is no online cancelling at all");
});

// ---------- the Super Admin's view ----------

test("the Super Admin sees each pending request with the exact refund; Staff, clients and logged-out callers cannot", async () => {
  reset();
  const b = await booked();
  await ask(b.id);
  const list = await call("GET", "/api/cancellations?status=PENDING", { token: SUPER() });
  assert.equal(list.status, 200);
  assert.equal(list.json.length, 1);
  const x = list.json[0];
  assert.deepEqual([x.depositUsd, x.feeUsd, x.refundUsd, x.feePercent], ["30.00", "3.00", "27.00", 10]);
  assert.equal(x.client.name, "Amina Otieno");
  assert.equal(x.booking.treatment, "Hydrafacial");
  for (const t of [STAFF(), CLIENT(), H.tok("sp1", "SPECIALIST")]) assert.equal((await call("GET", "/api/cancellations", { token: t })).status, 403);
  assert.equal((await call("GET", "/api/cancellations")).status, 401);
  for (const path of ["confirm", "reject"]) {
    assert.equal((await call("POST", `/api/cancellations/${x.id}/${path}`, { token: STAFF() })).status, 403);
    assert.equal((await call("POST", `/api/cancellations/${x.id}/${path}`, { token: CLIENT() })).status, 403);
  }
  assert.equal(db.cancellationRequest[0].status, "PENDING");
});

// ---------- confirm ----------

test("confirming refunds the deposit less 10% through PayPal, cancels the booking, logs who and when, and emails the client", async () => {
  reset();
  const b = await booked();
  await ask(b.id);
  const reqId = db.cancellationRequest[0].id;
  const r = await call("POST", `/api/cancellations/${reqId}/confirm`, { token: SUPER() });
  assert.equal(r.status, 200);
  assert.deepEqual([r.json.refundUsd, r.json.feeUsd], ["27.00", "3.00"]);
  assert.equal(pp.refunds.length, 1);
  assert.equal(pp.refunds[0].amount, "27.00");
  assert.equal(pp.refunds[0].captureId, "CAP-1");
  assert.equal(pp.refunds[0].requestId, `cancel:${reqId}`, "an idempotency key, so a repeat cannot pay twice");
  assert.equal(db.booking[0].status, "CANCELLED");
  const q = db.cancellationRequest[0];
  assert.deepEqual([q.status, q.openKey, q.refundCents, q.decidedById], ["CONFIRMED", null, 2700, "a1"]);
  assert.ok(q.decidedAt);
  assert.deepEqual([db.payment[0].status, db.payment[0].refundedCents], ["PARTIALLY_REFUNDED", 2700]);
  assert.equal(db.paymentRefund.length, 1);
  await settle();
  const mail = pp.emails.find((e) => e.to[0].email === "amina@example.test");
  assert.ok(mail, "the client was emailed");
  assert.match(mail.subject, /cancelled/);
  assert.match(mail.htmlContent, /refunded \$27\.00/);
  assert.match(mail.htmlContent, /10 percent cancellation fee of \$3\.00/);
  const done = await call("GET", "/api/cancellations", { token: SUPER() });
  assert.deepEqual([done.json[0].status, done.json[0].decidedBy, done.json[0].refundUsd], ["CONFIRMED", "Grace Admin", "27.00"]);
});

test("confirming twice (or two admins at once) refunds once", async () => {
  reset();
  const b = await booked();
  await ask(b.id);
  const id = db.cancellationRequest[0].id;
  const both = await Promise.all([call("POST", `/api/cancellations/${id}/confirm`, { token: SUPER() }), call("POST", `/api/cancellations/${id}/confirm`, { token: SUPER() })]);
  assert.deepEqual(both.map((x) => x.status).sort(), [200, 409]);
  assert.equal(pp.refunds.length, 1);
  assert.equal(db.paymentRefund.length, 1);
  assert.equal(db.payment[0].refundedCents, 2700);
  assert.equal((await call("POST", `/api/cancellations/${id}/confirm`, { token: SUPER() })).status, 409);
  assert.equal(pp.refunds.length, 1);
});

test("a failed PayPal refund is shown to the admin, the booking stays uncancelled, and trying again works", async () => {
  reset();
  const b = await booked();
  await ask(b.id);
  const id = db.cancellationRequest[0].id;
  ctl.failRefund = true;
  const r = await call("POST", `/api/cancellations/${id}/confirm`, { token: SUPER() });
  assert.equal(r.status, 502);
  assert.equal(r.json.code, "REFUND_FAILED");
  assert.match(r.json.error, /could not refund/);
  assert.match(r.json.error, /too little balance/, "PayPal's reason is shown, not hidden");
  assert.match(r.json.error, /NOT been cancelled/);
  assert.equal(db.booking[0].status, "CONFIRMED");
  assert.deepEqual([db.cancellationRequest[0].status, db.cancellationRequest[0].openKey], ["PENDING", b.id]);
  assert.match(db.cancellationRequest[0].lastError, /too little balance/);
  assert.equal(db.payment[0].refundedCents, 0);
  const list = await call("GET", "/api/cancellations?status=PENDING", { token: SUPER() });
  assert.match(list.json[0].lastError, /too little balance/, "the failure is on the page");
  await settle();
  assert.ok(!pp.emails.some((e) => /cancelled/.test(e.subject)), "the client is not told it is cancelled");
  ctl.failRefund = false;
  const again = await call("POST", `/api/cancellations/${id}/confirm`, { token: SUPER() });
  assert.equal(again.status, 200);
  assert.equal(db.booking[0].status, "CANCELLED");
  assert.equal(pp.refunds.length, 1);
  assert.equal(db.cancellationRequest[0].lastError, null);
});

test("a booking with no deposit is cancelled with nothing to refund and PayPal is not contacted", async () => {
  reset({ payments: false });
  const made = await call("POST", "/api/bookings", { token: CLIENT(), body: H.requestBody() });
  const booking = db.booking.find((x) => x.id === made.json.id);
  booking.requestedDatetime = new Date(Date.now() + 7 * 24 * HOUR);
  process.env.PAYMENTS_ENABLED = "true";
  const r = await ask(booking.id);
  assert.equal(r.status, 201);
  assert.equal(r.json.refundUsd, null);
  const conf = await call("POST", `/api/cancellations/${db.cancellationRequest[0].id}/confirm`, { token: SUPER() });
  assert.equal(conf.status, 200);
  assert.equal(db.booking[0].status, "CANCELLED");
  assert.equal(pp.refunds.length, 0);
  assert.equal(pp.calls.length, 0);
  await settle();
  assert.match(pp.emails.find((e) => /cancelled/.test(e.subject)).htmlContent, /nothing to refund/);
});

test("the refund is worked out on the deposit actually paid, after a coupon", async () => {
  reset();
  db.coupon.push({ id: "k1", code: "SAVE20", percent: 20, isActive: true });
  const { booking } = await payDeposit({ couponCode: "SAVE20" });
  booking.requestedDatetime = new Date(Date.now() + 7 * 24 * HOUR);
  assert.equal(db.payment[0].amountCents, 2400, "20% off 120.00 is 96.00, and the deposit is 24.00");
  await ask(booking.id);
  const list = await call("GET", "/api/cancellations", { token: SUPER() });
  assert.deepEqual([list.json[0].depositUsd, list.json[0].feeUsd, list.json[0].refundUsd], ["24.00", "2.40", "21.60"]);
  await call("POST", `/api/cancellations/${list.json[0].id}/confirm`, { token: SUPER() });
  assert.equal(pp.refunds[0].amount, "21.60");
});

test("a booking that was completed or declined meanwhile cannot be cancelled by confirming", async () => {
  reset();
  const b = await booked();
  await ask(b.id);
  db.booking[0].status = "COMPLETED";
  const r = await call("POST", `/api/cancellations/${db.cancellationRequest[0].id}/confirm`, { token: SUPER() });
  assert.equal(r.status, 409);
  assert.equal(pp.refunds.length, 0);
  assert.equal(db.booking[0].status, "COMPLETED");
});

// ---------- reject ----------

test("rejecting leaves the booking and the money alone, tells the client, and records who decided", async () => {
  reset();
  const b = await booked();
  await ask(b.id);
  const id = db.cancellationRequest[0].id;
  const r = await call("POST", `/api/cancellations/${id}/reject`, { token: SUPER(), body: { note: "Within our policy window" } });
  assert.equal(r.status, 200);
  assert.equal(db.booking[0].status, "CONFIRMED");
  const q = db.cancellationRequest[0];
  assert.deepEqual([q.status, q.openKey, q.decidedById, q.decisionNote], ["REJECTED", null, "a1", "Within our policy window"]);
  assert.equal(pp.refunds.length, 0);
  await settle();
  const mail = pp.emails.find((e) => /cancellation request/.test(e.subject));
  assert.ok(mail); assert.equal(mail.to[0].email, "amina@example.test");
  assert.match(mail.htmlContent, /still booked/);
  assert.equal((await call("POST", `/api/cancellations/${id}/reject`, { token: SUPER() })).status, 409);
  assert.equal((await call("POST", `/api/cancellations/${id}/confirm`, { token: SUPER() })).status, 409);
  // and the client can ask again later
  assert.equal((await ask(b.id)).status, 201);
});

// ---------- removed from staff and specialist views ----------

test("once cancelled, the appointment is gone from Staff and specialist Sessions and the schedule, but the Super Admin can still see it", async () => {
  reset();
  const b = await booked();
  await ask(b.id);
  await call("POST", `/api/cancellations/${db.cancellationRequest[0].id}/confirm`, { token: SUPER() });
  const asStaff = await call("GET", "/api/sessions", { token: STAFF() });
  assert.equal(asStaff.json.items.length, 0, "Staff do not see it");
  const asSuper = await call("GET", "/api/sessions", { token: SUPER() });
  assert.equal(asSuper.json.items.length, 1);
  assert.equal(asSuper.json.items[0].status, "CANCELLED");
  const specialistView = await listSessions({ scope: { specialistId: null }, hideCancelled: true });
  assert.equal(specialistView.items.length, 0);
  const everyone = await listSessions({ hideCancelled: true });
  assert.equal(everyone.items.length, 0);
  // the existing rules that already keep CANCELLED out of the schedule and the specialist portal
  const fs = require("node:fs");
  assert.match(fs.readFileSync(require("node:path").join(__dirname, "../src/routes/schedule.js"), "utf8"), /status: \{ not: "CANCELLED" \}/);
  assert.match(fs.readFileSync(require("node:path").join(__dirname, "../src/routes/specialistPortal.js"), "utf8"), /VISIBLE_STATUSES = \["PENDING", "CONFIRMED", "COMPLETED"\]/);
});
