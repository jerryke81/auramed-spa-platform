// Client / member model: routes run for real on a local port, prisma is an in-memory fake,
// fetch is mocked (PayPal), no mail is sent (EMAIL_ENABLED is off).
const test = require("node:test");
const assert = require("node:assert/strict");

process.env.JWT_SECRET = "test-secret";
process.env.JWT_EXPIRES_IN = "1h";
delete process.env.EMAIL_ENABLED;
delete process.env.PAYPAL_CLIENT_ID;
delete process.env.PAYPAL_CLIENT_SECRET; delete process.env.PAYMENTS_ENABLED;

const { emptyDb, install } = require("./helpers/fakePrisma");
const db = emptyDb();
install(db);

const express = require("express");
require("express-async-errors");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/api/account", require("../src/routes/account"));
app.use("/api/members", require("../src/routes/members"));
app.use("/api/clients", require("../src/routes/clients"));
app.use("/api/memberships", require("../src/routes/memberships"));
app.use("/api/bookings", require("../src/routes/bookings"));
app.use("/api/products", require("../src/routes/products"));
app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: "Internal server error" }); });

let base, server;
test.before(async () => {
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

const tok = (sub, role) => jwt.sign({ sub, role }, process.env.JWT_SECRET, { expiresIn: "1h" });
async function call(method, path, { token, body, headers } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: "Bearer " + token } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "manual",
  });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch (e) {}
  return { status: res.status, json, text, location: res.headers.get("location") };
}

const FORBIDDEN_KEYS = ["passwordHash", "dob", "physicalAddress", "healthConditions", "emergencyContactPhone", "interestedServices", "nationality"];
function assertNoPrivateFields(obj) {
  const s = JSON.stringify(obj);
  for (const k of FORBIDDEN_KEYS) assert.ok(!s.includes(`"${k}"`), `response leaked ${k}`);
}

function reset() {
  for (const k of Object.keys(db)) db[k].length = 0;
  db.member.push(
    { id: "c1", firstName: "Amina", lastName: "Otieno", email: "amina@example.test", mobile: "555-0101", loyaltyPoints: 20, passwordHash: "HASH", dob: new Date("1990-01-01"), physicalAddress: "1 Secret St", healthConditions: "[\"x\"]", emergencyContactPhone: "555-9999", createdAt: new Date("2026-05-01") },
    { id: "c2", firstName: "Ben", lastName: "Kamau", email: "ben@example.test", mobile: "555-0102", loyaltyPoints: 0, passwordHash: "HASH", createdAt: new Date("2026-05-02") },
  );
  db.treatment.push({ id: "t1", name: "Hydrafacial", durationValue: 60, durationUnit: "MINUTES", costUsd: 120 });
  db.specialist.push({ id: "s1", name: "Dr Thorne", photoUrl: "/x.png", email: "specialist-secret@example.test" });
  db.product.push({ id: "p1", name: "Serum", priceUsd: 30, images: "[]" });
  for (const [tier, prices] of Object.entries({ "BOTANICAL BALANCE": [25, 40, 105, 180], "GLOW RITUAL": [35, 60, 150, 240] })) {
    [1, 3, 6, 12].forEach((months, i) => db.membershipFee.push({ id: `f${tier}${months}`, tier, months, priceUsd: prices[i] }));
  }
  db.membershipTier.push({ tier: "BOTANICAL BALANCE", privileges: "" }, { tier: "GLOW RITUAL", privileges: "Priority booking" });
  db.adminUser.push({ id: "a1", name: "Admin", email: "admin@example.test", role: "SUPER_ADMIN" });
}

const CLIENT = () => tok("c1", "CLIENT");
const SUPER = () => tok("a1", "SUPER_ADMIN");
const STAFF = () => tok("a2", "STAFF");
const future = () => new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10);

// ---------- login required ----------

test("guest booking is switched off: no token, admin token and bad token are refused", async () => {
  reset();
  const body = { treatmentId: "t1", requestedDate: future(), requestedTime: "10:00", notificationChannel: "email", guestName: "Guest", guestEmail: "g@x.test" };
  assert.equal((await call("POST", "/api/bookings", { body })).status, 401);
  assert.equal((await call("POST", "/api/bookings", { body, token: SUPER() })).status, 403);
  assert.equal((await call("POST", "/api/bookings", { body, token: "junk" })).status, 401);
  assert.equal(db.booking.length, 0);
});

