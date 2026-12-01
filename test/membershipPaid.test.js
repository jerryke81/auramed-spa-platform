// Memberships paid through PayPal: automatic activation with the same rules as "Mark paid and activate", the Payments record,
// the in-app notices and the emails to Super Admin and Staff (with no amounts), and the notices list itself.
const test = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helpers/payHarness");
const { db, pp, ctl, call, SUPER, STAFF, CLIENT, reset, webhook, settle } = H;

test.before(H.listen);
test.after(H.close);

const DAY = 86400e3;
function seed(opts) {
  reset(opts);
  for (const tier of ["BOTANICAL BALANCE", "GLOW RITUAL"]) for (const [months, price] of [[1, "25.00"], [3, "60.00"], [12, "180.00"]]) db.membershipFee.push({ id: `f-${tier}-${months}`, tier, months, priceUsd: price });
}
const buy = (tier = "BOTANICAL BALANCE", months = 3, token = CLIENT()) => call("POST", "/api/account/membership/purchase", { token, body: { tier, months } });
const orderOf = (m) => m.paymentRef;
const ret = (ref) => call("GET", "/api/account/membership/paypal/return?token=" + ref);

test("with payments on the purchase goes to PayPal for the membership's own price, and nothing is active until it is paid", async () => {
  seed();
  const r = await buy();
  assert.equal(r.status, 201);
  assert.equal(r.json.mode, "PAYPAL");
  assert.equal(pp.orders.get("ORD-1").amount, "60.00");
  assert.equal(pp.orders.get("ORD-1").customId, db.membership[0].id);
  assert.equal(db.membership[0].status, "PENDING");
  assert.equal(db.membership[0].paymentRef, "ORD-1");
  assert.equal(db.payment.length, 0, "an unpaid checkout is not a payment");
});

test("paying activates the membership automatically, records the payment, and tells Super Admin and Staff (no amounts)", async () => {
  seed();
  await buy();
  const r = await ret("ORD-1");
  assert.equal(r.location, "/account/membership.html?paid=1");
  const m = db.membership[0];
  assert.equal(m.status, "ACTIVE");
  assert.ok(m.startsAt && m.expiresAt && m.activatedAt);
  assert.equal(m.activatedById, null, "activated by the system, not a person");
  assert.equal(db.membershipAudit.find((a) => a.action === "PAID_ONLINE").actorType, "SYSTEM");

  // the Payments table
  assert.equal(db.payment.length, 1);
  const p = db.payment[0];
  assert.deepEqual([p.kind, p.status, p.amountCents, p.membershipId, p.memberId, p.providerRef, p.captureId], ["MEMBERSHIP", "PAID", 6000, m.id, "c1", "ORD-1", "CAP-1"]);
  const list = await call("GET", "/api/payments", { token: SUPER() });
  assert.deepEqual([list.json[0].type, list.json[0].client, list.json[0].amountUsd], ["Membership", "Amina Otieno", "60.00"]);

  // the in-app notice, for Super Admin and Staff
  assert.equal(db.notice.length, 1);
  const n = db.notice[0];
  assert.deepEqual([n.kind, n.audience, n.title], ["MEMBERSHIP_PAID", "ADMINS", "New membership"]);
  assert.match(n.body, /Amina Otieno, BOTANICAL BALANCE, 3 months\. Active until \d\d\/\d\d\/\d{4}\./);
  assert.ok(!/\$|\b60\b/.test(n.body), "no money in a notice");

  // the emails: one each to the Super Admin and the Staff login
  await settle();
  const mails = pp.emails.filter((e) => /membership/i.test(e.subject));
  assert.deepEqual(mails.map((e) => e.to[0].email).sort(), ["admin@example.test", "staff@example.test"]);
  for (const e of mails) {
    assert.equal(e.subject, "A new membership has been purchased");
    assert.match(e.htmlContent, /Amina Otieno/);
    assert.match(e.htmlContent, /BOTANICAL BALANCE, 3 months/);
    assert.ok(!/\$\d/.test(e.htmlContent), "no amounts in the email either");
  }
});

