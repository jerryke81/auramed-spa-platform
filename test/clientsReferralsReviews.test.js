// Clients panel access, referrals by name and phone, review requests after a completed visit.
// Routes run for real on a local port; prisma is an in-memory fake; fetch (Brevo) is mocked; EMAIL_ENABLED is off
// except where a test reads the emails. No real mail is sent.
const test = require("node:test");
const assert = require("node:assert/strict");

process.env.JWT_SECRET = "test-secret";
process.env.JWT_EXPIRES_IN = "1h";
delete process.env.EMAIL_ENABLED;
delete process.env.MAIL_TEST_RECIPIENT;
process.env.SITE_URL = "https://site.example.test";

const { emptyDb, install } = require("./helpers/fakePrisma");
const db = emptyDb();
install(db);

const express = require("express");
require("express-async-errors");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const { normalizePhone, phonesMatch } = require("../src/lib/phone");

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/api/account", require("../src/routes/account"));
app.use("/api/clients", require("../src/routes/clients"));
app.use("/api/referrals", require("../src/routes/referrals"));
app.use("/api/reviews", require("../src/routes/reviews"));
app.use("/api/bookings", require("../src/routes/bookings"));
app.use("/api/specialist-portal", require("../src/routes/specialistPortal"));
app.use("/api/pretreatment", require("../src/routes/pretreatment"));
app.use(require("../src/lib/errorHandler").errorHandler);