test("logged-in booking is linked to the account and ignores body identity fields", async () => {
  reset();
  const r = await call("POST", "/api/bookings", {
    token: CLIENT(),
    body: { treatmentId: "t1", requestedDate: future(), requestedTime: "10:00", notificationChannel: "email",
      memberId: "c2", guestName: "Someone Else", guestEmail: "evil@x.test", guestPhone: "000" },
  });
  assert.equal(r.status, 201);
  assert.equal(db.booking.length, 1);
  const b = db.booking[0];
  assert.equal(b.memberId, "c1");
  assert.equal(b.guestName, "Amina Otieno");
  assert.equal(b.guestEmail, "amina@example.test");
  assert.equal(b.guestPhone, "555-0101");
  // response is whitelisted, and referral codes are gone (referrals are by name and phone now)
  assert.deepEqual(Object.keys(r.json).sort(), ["id", "requestedDatetime", "status"]);
  assert.equal(db.referralCode.length, 0);
});

test("booking with an unknown treatment is a clear 400, not a server error", async () => {
  reset();
  const r = await call("POST", "/api/bookings", { token: CLIENT(), body: { treatmentId: "nope", requestedDate: future(), requestedTime: "10:00", notificationChannel: "email" } });
  assert.equal(r.status, 400);
});

test("cart needs login and belongs to the client; an old guest cookie cart is adopted once", async () => {
  reset();
  assert.equal((await call("POST", "/api/products/cart/add", { body: { productId: "p1" } })).status, 401);
  assert.equal((await call("GET", "/api/products/cart")).status, 401);
  db.order.push({ id: "o_guest", cartToken: "cart_old", memberId: null, status: "pending" });
  db.orderItem.push({ id: "i0", orderId: "o_guest", productId: "p1", quantity: 1 });
  const add = await call("POST", "/api/products/cart/add", { token: CLIENT(), body: { productId: "p1", quantity: 2 }, headers: { Cookie: "cartToken=cart_old" } });
  assert.equal(add.status, 201);
  assert.equal(db.order.length, 1);
  assert.equal(db.order[0].memberId, "c1");
  const cart = await call("GET", "/api/products/cart", { token: CLIENT() });
  assert.equal(cart.json.items.length, 1); // the adopted guest line and the new one are the same product: merged
  assert.equal(cart.json.items[0].quantity, 3);
  assert.ok(!JSON.stringify(cart.json).includes("memberId"));
});

// ---------- client self-service ----------

test("GET /me is whitelisted: no password hash, DOB, address, health data or specialist email", async () => {
  reset();
  db.booking.push({ id: "b1", memberId: "c1", treatmentId: "t1", specialistId: "s1", requestedDatetime: new Date(Date.now() + 864e5), status: "CONFIRMED", notes: "private note", guestEmail: "amina@example.test" });
  const r = await call("GET", "/api/account/me", { token: CLIENT() });
  assert.equal(r.status, 200);
  assertNoPrivateFields(r.json);
  assert.ok(!r.text.includes("specialist-secret"));
  assert.ok(!r.text.includes("private note"));
  assert.equal(r.json.bookings[0].specialist.name, "Dr Thorne");
  assert.equal(r.json.membership.state, "NONE");
  // the old route still works (alias) and an admin token cannot use client routes
  assert.equal((await call("GET", "/api/members/me", { token: CLIENT() })).status, 200);
  assert.equal((await call("GET", "/api/account/me", { token: SUPER() })).status, 403);
  assert.equal((await call("GET", "/api/account/me")).status, 401);
});