test("the return page, repeated visits and both webhooks together activate once, record one payment and notify once", async () => {
  seed();
  await buy();
  const results = await Promise.all([
    ret("ORD-1"), ret("ORD-1"),
    webhook("CHECKOUT.ORDER.APPROVED", { id: "ORD-1" }),
    webhook("PAYMENT.CAPTURE.COMPLETED", { id: "CAP-1", supplementary_data: { related_ids: { order_id: "ORD-1" } } }),
  ]);
  assert.ok(results.every((r) => r.status === 200 || r.status === 302));
  await ret("ORD-1");
  assert.equal(db.membership.length, 1);
  assert.equal(db.membership[0].status, "ACTIVE");
  const until = db.membership[0].expiresAt.getTime();
  assert.equal(db.payment.length, 1, "one Payments row");
  assert.equal(db.notice.length, 1, "one notice");
  assert.equal(db.membershipAudit.filter((a) => a.action === "PAID_ONLINE").length, 1);
  await settle();
  assert.equal(pp.emails.filter((e) => /membership/i.test(e.subject)).length, 2, "one email per person, once");
  await webhook("CHECKOUT.ORDER.APPROVED", { id: "ORD-1" });
  assert.equal(db.membership[0].expiresAt.getTime(), until, "a late repeat does not extend it");
});

test("the amount is checked: a capture for the wrong amount activates nothing and is flagged for the Super Admin only", async () => {
  seed();
  await buy();
  ctl.captureAmount = "1.00";
  const r = await ret("ORD-1");
  assert.equal(r.location, "/account/membership.html?paid=0");
  assert.equal(db.membership[0].status, "PENDING");
  assert.equal(db.payment.length, 0);
  const n = db.notice.find((x) => x.kind === "PAYMENT_ATTENTION");
  assert.ok(n); assert.equal(n.audience, "SUPER_ADMIN");
  assert.equal((await ret("nope")).location, "/account/membership.html?paid=0");
  ctl.failCapture = true; ctl.captureAmount = null;
  assert.equal((await ret("ORD-1")).location, "/account/membership.html?paid=0", "a declined card activates nothing");
});

test("a same-tier renewal starts when the running membership ends, and the notice says renewed", async () => {
  seed();
  const ends = new Date(Date.now() + 30 * DAY);
  db.membership.push({ id: "m0", memberId: "c1", tier: "BOTANICAL BALANCE", months: 3, priceUsd: "60.00", status: "ACTIVE", startsAt: new Date(Date.now() - 60 * DAY), expiresAt: ends, paymentMethod: "MANUAL" });
  await buy("BOTANICAL BALANCE", 1);
  await ret("ORD-1");
  const renewal = db.membership.find((m) => m.id !== "m0");
  assert.equal(renewal.status, "ACTIVE");
  assert.equal(new Date(renewal.startsAt).getTime(), ends.getTime(), "starts at the current expiry, like Mark paid and activate");
  assert.ok(new Date(renewal.expiresAt) > ends);
  assert.equal(db.notice[0].title, "Membership renewed");
  await settle();
  assert.ok(pp.emails.some((e) => e.subject === "A membership has been renewed"));
});

test("a different tier is refused while one is running, both when buying and when an old checkout is paid late", async () => {
  seed();
  db.membership.push({ id: "m0", memberId: "c1", tier: "BOTANICAL BALANCE", months: 3, priceUsd: "60.00", status: "ACTIVE", startsAt: new Date(Date.now() - DAY), expiresAt: new Date(Date.now() + 60 * DAY), paymentMethod: "MANUAL" });
  const refused = await buy("GLOW RITUAL", 3);
  assert.equal(refused.status, 409);
  assert.equal(pp.orders.size, 0, "no PayPal order is made for it");
  // an older GLOW RITUAL checkout, started before the BOTANICAL BALANCE membership began, is paid now
  db.membership.push({ id: "m1", memberId: "c1", tier: "GLOW RITUAL", months: 3, priceUsd: "60.00", status: "PENDING", paymentMethod: "PAYPAL", paymentRef: "ORD-LATE" });
  pp.orders.set("ORD-LATE", { amount: "60.00", currency: "USD", customId: "m1" });
  const r = await ret("ORD-LATE");
  assert.equal(r.location, "/account/membership.html?paid=0");
  assert.equal(db.membership.find((m) => m.id === "m1").status, "PENDING", "not activated");
  assert.equal(db.payment.length, 1, "the money is on record so it can be refunded");
  const n = db.notice.find((x) => x.kind === "PAYMENT_ATTENTION");
  assert.ok(n); assert.equal(n.audience, "SUPER_ADMIN");
  assert.match(n.body, /TIER_CHANGE_WHILE_ACTIVE/);
  assert.ok(!db.notice.some((x) => x.kind === "MEMBERSHIP_PAID"), "no 'new membership' notice for one that did not start");
});