let base, server;
test.before(async () => { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => server.close());

const realFetch = global.fetch;
async function call(method, path, { token, body } = {}) {
  const res = await realFetch(base + path, {
    method, headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: "Bearer " + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch (e) {}
  return { status: res.status, json, text };
}
const tok = (sub, role) => jwt.sign({ sub, role }, process.env.JWT_SECRET, { expiresIn: "1h" });
const SUPER = () => tok("a1", "SUPER_ADMIN");
const STAFF = () => tok("a2", "STAFF");
const SPEC = () => tok("uA", "SPECIALIST");
const CLIENT = (id) => tok(id, "CLIENT");
const DAY = 86400e3, HOUR = 3600e3;
const clinicDay = (n) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date(Date.now() + n * DAY));
async function waitFor(cond, ms = 2000) { const end = Date.now() + ms; while (Date.now() < end) { if (cond()) return true; await new Promise((r) => setTimeout(r, 20)); } return cond(); }

function reset() {
  for (const k of Object.keys(db)) db[k].length = 0;
  db.member.push(
    { id: "c1", firstName: "Amina", lastName: "Otieno", email: "amina@example.test", mobile: "(913) 555-0101", passwordHash: "H", dob: new Date("1990-01-01"), physicalAddress: "1 Secret St", healthConditions: "[]", createdAt: new Date("2026-01-01") },
    { id: "c2", firstName: "Ben", lastName: "Kamau", email: "ben@example.test", mobile: "913-555-0102", passwordHash: "H", createdAt: new Date("2026-01-02") },
    { id: "c3", firstName: "Cy", lastName: "Mwangi", email: "cy@example.test", mobile: "+1 913 555 0103", passwordHash: "H", createdAt: new Date("2026-01-03") },
  );
  db.treatment.push({ id: "t1", name: "Hydrafacial", durationValue: 60, durationUnit: "MINUTES", costUsd: 120 });
  db.specialist.push({ id: "sA", name: "Dr Alpha", photoUrl: "/a.png", email: "alpha@example.test" }, { id: "sB", name: "Dr Beta", photoUrl: "/b.png", email: "beta@example.test" });
  db.adminUser.push(
    { id: "a1", name: "Admin", email: "admin@example.test", role: "SUPER_ADMIN", passwordHash: "x" },
    { id: "a2", name: "Staff One", email: "staff@example.test", role: "STAFF", passwordHash: "x" },
    { id: "uA", name: "Dr Alpha", email: "alpha@example.test", role: "SPECIALIST", specialistId: "sA", passwordHash: "x" },
  );
}
let n = 0;
function booking(o) {
  const b = { id: "b" + ++n, memberId: "c1", guestName: "Amina Otieno", guestEmail: "amina@example.test", guestPhone: "x", treatmentId: "t1", specialistId: "sA", requestedDatetime: new Date(Date.now() + 5 * DAY), status: "PENDING", notificationChannel: "email", notes: "PRIVATE-NOTE", createdAt: new Date(), rescheduleCount: 0, ...o };
  db.booking.push(b); return b;
}
const register = (over = {}) => call("POST", "/api/account/register", { body: { firstName: "New", lastName: "Client", email: "new@example.test", mobile: "913-555-0199", password: "longenough1", dob: "1992-02-02", gender: "F", nationality: "KE", physicalAddress: "x", emergencyContactName: "a", emergencyContactRelationship: "b", emergencyContactPhone: "c", agreedToTerms: true, ...over } });

// ---------- phone matching ----------

test("phone numbers match across formats", () => {
  for (const [a, b] of [["+1 (913) 555-0101", "913.555.0101"], ["1-913-555-0101", "9135550101"], ["913 555 0101", "(913)555-0101"], ["0019135550101", "913-555-0101"], ["+254 722 123 456", "254722123456"]]) assert.ok(phonesMatch(a, b), `${a} vs ${b}`);
  for (const [a, b] of [["913-555-0101", "913-555-0102"], ["", "913-555-0101"], ["555-0101", "913-555-0101"], [null, null], ["913-555-0101", "816-555-0101"]]) assert.ok(!phonesMatch(a, b), `${a} vs ${b}`);
  // The same number typed with and without the country code must normalise the same way, including numbers
  // that start with zeros (found by the live test, which used a 000 area code).
  for (const [a, b] of [["+1 000.555.0191", "(000) 555-0191"], ["1-000-555-0191", "0005550191"], ["001 913 555 0101", "913-555-0101"], ["+1 (913) 555-0101", "9135550101"]]) {
    assert.equal(normalizePhone(a), normalizePhone(b), `${a} vs ${b}`);
    assert.ok(phonesMatch(a, b), `${a} vs ${b}`);
  }
  assert.equal(normalizePhone("0005550191"), "0005550191");
  assert.equal(normalizePhone("0019135550101"), "9135550101");
  assert.equal(normalizePhone("+1 (913) 555-0101"), "9135550101");
  assert.equal(normalizePhone("abc"), "");
});

// ---------- 1. clients panel ----------

test("Clients panel: Super Admin full view and delete; Staff and Specialists read-only with limited fields", async () => {
  reset();
  db.membership.push(
    { id: "m1", memberId: "c1", tier: "GLOW RITUAL", months: 3, priceUsd: 60, status: "ACTIVE", startsAt: new Date(Date.now() - 5 * DAY), expiresAt: new Date(Date.now() + 40 * DAY), createdAt: new Date() },
    { id: "m2", memberId: "c2", tier: "BOTANICAL BALANCE", months: 1, priceUsd: 25, status: "PENDING", createdAt: new Date() },
    { id: "m3", memberId: "c3", tier: "BOTANICAL BALANCE", months: 1, priceUsd: 25, status: "ACTIVE", startsAt: new Date(Date.now() - 60 * DAY), expiresAt: new Date(Date.now() - 20 * DAY), createdAt: new Date() },
  );
  const full = await call("GET", "/api/clients", { token: SUPER() });
  assert.equal(full.status, 200);
  assert.ok("createdAt" in full.json[0] && "firstName" in full.json[0]); // unchanged for the Super Admin

  for (const [who, t] of [["staff", STAFF()], ["specialist", SPEC()]]) {
    const r = await call("GET", "/api/clients", { token: t });
    assert.equal(r.status, 200, who);
    assert.equal(r.json.length, 3);
    for (const row of r.json) assert.deepEqual(Object.keys(row).sort(), ["email", "id", "marketingUnsubscribed", "name", "phone", "status", "tier"], who);
    const byName = Object.fromEntries(r.json.map((x) => [x.name, x]));
    assert.deepEqual([byName["Amina Otieno"].status, byName["Amina Otieno"].tier], ["MEMBER", "GLOW RITUAL"]);
    assert.deepEqual([byName["Ben Kamau"].status, byName["Ben Kamau"].tier], ["CLIENT", null]); // a pending purchase is not a member yet
    assert.deepEqual([byName["Cy Mwangi"].status, byName["Cy Mwangi"].tier], ["CLIENT", null]); // expired: a client again
    assert.equal(byName["Amina Otieno"].phone, "(913) 555-0101");
    for (const leak of ["passwordHash", "dob", "physicalAddress", "healthConditions", "createdAt", "expiresAt", "membership"]) assert.ok(!r.text.includes(leak), `${who} saw ${leak}`);
    assert.equal((await call("DELETE", "/api/clients/c2", { token: t })).status, 403, who);
  }
  assert.equal((await call("GET", "/api/clients", { token: CLIENT("c1") })).status, 403);
  assert.equal((await call("GET", "/api/clients")).status, 401);
  db.member.push({ id: "c4", firstName: "Del", lastName: "Me", email: "del@example.test", mobile: "913-555-0104", passwordHash: "H" });
  assert.equal((await call("DELETE", "/api/clients/c4", { token: SUPER() })).status, 204); // Super Admin still deletes
});

test("a specialist's login must be active to see clients; their booking data stays scoped; Staff still get no answers", async () => {
  reset();
  db.adminUser.find((u) => u.id === "uA").mustChangePassword = true;
  const must = await call("GET", "/api/clients", { token: SPEC() });
  assert.equal(must.status, 403); assert.equal(must.json.code, "PASSWORD_CHANGE_REQUIRED");
  db.adminUser.find((u) => u.id === "uA").mustChangePassword = false;
  db.adminUser.find((u) => u.id === "uA").isActive = false;
  assert.equal((await call("GET", "/api/clients", { token: SPEC() })).status, 403);
  db.adminUser.find((u) => u.id === "uA").isActive = true;
  assert.equal((await call("GET", "/api/clients", { token: SPEC() })).status, 200);

  // seeing every client's contact details does not open anyone's bookings or health answers
  booking({ id: "mine", memberId: "c1", specialistId: "sA" });
  booking({ id: "theirs", memberId: "c2", specialistId: "sB", guestName: "Ben Kamau" });
  const mine = await call("GET", "/api/specialist-portal/clients", { token: SPEC() });
  assert.deepEqual(mine.json.map((c) => c.name), ["Amina Otieno"]);
  assert.equal((await call("GET", "/api/specialist-portal/bookings/theirs", { token: SPEC() })).status, 404);
  assert.equal((await call("GET", "/api/pretreatment/bookings/mine", { token: STAFF() })).status, 403);
  assert.equal((await call("GET", "/api/pretreatment/bookings/mine", { token: SPEC() })).status, 403);
});

// ---------- 2. referrals by name and phone ----------

test("registration: 'referred by' is matched to an existing client by phone, in any format", async () => {
  reset();
  const r = await register({ referredBy: { name: "Amina O.", phone: "+1 913.555.0101" } });
  assert.equal(r.status, 201);
  const row = db.clientReferral[0];
  assert.equal(row.refereeId, r.json.id);
  assert.equal(row.referrerId, "c1"); // matched to Amina by her phone number
  assert.equal(row.status, "PENDING");
  assert.equal(row.referrerName, "Amina O."); assert.equal(row.referrerPhone, "+1 913.555.0101"); assert.equal(row.referrerPhoneNorm, "9135550101");
  assert.equal(db.referralCode.length, 0); // no code is issued
  const me = await call("GET", "/api/account/me", { token: r.json.token });
  assert.deepEqual(me.json.referral, { recorded: true, canAdd: false });
  assert.ok(!me.text.includes("Amina") && !me.text.includes("9135550101")); // the client is never shown who it matched
});

test("registration: no match, several matches and the client's own number are recorded as unmatched with a reason", async () => {
  reset();
  const none = await register({ email: "n1@example.test", referredBy: { name: "Nobody", phone: "913-555-7777" } });
  assert.equal(none.status, 201);
  assert.deepEqual([db.clientReferral[0].status, db.clientReferral[0].referrerId, db.clientReferral[0].note], ["UNMATCHED", null, "No client has this phone number."]);

  db.member.push({ id: "c9", firstName: "Dup", lastName: "Phone", email: "dup@example.test", mobile: "9135550102", passwordHash: "H" }); // c2 has the same number
  const many = await register({ email: "n2@example.test", mobile: "913-555-0188", referredBy: { name: "Ben", phone: "913-555-0102" } });
  assert.equal(many.status, 201);
  assert.deepEqual([db.clientReferral[1].status, db.clientReferral[1].note], ["UNMATCHED", "More than one client has this phone number."]);

  const own = await register({ email: "n3@example.test", mobile: "913-555-0177", referredBy: { name: "Me", phone: "(913) 555-0177" } });
  assert.equal(own.status, 201);
  assert.deepEqual([db.clientReferral[2].status, db.clientReferral[2].referrerId], ["UNMATCHED", null]);
  assert.match(db.clientReferral[2].note, /own phone number/);
});

test("registration: the referral must be complete or empty, and never blocks registration when empty", async () => {
  reset();
  for (const bad of [{ name: "Only a name" }, { phone: "913-555-0101" }, { name: "A", phone: "12" }, { name: "x".repeat(101), phone: "913-555-0101" }, { name: " ", phone: "913-555-0101" }]) {
    const r = await register({ email: "bad@example.test", referredBy: bad });
    assert.equal(r.status, 400, JSON.stringify(bad));
  }
  assert.ok(!db.member.some((m) => m.email === "bad@example.test")); // no account was created by a refused request
  assert.equal((await register({ email: "ok1@example.test" })).status, 201);
  assert.equal((await register({ email: "ok2@example.test", referredBy: { name: "", phone: "" } })).status, 201);
  assert.equal(db.clientReferral.length, 0);
});

test("booking page: a client with none on file can add one before their first appointment; codes are gone", async () => {
  reset();
  const date = clinicDay(6);
  const body = (referredBy, extra = {}) => ({ treatmentId: "t1", requestedDate: date, requestedTime: "14:00", notificationChannel: "email", referredBy, ...extra });
  const me0 = await call("GET", "/api/account/me", { token: CLIENT("c2") });
  assert.deepEqual(me0.json.referral, { recorded: false, canAdd: true });
  // an incomplete pair is refused and nothing is saved
  const before = db.booking.length;
  assert.equal((await call("POST", "/api/bookings", { token: CLIENT("c2"), body: body({ name: "Amina" }) })).status, 400);
  assert.equal(db.booking.length, before);
  const ok = await call("POST", "/api/bookings", { token: CLIENT("c2"), body: body({ name: "Amina O", phone: "913 555 0101" }) });
  assert.equal(ok.status, 201);
  assert.deepEqual(Object.keys(ok.json).sort(), ["id", "requestedDatetime", "status"]); // no referral code in the answer
  assert.equal(db.clientReferral.length, 1);
  assert.deepEqual([db.clientReferral[0].refereeId, db.clientReferral[0].referrerId, db.clientReferral[0].status], ["c2", "c1", "PENDING"]);
  assert.equal(db.referralCode.length, 0);
  // already on file: a second one is ignored, not an error, and the first stays
  const again = await call("POST", "/api/bookings", { token: CLIENT("c2"), body: body({ name: "Cy", phone: "913-555-0103" }, { requestedTime: "15:30" }) });
  assert.equal(again.status, 201); assert.equal(db.clientReferral.length, 1); assert.equal(db.clientReferral[0].referrerId, "c1");
  assert.deepEqual((await call("GET", "/api/account/me", { token: CLIENT("c2") })).json.referral, { recorded: true, canAdd: false });
  // an old referredByCode in the request does nothing
  const old = await call("POST", "/api/bookings", { token: CLIENT("c3"), body: { treatmentId: "t1", requestedDate: date, requestedTime: "16:00", notificationChannel: "email", referredByCode: "AMINA1234" } });
  assert.equal(old.status, 201); assert.equal(db.referralCode.length, 0); assert.equal(db.clientReferral.length, 1);
  // after a first appointment has been confirmed it is too late
  booking({ memberId: "c3", status: "CONFIRMED" });
  assert.deepEqual((await call("GET", "/api/account/me", { token: CLIENT("c3") })).json.referral, { recorded: false, canAdd: false });
  assert.equal((await call("POST", "/api/bookings", { token: CLIENT("c3"), body: body({ name: "Amina", phone: "913-555-0101" }, { requestedTime: "17:00" }) })).status, 400);
});

test("the reward: a matched referral is earned when the referred client's FIRST appointment is confirmed", async () => {
  reset();
  const r = await register({ referredBy: { name: "Amina", phone: "913-555-0101" } });
  const refereeId = r.json.id;
  const b1 = booking({ id: "first", memberId: refereeId, status: "PENDING" });
  const b2 = booking({ id: "second", memberId: refereeId, status: "PENDING" });
  assert.equal(db.clientReferral[0].status, "PENDING"); // requesting is not enough
  const confirm = (id) => call("PATCH", `/api/bookings/${id}/confirm`, { token: STAFF(), body: { paymentOption: "PAY_LATER" } });
  assert.equal((await confirm(b2.id)).status, 200); // the one confirmed first is the first appointment
  const row = db.clientReferral[0];
  assert.equal(row.status, "EARNED"); assert.equal(row.earnedBookingId, "second"); assert.ok(row.earnedAt);
  const stamp = String(row.earnedAt);
  assert.equal((await confirm(b1.id)).status, 200);
  assert.equal(db.clientReferral[0].earnedBookingId, "second"); assert.equal(String(db.clientReferral[0].earnedAt), stamp); // not earned twice
  assert.equal(db.referral.length, 0); // the old code-based table is not touched

  // an unmatched referral is not earned by confirming; staff fix it afterwards
  const u = await register({ email: "u@example.test", mobile: "913-555-0166", referredBy: { name: "Who", phone: "913-555-7000" } });
  const ub = booking({ id: "ubook", memberId: u.json.id, status: "PENDING" });
  await confirm(ub.id);
  const ur = db.clientReferral.find((x) => x.refereeId === u.json.id);
  assert.equal(ur.status, "UNMATCHED");
  const fixed = await call("PATCH", `/api/referrals/${ur.id}/match`, { token: STAFF(), body: { referrerId: "c3" } });
  assert.equal(fixed.status, 200); assert.equal(fixed.json.status, "EARNED"); // their first appointment was already confirmed
  assert.equal(db.clientReferral.find((x) => x.id === ur.id).earnedBookingId, "ubook");
  assert.equal(db.clientReferral.find((x) => x.id === ur.id).matchedById, "a2");
});

test("Referrals admin page: unmatched ones are listed with the reason; staff fix by choosing a client or correcting the phone", async () => {
  reset();
  await register({ email: "u1@example.test", mobile: "913-555-0166", referredBy: { name: "Typo Person", phone: "913-555-0107" } }); // off by one digit
  await register({ email: "m1@example.test", mobile: "913-555-0155", referredBy: { name: "Ben", phone: "913-555-0102" } });
  for (const t of [SPEC(), CLIENT("c1")]) assert.equal((await call("GET", "/api/referrals", { token: t })).status, 403);
  assert.equal((await call("GET", "/api/referrals")).status, 401);
  const list = await call("GET", "/api/referrals", { token: STAFF() });
  assert.equal(list.status, 200); assert.equal(list.json.length, 2);
  const un = list.json.find((r) => r.status === "UNMATCHED");
  assert.equal(un.typedName, "Typo Person"); assert.equal(un.typedPhone, "913-555-0107"); assert.equal(un.note, "No client has this phone number.");
  assert.equal(un.referee.name, "New Client"); assert.equal(un.referrer, null);
  assert.equal(list.json.find((r) => r.status === "PENDING").referrer.name, "Ben Kamau");
  assert.ok(!list.text.includes("passwordHash") && !list.text.includes("email"));

  // correct the phone number: it matches this time
  assert.equal((await call("PATCH", `/api/referrals/${un.id}/details`, { token: STAFF(), body: { name: "Cy", phone: "(913) 555-0103" } })).status, 200);
  const row = db.clientReferral.find((r) => r.id === un.id);
  assert.deepEqual([row.status, row.referrerId, row.referrerName], ["PENDING", "c3", "Cy"]);
  // bad input, wrong ids, picking the client themselves
  assert.equal((await call("PATCH", `/api/referrals/${un.id}/details`, { token: STAFF(), body: { name: "x" } })).status, 400);
  assert.equal((await call("PATCH", `/api/referrals/${un.id}/match`, { token: STAFF(), body: {} })).status, 400);
  assert.equal((await call("PATCH", `/api/referrals/${un.id}/match`, { token: STAFF(), body: { referrerId: "nope" } })).status, 404);
  assert.equal((await call("PATCH", `/api/referrals/${un.id}/match`, { token: STAFF(), body: { referrerId: row.refereeId } })).status, 400);
  assert.equal((await call("PATCH", `/api/referrals/nope/match`, { token: STAFF(), body: { referrerId: "c1" } })).status, 404);
  assert.equal((await call("PATCH", `/api/referrals/${un.id}/match`, { token: STAFF(), body: { referrerId: "c1" } })).status, 200); // staff can change a pending referrer
  assert.equal(db.clientReferral.find((r) => r.id === un.id).referrerId, "c1");
});

test("redeeming: only an earned reward, existing flow unchanged; earned or redeemed referrals are locked", async () => {
  reset();
  const r = await register({ referredBy: { name: "Amina", phone: "913-555-0101" } });
  const id = db.clientReferral[0].id;
  assert.equal((await call("PATCH", `/api/referrals/${id}/redeem`, { token: STAFF() })).status, 409); // still pending
  assert.equal((await call("PATCH", `/api/referrals/nope/redeem`, { token: STAFF() })).status, 404);
  const b = booking({ memberId: r.json.id });
  await call("PATCH", `/api/bookings/${b.id}/confirm`, { token: STAFF(), body: { paymentOption: "PAY_LATER" } });
  assert.equal(db.clientReferral[0].status, "EARNED");
  assert.equal((await call("PATCH", `/api/referrals/${id}/match`, { token: STAFF(), body: { referrerId: "c3" } })).status, 409); // locked
  assert.equal((await call("PATCH", `/api/referrals/${id}/details`, { token: STAFF(), body: { name: "x", phone: "913-555-0103" } })).status, 409);
  assert.equal((await call("PATCH", `/api/referrals/${id}/redeem`, { token: STAFF() })).status, 200);
  assert.deepEqual([db.clientReferral[0].status, !!db.clientReferral[0].redeemedAt], ["REDEEMED", true]);
  assert.equal((await call("PATCH", `/api/referrals/${id}/redeem`, { token: STAFF() })).status, 409); // not twice
  // the old public code check is gone
  assert.equal((await call("GET", "/api/referrals/validate/ABC123")).status, 404);
});

// ---------- 3. review requests ----------

const completedBy = { staff: (id) => call("POST", `/api/bookings/${id}/complete`, { token: STAFF(), body: { notes: "done" } }), specialist: (id) => call("POST", `/api/specialist-portal/bookings/${id}/complete`, { token: SPEC(), body: { notes: "done" } }) };

test("completing a booking emails the client a single-use review link that expires after 30 days (REVIEW_REQUEST)", async () => {
  reset();
  process.env.EMAIL_ENABLED = "true"; process.env.BREVO_API_KEY = "k"; process.env.MAIL_FROM_EMAIL = "from@example.test";
  const mails = [];
  global.fetch = async (url, opts) => { if (String(url).startsWith(base)) return realFetch(url, opts); mails.push(JSON.parse(opts.body)); return { ok: true, json: async () => ({ messageId: "m" }) }; };
  try {
    for (const [who, complete] of Object.entries(completedBy)) {
      const b = booking({ memberId: "c1", status: "CONFIRMED", requestedDatetime: new Date(Date.now() - 3 * HOUR) });
      assert.equal((await complete(b.id)).status, 200, who);
      assert.ok(await waitFor(() => db.emailLog.some((l) => l.type === "REVIEW_REQUEST" && l.bookingId === b.id)), who);
      const log = db.emailLog.find((l) => l.type === "REVIEW_REQUEST" && l.bookingId === b.id);
      assert.deepEqual([log.toEmail, log.status], ["amina@example.test", "SENT"], who);
      assert.equal(log.sentById, who === "staff" ? "a2" : "uA");
      const review = db.review.find((r) => r.bookingId === b.id);
      assert.ok(review && review.token && !review.submittedAt && !review.isPublished); // one review per booking, not published
      const days = (new Date(review.expiresAt).getTime() - Date.now()) / DAY;
      assert.ok(days > 29.9 && days <= 30.01, `expires in ${days} days`);
      const mail = mails.find((m) => m.to[0].email === "amina@example.test" && m.subject === "How was your visit?");
      assert.ok(mail, who);
      assert.match(mail.htmlContent, new RegExp(`href="https://site\\.example\\.test/leave-review\\.html\\?token=${review.token}"`));
      assert.match(mail.htmlContent, /Share your feedback/);
      assert.match(mail.htmlContent, /Hello Amina/); assert.match(mail.htmlContent, /Hydrafacial/);
      assert.ok(!mail.htmlContent.includes("—") && !/!(?!DOCTYPE)/.test(mail.htmlContent), "voice: no em dashes or exclamation marks");
      for (const secret of ["PRIVATE-NOTE", "done", "913-555", "Dr Alpha"]) assert.ok(!mail.htmlContent.includes(secret), secret);
      mails.length = 0;
    }
    assert.equal(db.review.filter((r) => r.isPublished).length, 0); // who publishes reviews is unchanged
  } finally { global.fetch = realFetch; delete process.env.EMAIL_ENABLED; }
});

test("review request: EMAIL_ENABLED off is SKIPPED, a failing send never blocks completing, nothing is sent when completing is refused", async () => {
  reset();
  const b1 = booking({ memberId: "c1", status: "CONFIRMED", requestedDatetime: new Date(Date.now() - HOUR) });
  assert.equal((await completedBy.staff(b1.id)).status, 200);
  assert.ok(await waitFor(() => db.emailLog.some((l) => l.type === "REVIEW_REQUEST")));
  assert.deepEqual([db.emailLog[0].status, db.booking.find((b) => b.id === b1.id).status], ["SKIPPED", "COMPLETED"]);

  process.env.EMAIL_ENABLED = "true"; process.env.BREVO_API_KEY = "k"; process.env.MAIL_FROM_EMAIL = "from@example.test";
  global.fetch = async (url, opts) => { if (String(url).startsWith(base)) return realFetch(url, opts); throw new Error("network down"); };
  try {
    db.emailLog.length = 0;
    const b2 = booking({ memberId: "c2", guestEmail: "ben@example.test", status: "CONFIRMED", requestedDatetime: new Date(Date.now() - HOUR) });
    const done = await completedBy.specialist(b2.id);
    assert.equal(done.status, 200); // completing is not blocked
    assert.equal(db.booking.find((b) => b.id === b2.id).status, "COMPLETED");
    assert.ok(await waitFor(() => db.emailLog.some((l) => l.type === "REVIEW_REQUEST" && l.status === "FAILED")));
  } finally { global.fetch = realFetch; delete process.env.EMAIL_ENABLED; }

  db.emailLog.length = 0;
  const future = booking({ memberId: "c1", status: "CONFIRMED", requestedDatetime: new Date(Date.now() + DAY) });
  const pending = booking({ memberId: "c1", status: "PENDING", requestedDatetime: new Date(Date.now() - HOUR) });
  assert.equal((await completedBy.staff(future.id)).status, 409);
  assert.equal((await completedBy.staff(pending.id)).status, 409);
  await new Promise((r) => setTimeout(r, 150));
  assert.ok(!db.emailLog.some((l) => l.type === "REVIEW_REQUEST"));
  // a booking that already has a submitted review is not asked again
  const reviewed = booking({ memberId: "c1", status: "CONFIRMED", requestedDatetime: new Date(Date.now() - HOUR) });
  db.review.push({ id: "r0", bookingId: reviewed.id, token: "t-old", rating: 5, submittedAt: new Date(), isPublished: false, createdAt: new Date() });
  assert.equal((await completedBy.staff(reviewed.id)).status, 200);
  await new Promise((r) => setTimeout(r, 150));
  assert.ok(!db.emailLog.some((l) => l.type === "REVIEW_REQUEST"));
});

test("review link: opens that booking's form, works once, and expires; responses carry no contact details or notes", async () => {
  reset();
  const b = booking({ memberId: "c1", status: "COMPLETED", completedAt: new Date(), guestPhone: "913-555-0101" });
  db.review.push({ id: "r1", bookingId: b.id, token: "tok-1", rating: null, comment: null, submittedAt: null, isPublished: false, expiresAt: new Date(Date.now() + 20 * DAY), createdAt: new Date() });
  const get = await call("GET", "/api/reviews/by-token/tok-1");
  assert.equal(get.status, 200);
  assert.deepEqual(Object.keys(get.json).sort(), ["requestedDatetime", "submittedAt", "treatment"]);
  assert.equal(get.json.treatment.name, "Hydrafacial");
  for (const leak of ["PRIVATE-NOTE", "amina@example.test", "913-555-0101", "memberId", "guestEmail", "specialist"]) assert.ok(!get.text.includes(leak), leak);
  assert.equal((await call("GET", "/api/reviews/by-token/nope")).status, 404);
  assert.equal((await call("POST", "/api/reviews/by-token/tok-1", { body: { rating: 0 } })).status, 400);
  assert.equal((await call("POST", "/api/reviews/by-token/tok-1", { body: { rating: 6 } })).status, 400);
  const sub = await call("POST", "/api/reviews/by-token/tok-1", { body: { rating: 5, comment: "  Lovely visit  " } });
  assert.equal(sub.status, 200);
  const row = db.review.find((r) => r.id === "r1");
  assert.deepEqual([row.rating, row.comment, row.isPublished, !!row.submittedAt], [5, "Lovely visit", false, true]); // waits for approval
  assert.equal((await call("POST", "/api/reviews/by-token/tok-1", { body: { rating: 1 } })).status, 409); // one review per booking
  assert.equal(db.review.find((r) => r.id === "r1").rating, 5);
  assert.ok((await call("GET", "/api/reviews/by-token/tok-1")).json.submittedAt); // the page then says "already submitted"

  // expired
  db.review.push({ id: "r2", bookingId: "other", token: "tok-old", submittedAt: null, isPublished: false, expiresAt: new Date(Date.now() - 1000), createdAt: new Date() });
  assert.equal((await call("GET", "/api/reviews/by-token/tok-old")).status, 410);
  const late = await call("POST", "/api/reviews/by-token/tok-old", { body: { rating: 5 } });
  assert.equal(late.status, 410); assert.match(late.json.error, /expired/);
  assert.ok(!db.review.find((r) => r.id === "r2").submittedAt);
  // links with no expiry (staff-shared earlier) still work
  db.review.push({ id: "r3", bookingId: "other2", token: "tok-none", submittedAt: null, isPublished: false, expiresAt: null, createdAt: new Date() });
  assert.equal((await call("POST", "/api/reviews/by-token/tok-none", { body: { rating: 4 } })).status, 200);
});

test("two quick submissions of the same review link: only one counts", async () => {
  reset();
  booking({ id: "bb", status: "COMPLETED" });
  db.review.push({ id: "r1", bookingId: "bb", token: "tok-r", submittedAt: null, isPublished: false, expiresAt: new Date(Date.now() + DAY), createdAt: new Date() });
  const [a, b] = await Promise.all([call("POST", "/api/reviews/by-token/tok-r", { body: { rating: 5 } }), call("POST", "/api/reviews/by-token/tok-r", { body: { rating: 1 } })]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
});

test("publishing reviews is unchanged: Super Admin approves; the public feed shows approved ones only, without contact details", async () => {
  reset();
  const b = booking({ status: "COMPLETED", guestPhone: "913-555-0101" });
  db.review.push(
    { id: "r1", bookingId: b.id, token: "t1", rating: 5, comment: "Great", submittedAt: new Date(), isPublished: false, createdAt: new Date() },
    { id: "r2", bookingId: b.id, token: "t2", rating: 4, comment: "Good", submittedAt: new Date(), isPublished: true, createdAt: new Date() },
  );
  assert.equal((await call("PATCH", "/api/reviews/r1/publish", { token: STAFF(), body: { isPublished: true } })).status, 403);
  const pub = await call("GET", "/api/reviews/public");
  assert.equal(pub.json.length, 1);
  assert.deepEqual(Object.keys(pub.json[0]).sort(), ["comment", "id", "rating", "submittedAt", "treatment"]);
  for (const leak of ["PRIVATE-NOTE", "amina@example.test", "913-555-0101", "token", "memberId"]) assert.ok(!pub.text.includes(leak), leak);
  assert.equal((await call("PATCH", "/api/reviews/r1/publish", { token: SUPER(), body: { isPublished: true } })).status, 200);
  assert.equal((await call("GET", "/api/reviews/public")).json.length, 2);
});