test("profile edit changes name, email and phone only, and refuses another client's email", async () => {
  reset();
  const r = await call("PATCH", "/api/account/profile", { token: CLIENT(), body: { firstName: " Amina ", mobile: "555-7777", email: "New@Example.test", loyaltyPoints: 9999, passwordHash: "x" } });
  assert.equal(r.status, 200);
  const c = db.member.find((m) => m.id === "c1");
  assert.equal(c.mobile, "555-7777");
  assert.equal(c.email, "new@example.test");
  assert.equal(c.loyaltyPoints, 20);
  assert.equal(c.passwordHash, "HASH");
  assertNoPrivateFields(r.json);
  const clash = await call("PATCH", "/api/account/profile", { token: CLIENT(), body: { email: "ben@example.test" } });
  assert.equal(clash.status, 409);
  assert.equal((await call("PATCH", "/api/account/profile", { token: CLIENT(), body: { email: "not-an-email" } })).status, 400);
});

test("registration logs the client in, rejects duplicates, and never stores a member flag", async () => {
  reset();
  const payload = { firstName: "Cy", lastName: "Mwangi", email: "cy@example.test", mobile: "555-0103", password: "longenough1", dob: "1992-02-02", gender: "F", nationality: "KE", physicalAddress: "x", emergencyContactName: "a", emergencyContactRelationship: "b", emergencyContactPhone: "c", agreedToTerms: true };
  const r = await call("POST", "/api/account/register", { body: payload });
  assert.equal(r.status, 201);
  assert.ok(r.json.token);
  assert.equal(jwt.verify(r.json.token, "test-secret").role, "CLIENT");
  assert.equal(db.membership.length, 0);
  assert.equal((await call("POST", "/api/account/register", { body: payload })).status, 409);
  assert.equal((await call("POST", "/api/account/register", { body: { ...payload, email: "z@example.test", password: "short" } })).status, 400);
  const login = await call("POST", "/api/account/login", { body: { email: "cy@example.test", password: "longenough1" } });
  assert.equal(login.status, 200);
});

// ---------- purchase, activation, expiry ----------

test("buying without PayPal creates a PENDING order, tells the client the team will activate it, and audits it", async () => {
  reset();
  const r = await call("POST", "/api/account/membership/purchase", { token: CLIENT(), body: { tier: "GLOW RITUAL", months: 6 } });
  assert.equal(r.status, 201);
  assert.equal(r.json.mode, "MANUAL");
  assert.match(r.json.message, /team will activate/);
  assert.equal(db.membership.length, 1);
  assert.equal(db.membership[0].status, "PENDING");
  assert.equal(Number(db.membership[0].priceUsd), 150);
  assert.equal(db.membershipAudit[0].action, "CREATED");
  assert.equal(db.membershipAudit[0].actorType, "CLIENT");
  const me = await call("GET", "/api/account/me", { token: CLIENT() });
  assert.equal(me.json.membership.state, "PENDING");
  assert.equal(me.json.membership.isMember, false);
  assert.equal((await call("POST", "/api/account/membership/purchase", { token: CLIENT(), body: { tier: "GOLD", months: 1 } })).status, 400);
  assert.equal((await call("POST", "/api/account/membership/purchase", { body: { tier: "GLOW RITUAL", months: 1 } })).status, 401);
});

test("a second request supersedes the first pending one", async () => {
  reset();
  await call("POST", "/api/account/membership/purchase", { token: CLIENT(), body: { tier: "GLOW RITUAL", months: 1 } });
  await call("POST", "/api/account/membership/purchase", { token: CLIENT(), body: { tier: "BOTANICAL BALANCE", months: 3 } });
  assert.deepEqual(db.membership.map((m) => m.status), ["CANCELLED", "PENDING"]);
  assert.ok(db.membershipAudit.some((a) => a.action === "SUPERSEDED"));
});