test("with the switch off the purchase is manual even if PayPal credentials are set, and Mark paid still activates it", async () => {
  seed({ payments: false });
  const r = await buy();
  assert.equal(r.json.mode, "MANUAL");
  assert.equal(pp.orders.size, 0);
  assert.equal(db.payment.length, 0);
  const mark = await call("POST", `/api/memberships/${db.membership[0].id}/activate`, { token: STAFF() });
  assert.equal(mark.status, 200);
  assert.equal(db.membership[0].status, "ACTIVE");
  assert.equal(db.membershipAudit.find((a) => a.action === "ACTIVATED").actorType, "ADMIN");
  assert.equal(db.notice.length, 0, "manual activation is exactly as before");
  assert.equal(pp.calls.length, 0);
});

test("manual Mark paid also still works while payments are on", async () => {
  seed();
  await buy();
  const mark = await call("POST", `/api/memberships/${db.membership[0].id}/activate`, { token: SUPER() });
  assert.equal(mark.status, 200);
  assert.equal(db.membership[0].status, "ACTIVE");
});

// ---------- the notices list ----------

test("the dashboard notices list: newest first, read state per admin, and Staff never see Super Admin notices", async () => {
  seed();
  const t = (min) => new Date(Date.now() - min * 60e3);
  db.notice.push(
    { id: "n1", kind: "MEMBERSHIP_PAID", title: "Oldest", body: "x", audience: "ADMINS", createdAt: t(30) },
    { id: "n2", kind: "CANCELLATION_REQUEST", title: "Super only", body: "y", audience: "SUPER_ADMIN", createdAt: t(20) },
    { id: "n3", kind: "MEMBERSHIP_PAID", title: "Newest", body: "z", audience: "ADMINS", createdAt: t(5) },
  );
  const sup = await call("GET", "/api/notices", { token: SUPER() });
  assert.deepEqual(sup.json.items.map((i) => i.id), ["n3", "n2", "n1"], "newest first");
  assert.equal(sup.json.unread, 3);
  const staff = await call("GET", "/api/notices", { token: STAFF() });
  assert.deepEqual(staff.json.items.map((i) => i.id), ["n3", "n1"]);

  assert.equal((await call("POST", "/api/notices/n3/read", { token: STAFF() })).status, 200);
  assert.equal((await call("POST", "/api/notices/n3/read", { token: STAFF() })).status, 200, "marking twice is harmless");
  assert.equal(db.noticeRead.length, 1);
  const staff2 = await call("GET", "/api/notices", { token: STAFF() });
  assert.deepEqual([staff2.json.items[0].read, staff2.json.items[1].read, staff2.json.unread], [true, false, 1]);
  const sup2 = await call("GET", "/api/notices", { token: SUPER() });
  assert.equal(sup2.json.items[0].read, false, "another admin's reading does not mark it read for me");
  assert.equal((await call("POST", "/api/notices/n2/read", { token: STAFF() })).status, 404, "Staff cannot even touch a Super Admin notice");
  assert.equal((await call("POST", "/api/notices/nope/read", { token: SUPER() })).status, 404);
});

test("notices need an admin login: clients, specialists and logged-out callers are refused", async () => {
  seed();
  db.notice.push({ id: "n1", kind: "MEMBERSHIP_PAID", title: "T", body: "b", audience: "ADMINS", createdAt: new Date() });
  for (const token of [CLIENT(), H.tok("sp1", "SPECIALIST")]) {
    assert.equal((await call("GET", "/api/notices", { token })).status, 403);
    assert.equal((await call("POST", "/api/notices/n1/read", { token })).status, 403);
  }
  assert.equal((await call("GET", "/api/notices")).status, 401);
  assert.equal((await call("POST", "/api/notices/n1/read")).status, 401);
});