test("Mark paid and activate: super admin, starts now, audited with who", async () => {
  reset();
  await call("POST", "/api/account/membership/purchase", { token: CLIENT(), body: { tier: "BOTANICAL BALANCE", months: 3 } });
  const id = db.membership[0].id;
  assert.equal((await call("POST", `/api/memberships/${id}/activate`, { token: CLIENT() })).status, 403);
  const before = Date.now();
  const r = await call("POST", `/api/memberships/${id}/activate`, { token: SUPER() });
  assert.equal(r.status, 200);
  const m = db.membership[0];
  assert.equal(m.status, "ACTIVE");
  assert.ok(Math.abs(new Date(m.startsAt).getTime() - before) < 5000);
  assert.ok(new Date(m.expiresAt) > new Date(m.startsAt));
  assert.equal(m.activatedById, "a1");
  const a = db.membershipAudit.find((x) => x.action === "ACTIVATED");
  assert.equal(a.actorType, "ADMIN"); assert.equal(a.actorId, "a1");
  assert.equal(a.oldStatus, "PENDING"); assert.equal(a.newStatus, "ACTIVE");
  // activating twice does nothing
  assert.equal((await call("POST", `/api/memberships/${id}/activate`, { token: SUPER() })).status, 409);
  const me = await call("GET", "/api/account/me", { token: CLIENT() });
  assert.equal(me.json.membership.isMember, true);
  assert.equal(me.json.membership.tier, "BOTANICAL BALANCE");
});

test("renewal while active extends from the current expiry; tier change while active is refused", async () => {
  reset();
  const end = new Date(Date.now() + 10 * 864e5);
  db.membership.push({ id: "m1", memberId: "c1", tier: "BOTANICAL BALANCE", months: 1, priceUsd: 25, status: "ACTIVE", startsAt: new Date(Date.now() - 20 * 864e5), expiresAt: end, createdAt: new Date() });
  const clash = await call("POST", "/api/account/membership/purchase", { token: CLIENT(), body: { tier: "GLOW RITUAL", months: 1 } });
  assert.equal(clash.status, 409);
  assert.equal(db.membership.length, 1);
  await call("POST", "/api/account/membership/purchase", { token: CLIENT(), body: { tier: "BOTANICAL BALANCE", months: 1 } });
  const p = db.membership.find((m) => m.status === "PENDING");
  await call("POST", `/api/memberships/${p.id}/activate`, { token: SUPER() });
  const renewed = db.membership.find((m) => m.id === p.id);
  assert.equal(new Date(renewed.startsAt).getTime(), end.getTime());
  assert.ok(new Date(renewed.expiresAt) > end);
  const me = await call("GET", "/api/account/me", { token: CLIENT() });
  assert.equal(new Date(me.json.membership.expiresAt).getTime(), new Date(renewed.expiresAt).getTime());
});

test("an expired membership makes the person a client again with no job, and they can rejoin on another tier from now", async () => {
  reset();
  db.membership.push({ id: "m1", memberId: "c1", tier: "BOTANICAL BALANCE", months: 1, priceUsd: 25, status: "ACTIVE", startsAt: new Date(Date.now() - 40 * 864e5), expiresAt: new Date(Date.now() - 10 * 864e5), createdAt: new Date() });
  const me = await call("GET", "/api/account/me", { token: CLIENT() });
  assert.equal(me.json.membership.state, "EXPIRED");
  assert.equal(me.json.membership.isMember, false);
  const plans = await call("GET", "/api/account/membership/plans", { token: CLIENT() });
  assert.equal(plans.json.membership.state, "EXPIRED");
  const buy = await call("POST", "/api/account/membership/purchase", { token: CLIENT(), body: { tier: "GLOW RITUAL", months: 1 } });
  assert.equal(buy.status, 201);
  const p = db.membership.find((m) => m.status === "PENDING");
  const t0 = Date.now();
  await call("POST", `/api/memberships/${p.id}/activate`, { token: SUPER() });
  assert.ok(Math.abs(new Date(db.membership.find((m) => m.id === p.id).startsAt).getTime() - t0) < 5000);
});

test("extend and cancel are audited with a note; both need a reason", async () => {
  reset();
  const end = new Date(Date.now() + 10 * 864e5);
  db.membership.push({ id: "m1", memberId: "c1", tier: "GLOW RITUAL", months: 1, priceUsd: 35, status: "ACTIVE", startsAt: new Date(Date.now() - 20 * 864e5), expiresAt: end, createdAt: new Date() });
  assert.equal((await call("POST", "/api/memberships/m1/extend", { token: SUPER(), body: { days: 7 } })).status, 400);
  const ex = await call("POST", "/api/memberships/m1/extend", { token: SUPER(), body: { days: 7, note: "Spa closed for a week" } });
  assert.equal(ex.status, 200);
  assert.equal(new Date(db.membership[0].expiresAt).getTime(), end.getTime() + 7 * 864e5);
  const a = db.membershipAudit.find((x) => x.action === "EXTENDED");
  assert.equal(new Date(a.oldExpiresAt).getTime(), end.getTime());
  assert.equal(a.note, "Spa closed for a week");
  assert.equal((await call("POST", "/api/memberships/m1/cancel", { token: SUPER(), body: {} })).status, 400);
  assert.equal((await call("POST", "/api/memberships/m1/cancel", { token: STAFF(), body: { note: "x" } })).status, 403);
  assert.equal((await call("POST", "/api/memberships/m1/cancel", { token: SUPER(), body: { note: "Refunded" } })).status, 200);
  assert.equal(db.membership[0].status, "CANCELLED");
  assert.ok(new Date(db.membership[0].expiresAt) <= new Date());
  const hist = await call("GET", "/api/memberships/m1/audit", { token: SUPER() });
  assert.equal(hist.json.length, 2);
  assert.equal((await call("GET", "/api/memberships/m1/audit", { token: STAFF() })).status, 403);
});

// ---------- admin panels ----------

test("Members panel: staff see limited fields, super admin sees contact details and pending requests", async () => {
  reset();
  const now = Date.now();
  db.membership.push(
    { id: "a", memberId: "c1", tier: "GLOW RITUAL", months: 3, priceUsd: 60, status: "ACTIVE", startsAt: new Date(now - 5 * 864e5), expiresAt: new Date(now + 20 * 864e5), createdAt: new Date() },
    { id: "b", memberId: "c2", tier: "BOTANICAL BALANCE", months: 1, priceUsd: 25, status: "ACTIVE", startsAt: new Date(now - 40 * 864e5), expiresAt: new Date(now - 3 * 864e5), createdAt: new Date() },
    { id: "old", memberId: "c2", tier: "BOTANICAL BALANCE", months: 1, priceUsd: 25, status: "ACTIVE", startsAt: new Date(now - 200 * 864e5), expiresAt: new Date(now - 170 * 864e5), createdAt: new Date() },
    { id: "pend", memberId: "c2", tier: "GLOW RITUAL", months: 1, priceUsd: 35, status: "PENDING", createdAt: new Date() },
  );
  const staff = await call("GET", "/api/memberships/members", { token: STAFF() });
  assert.equal(staff.status, 200);
  assert.equal(staff.json.active.length, 1);
  assert.equal(staff.json.active[0].name, "Amina Otieno");
  assert.equal(staff.json.active[0].daysLeft, 20);
  assert.equal(staff.json.expiredRecently.length, 1);
  assert.equal(staff.json.pending.length, 1); // staff can see what is waiting, to mark it paid
  assert.equal(staff.json.pending[0].name, "Ben Kamau");
  assert.ok(!("priceUsd" in staff.json.active[0]));
  for (const leak of ["email", "mobile", "amina@example.test", "555-0101", "ben@example.test", "555-0102"]) assert.ok(!staff.text.includes(leak), `staff saw ${leak}`);
  assertNoPrivateFields(staff.json);
  const sup = await call("GET", "/api/memberships/members", { token: SUPER() });
  assert.equal(sup.json.active[0].email, "amina@example.test");
  assert.equal(sup.json.pending.length, 1);
  assertNoPrivateFields(sup.json);
  assert.equal((await call("GET", "/api/memberships/members", { token: CLIENT() })).status, 403);
  assert.equal((await call("GET", "/api/memberships/members")).status, 401);
});

test("Clients panel: full list and delete for the super admin only; delete refuses clients with history", async () => {
  reset();
  assert.equal((await call("GET", "/api/clients", { token: STAFF() })).status, 200); // read-only, limited fields (see clientsReferralsReviews.test.js)
  assert.equal((await call("GET", "/api/clients", { token: CLIENT() })).status, 403);
  const r = await call("GET", "/api/clients", { token: SUPER() });
  assert.equal(r.status, 200);
  assert.equal(r.json.length, 2);
  assertNoPrivateFields(r.json);
  db.booking.push({ id: "b1", memberId: "c1", treatmentId: "t1" });
  assert.equal((await call("DELETE", "/api/clients/c1", { token: SUPER() })).status, 409);
  assert.equal((await call("DELETE", "/api/clients/c2", { token: STAFF() })).status, 403);
  assert.equal((await call("DELETE", "/api/clients/c2", { token: SUPER() })).status, 204);
});

test("Membership Fees: super admin edits prices and privileges; bad prices rejected; clients see privileges only when logged in", async () => {
  reset();
  assert.equal((await call("GET", "/api/memberships/fees", { token: STAFF() })).status, 403);
  const g = await call("GET", "/api/memberships/fees", { token: SUPER() });
  assert.equal(g.json.fees.length, 8);
  assert.equal(g.json.fees.find((f) => f.tier === "GLOW RITUAL" && f.months === 12).priceUsd, "240.00");
  const bad = await call("PUT", "/api/memberships/fees", { token: SUPER(), body: { fees: [{ tier: "GLOW RITUAL", months: 1, priceUsd: "-3" }] } });
  assert.equal(bad.status, 400);
  const ok = await call("PUT", "/api/memberships/fees", { token: SUPER(), body: { fees: [{ tier: "GLOW RITUAL", months: 1, priceUsd: "39.50" }], privileges: { "BOTANICAL BALANCE": "Free consultation" } } });
  assert.equal(ok.status, 200);
  assert.equal(db.membershipFee.find((f) => f.tier === "GLOW RITUAL" && f.months === 1).priceUsd, "39.50");
  assert.equal(db.membershipTier.find((t) => t.tier === "BOTANICAL BALANCE").privileges, "Free consultation");
  assert.equal((await call("GET", "/api/account/membership/plans")).status, 401);
  const plans = await call("GET", "/api/account/membership/plans", { token: CLIENT() });
  assert.equal(plans.json.plans.find((p) => p.tier === "BOTANICAL BALANCE").privileges, "Free consultation");
  assert.equal(plans.json.plans.find((p) => p.tier === "GLOW RITUAL").prices[0].priceUsd, 39.5);
  assert.equal(plans.json.paymentMode, "MANUAL");
});

// ---------- PayPal adapter (mocked) ----------

test("with PayPal configured the purchase returns an approval link, and capture activates only for the right amount", async () => {
  reset();
  process.env.PAYPAL_CLIENT_ID = "id"; process.env.PAYPAL_CLIENT_SECRET = "secret"; process.env.PAYPAL_MODE = "sandbox"; process.env.PAYMENTS_ENABLED = "true";
  const realFetch = global.fetch;
  let captureAmount = "60.00";
  global.fetch = async (url, opts) => {
    if (String(url).startsWith(base)) return realFetch(url, opts);
    const u = String(url);
    const json = (o, ok = true) => ({ ok, json: async () => o });
    if (u.endsWith("/v1/oauth2/token")) return json({ access_token: "tkn" });
    if (u.endsWith("/v2/checkout/orders")) {
      assert.equal(JSON.parse(opts.body).purchase_units[0].amount.value, "60.00");
      return json({ id: "PP-1", links: [{ rel: "approve", href: "https://paypal.test/approve/PP-1" }] });
    }
    if (u.endsWith("/v2/checkout/orders/PP-1/capture")) {
      return json({ status: "COMPLETED", purchase_units: [{ payments: { captures: [{ status: "COMPLETED", amount: { currency_code: "USD", value: captureAmount } }] } }] });
    }
    throw new Error("unexpected fetch " + u);
  };
  try {
    const buy = await call("POST", "/api/account/membership/purchase", { token: CLIENT(), body: { tier: "GLOW RITUAL", months: 3 } });
    assert.equal(buy.json.mode, "PAYPAL");
    assert.equal(buy.json.approvalUrl, "https://paypal.test/approve/PP-1");
    assert.equal(db.membership[0].paymentRef, "PP-1");

    captureAmount = "1.00"; // wrong amount: must not activate
    let ret = await call("GET", "/api/account/membership/paypal/return?token=PP-1");
    assert.match(ret.location, /paid=0/);
    assert.equal(db.membership[0].status, "PENDING");

    captureAmount = "60.00";
    ret = await call("GET", "/api/account/membership/paypal/return?token=PP-1");
    assert.match(ret.location, /paid=1/);
    assert.equal(db.membership[0].status, "ACTIVE");
    assert.equal(db.membershipAudit.find((a) => a.action === "PAID_ONLINE").actorType, "SYSTEM");
    // unknown token does nothing
    assert.match((await call("GET", "/api/account/membership/paypal/return?token=nope")).location, /paid=0/);
  } finally {
    global.fetch = realFetch;
    delete process.env.PAYPAL_CLIENT_ID; delete process.env.PAYPAL_CLIENT_SECRET; delete process.env.PAYMENTS_ENABLED;
  }
});

// ---------- front-end redirect safety ----------

test("post-login redirect only accepts same-site paths and keeps the chosen treatment", () => {
  const vm = require("node:vm");
  const fs = require("node:fs");
  const ctx = {
    window: { location: { pathname: "/appointment.html", search: "?treatmentId=abc123", href: "" } },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    document: { getElementById: () => null },
    Intl, URLSearchParams, encodeURIComponent, fetch: () => {}, FormData: function () {},
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(require("node:path").join(__dirname, "..", "public", "account", "account.js"), "utf8") + "\nthis.MemberAuth = MemberAuth;", ctx);
  const A = ctx.MemberAuth;
  assert.equal(A.safeRedirect("/appointment.html?treatmentId=abc"), "/appointment.html?treatmentId=abc");
  for (const bad of ["https://evil.test", "//evil.test", "/\\evil.test", "javascript:alert(1)", "", null, undefined, 5]) assert.equal(A.safeRedirect(bad), null);
  assert.equal(A.loginUrl(), "/account/login.html?redirect=" + encodeURIComponent("/appointment.html?treatmentId=abc123"));
  assert.equal(A.loginUrl(null), "/account/login.html");
  assert.equal(A.registerUrl("/shop.html"), "/account/register.html?redirect=%2Fshop.html");
});

test("Staff may Mark paid and activate, but not extend, cancel or open the history", async () => {
  reset();
  await call("POST", "/api/account/membership/purchase", { token: CLIENT(), body: { tier: "BOTANICAL BALANCE", months: 1 } });
  const id = db.membership[0].id;
  assert.equal((await call("POST", `/api/memberships/${id}/activate`, { token: CLIENT() })).status, 403);
  assert.equal((await call("POST", `/api/memberships/${id}/activate`, { token: STAFF() })).status, 200);
  assert.equal(db.membership[0].status, "ACTIVE");
  assert.equal(db.membership[0].activatedById, "a2");
  assert.equal(db.membershipAudit.find((x) => x.action === "ACTIVATED").actorId, "a2");
  assert.equal((await call("POST", `/api/memberships/${id}/extend`, { token: STAFF(), body: { days: 3, note: "x" } })).status, 403);
  assert.equal((await call("POST", `/api/memberships/${id}/cancel`, { token: STAFF(), body: { note: "x" } })).status, 403);
});

// ---------- existing members after the rename (2026-12-01) ----------

test("a member on a retired package keeps their membership: it is active, flagged retired, and cannot be renewed", async () => {
  reset();
  const end = new Date(Date.now() + 45 * 864e5);
  // The row is exactly as it was before the rename: nothing migrated it.
  db.membership.push({ id: "old1", memberId: "c1", tier: "PREMIUM", months: 3, priceUsd: 40, status: "ACTIVE", startsAt: new Date(Date.now() - 45 * 864e5), expiresAt: end, createdAt: new Date() });
  db.membershipTier.push({ tier: "PREMIUM", privileges: "The old list" });

  const me = await call("GET", "/api/account/me", { token: CLIENT() });
  assert.equal(me.json.membership.isMember, true, "still a member");
  assert.equal(me.json.membership.tier, "PREMIUM", "keeps the package they paid for");
  assert.equal(me.json.membership.tierRetired, true);
  assert.equal(me.json.membership.tierSuccessor, "BOTANICAL BALANCE");
  assert.equal(new Date(me.json.membership.expiresAt).getTime(), end.getTime(), "same end date");

  // The plans page lists the three packages on sale, plus their own retired one with no prices.
  const plans = await call("GET", "/api/account/membership/plans", { token: CLIENT() });
  const onSale = plans.json.plans.filter((p) => p.onSale !== false).map((p) => p.tier);
  assert.deepEqual(onSale, ["BOTANICAL BALANCE", "GLOW RITUAL", "RADIANCE LUXURY"]);
  const mine = plans.json.plans.find((p) => p.tier === "PREMIUM");
  assert.equal(mine.onSale, false);
  assert.deepEqual(mine.prices, [], "nothing to buy");
  assert.equal(mine.privileges, "The old list", "still sees what they were promised");
  assert.equal(plans.json.plans.find((p) => p.tier === "BOTANICAL BALANCE").monthlyUsd, 59);

  // The retired package cannot be bought or renewed, and no new package can start while it runs.
  const renew = await call("POST", "/api/account/membership/purchase", { token: CLIENT(), body: { tier: "PREMIUM", months: 3 } });
  assert.equal(renew.status, 400);
  const swap = await call("POST", "/api/account/membership/purchase", { token: CLIENT(), body: { tier: "GLOW RITUAL", months: 1 } });
  assert.equal(swap.status, 409);
  assert.match(swap.json.error, /no longer sold/);
  assert.match(swap.json.error, /BOTANICAL BALANCE/, "names what they can move to");
  assert.equal(db.membership.length, 1, "nothing was created");

  // Staff and Super Admin still see them in the Members panel, under their own package name.
  const members = await call("GET", "/api/memberships/members", { token: SUPER() });
  const row = members.json.active.find((r) => r.membershipId === "old1");
  assert.equal(row.tier, "PREMIUM");
  assert.equal(row.months, 3);

  // Once it has ended, they can buy a package that is on sale (this fixture prices two of the three).
  db.membership[0].expiresAt = new Date(Date.now() - 864e5);
  const after = await call("POST", "/api/account/membership/purchase", { token: CLIENT(), body: { tier: "GLOW RITUAL", months: 1 } });
  assert.equal(after.status, 201);
  assert.equal(db.membership.filter((m) => m.status === "PENDING").length, 1);
});

test("Membership Fees lists the three packages with their monthly charge, and a retired package only while someone is on it", async () => {
  reset();
  const noneHeld = await call("GET", "/api/memberships/fees", { token: SUPER() });
  assert.deepEqual(noneHeld.json.tiers, ["BOTANICAL BALANCE", "GLOW RITUAL", "RADIANCE LUXURY"]);
  assert.deepEqual(noneHeld.json.retiredTiers, [], "nothing retired to show");
  assert.equal(noneHeld.json.monthlyUsd["RADIANCE LUXURY"], "259.00");

  db.membership.push({ id: "old1", memberId: "c1", tier: "VIP", months: 1, priceUsd: 35, status: "ACTIVE", startsAt: new Date(Date.now() - 864e5), expiresAt: new Date(Date.now() + 864e5), createdAt: new Date() });
  const held = await call("GET", "/api/memberships/fees", { token: SUPER() });
  assert.deepEqual(held.json.retiredTiers, ["VIP"]);
  assert.ok("VIP" in held.json.privileges, "its privileges can still be read and edited");

  // A retired package has no price list, so a price cannot be set for it.
  const priced = await call("PUT", "/api/memberships/fees", { token: SUPER(), body: { fees: [{ tier: "VIP", months: 1, priceUsd: "35.00" }] } });
  assert.equal(priced.status, 400);
  // Its privileges text can still be corrected.
  const saved = await call("PUT", "/api/memberships/fees", { token: SUPER(), body: { privileges: { VIP: "Kept for existing members" } } });
  assert.equal(saved.status, 200);
  assert.equal(db.membershipTier.find((t) => t.tier === "VIP").privileges, "Kept for existing members");
});
