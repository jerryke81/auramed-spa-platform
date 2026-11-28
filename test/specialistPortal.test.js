// Specialist logins, portal, Sessions panel, Mark as Complete, reschedule once, password reset.
// Routes run for real on a local port; prisma is an in-memory fake; fetch (Brevo) is mocked.
// EMAIL_ENABLED is off except in the two tests that need to read an email.
const test = require("node:test");
const assert = require("node:assert/strict");

process.env.JWT_SECRET = "test-secret";
process.env.JWT_EXPIRES_IN = "1h";
delete process.env.EMAIL_ENABLED;
delete process.env.MAIL_TEST_RECIPIENT;

const { emptyDb, install } = require("./helpers/fakePrisma");
const db = emptyDb();
install(db);

const express = require("express");
require("express-async-errors");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/api/admin", require("../src/routes/admin"));
app.use("/api/specialists", require("../src/routes/specialists"));
app.use("/api/specialist-portal", require("../src/routes/specialistPortal"));
app.use("/api/sessions", require("../src/routes/sessions"));
app.use("/api/bookings", require("../src/routes/bookings"));
app.use("/api/account", require("../src/routes/account"));
app.use("/api/clients", require("../src/routes/clients"));
app.use("/api/memberships", require("../src/routes/memberships"));
app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: "Internal server error" }); });

let base, server;
test.before(async () => {
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

const realFetch = global.fetch;
async function call(method, path, { token, body } = {}) {
  const res = await realFetch(base + path, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: "Bearer " + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch (e) {}
  return { status: res.status, json, text };
}
const tok = (sub, role) => jwt.sign({ sub, role }, process.env.JWT_SECRET, { expiresIn: "1h" });
const SUPER = () => tok("a1", "SUPER_ADMIN");
const STAFF = () => tok("a2", "STAFF");
const SPEC_A = () => tok("u_A", "SPECIALIST");
const SPEC_B = () => tok("u_B", "SPECIALIST");
const CLIENT1 = () => tok("c1", "CLIENT");
const CLIENT2 = () => tok("c2", "CLIENT");
const HOUR = 3600e3, DAY = 86400e3;
const PW = "initial-pass-123";

async function waitFor(cond, ms = 2000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (cond()) return true; await new Promise((r) => setTimeout(r, 20)); }
  return cond();
}
// A date 10+ days ahead as the clinic (Central) calendar sees it.
function clinicDay(offsetDays) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date(Date.now() + offsetDays * DAY));
}

let hashA, hashB;
test.before(async () => { hashA = await bcrypt.hash(PW, 4); hashB = await bcrypt.hash(PW, 4); });

function reset() {
  for (const k of Object.keys(db)) db[k].length = 0;
  db.member.push(
    { id: "c1", firstName: "Amina", lastName: "Otieno", email: "amina@example.test", mobile: "555-0101", passwordHash: "H", loyaltyPoints: 0 },
    { id: "c2", firstName: "Ben", lastName: "Kamau", email: "ben@example.test", mobile: "555-0102", passwordHash: "H", loyaltyPoints: 0 },
  );
  db.treatment.push({ id: "t1", name: "Hydrafacial", durationValue: 60, durationUnit: "MINUTES", costUsd: 120 });
  db.specialist.push(
    { id: "sA", name: "Dr Alpha", photoUrl: "/a.png", email: "alpha@example.test" },
    { id: "sB", name: "Dr Beta", photoUrl: "/b.png", email: "beta@example.test" },
  );
  db.adminUser.push(
    { id: "a1", name: "Admin", email: "admin@example.test", role: "SUPER_ADMIN", passwordHash: "x" },
    { id: "a2", name: "Staff One", email: "staff@example.test", role: "STAFF", passwordHash: "x" },
    { id: "u_A", name: "Dr Alpha", email: "alpha@example.test", role: "SPECIALIST", specialistId: "sA", passwordHash: hashA },
    { id: "u_B", name: "Dr Beta", email: "beta@example.test", role: "SPECIALIST", specialistId: "sB", passwordHash: hashB },
  );
}

function booking(o) {
  const b = {
    id: "b" + (db.booking.length + 1), memberId: "c1", guestName: "Amina Otieno", guestEmail: "amina@example.test", guestPhone: "555-0101",
    treatmentId: "t1", specialistId: "sA", requestedDatetime: new Date(Date.now() + 5 * DAY), status: "CONFIRMED",
    notificationChannel: "email", notes: "allergic to latex", createdAt: new Date(Date.now() - 2 * DAY), rescheduleCount: 0,
    paymentOption: "PAY_NOW", ...o,
  };
  db.booking.push(b);
  return b;
}

// ---------- specialist logins ----------

test("Create login: Super Admin only, initial password hashed, must change at first login", async () => {
  reset();
  db.adminUser.length = 0; db.adminUser.push({ id: "a1", name: "Admin", email: "admin@example.test", role: "SUPER_ADMIN", passwordHash: "x" }, { id: "a2", name: "Staff", email: "staff@example.test", role: "STAFF", passwordHash: "x" });
  const body = { specialistId: "sA", password: PW };
  assert.equal((await call("POST", "/api/admin/specialist-logins", { body })).status, 401);
  assert.equal((await call("POST", "/api/admin/specialist-logins", { body, token: STAFF() })).status, 403);
  assert.equal((await call("POST", "/api/admin/specialist-logins", { body: { specialistId: "sA", password: "short" }, token: SUPER() })).status, 400);
  assert.equal((await call("POST", "/api/admin/specialist-logins", { body: { specialistId: "nope", password: PW }, token: SUPER() })).status, 404);
  const r = await call("POST", "/api/admin/specialist-logins", { body, token: SUPER() });
  assert.equal(r.status, 201);
  assert.ok(!r.text.includes(PW) && !r.text.includes("passwordHash"));
  const u = db.adminUser.find((x) => x.specialistId === "sA");
  assert.equal(u.role, "SPECIALIST");
  assert.equal(u.email, "alpha@example.test"); // the specialist's own email is the login
  assert.equal(u.mustChangePassword, true);
  assert.notEqual(u.passwordHash, PW);
  assert.ok(await bcrypt.compare(PW, u.passwordHash));
  assert.equal((await call("POST", "/api/admin/specialist-logins", { body, token: SUPER() })).status, 409); // already has one
  db.specialist.push({ id: "sC", name: "No Email", photoUrl: "/c.png", email: null });
  assert.equal((await call("POST", "/api/admin/specialist-logins", { body: { specialistId: "sC", password: PW }, token: SUPER() })).status, 400);
});

test("first login forces a password change; the portal is blocked until then", async () => {
  reset();
  db.adminUser.find((u) => u.id === "u_A").mustChangePassword = true;
  const login = await call("POST", "/api/admin/login", { body: { email: "alpha@example.test", password: PW } });
  assert.equal(login.status, 200);
  assert.equal(login.json.role, "SPECIALIST");
  assert.equal(login.json.mustChangePassword, true);
  const blocked = await call("GET", "/api/specialist-portal/schedule", { token: login.json.token });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.json.code, "PASSWORD_CHANGE_REQUIRED");
  assert.equal((await call("POST", "/api/admin/change-password", { token: login.json.token, body: { currentPassword: "wrong-wrong-1", newPassword: "my-own-password-9" } })).status, 400);
  assert.equal((await call("POST", "/api/admin/change-password", { token: login.json.token, body: { currentPassword: PW, newPassword: "short" } })).status, 400);
  assert.equal((await call("POST", "/api/admin/change-password", { token: login.json.token, body: { currentPassword: PW, newPassword: PW } })).status, 400);
  const ok = await call("POST", "/api/admin/change-password", { token: login.json.token, body: { currentPassword: PW, newPassword: "my-own-password-9" } });
  assert.equal(ok.status, 200);
  assert.equal((await call("GET", "/api/specialist-portal/schedule", { token: login.json.token })).status, 200);
  assert.equal((await call("POST", "/api/admin/login", { body: { email: "alpha@example.test", password: PW } })).status, 401);
  const again = await call("POST", "/api/admin/login", { body: { email: "alpha@example.test", password: "my-own-password-9" } });
  assert.equal(again.json.mustChangePassword, false);
});

test("Reset password sets a new initial password; Disable stops the login and existing sessions", async () => {
  reset();
  assert.equal((await call("PATCH", "/api/admin/specialist-logins/sA/reset-password", { token: STAFF(), body: { password: "another-pass-123" } })).status, 403);
  assert.equal((await call("PATCH", "/api/admin/specialist-logins/sA/reset-password", { token: SUPER(), body: { password: "short" } })).status, 400);
  const r = await call("PATCH", "/api/admin/specialist-logins/sA/reset-password", { token: SUPER(), body: { password: "another-pass-123" } });
  assert.equal(r.status, 200);
  assert.ok(!r.text.includes("another-pass-123"));
  const u = db.adminUser.find((x) => x.id === "u_A");
  assert.equal(u.mustChangePassword, true);
  assert.ok(await bcrypt.compare("another-pass-123", u.passwordHash));
  u.mustChangePassword = false;

  const token = SPEC_A();
  assert.equal((await call("GET", "/api/specialist-portal/me", { token })).status, 200);
  assert.equal((await call("PATCH", "/api/admin/specialist-logins/sA/disable", { token: SUPER() })).status, 200);
  assert.equal((await call("GET", "/api/specialist-portal/me", { token })).status, 403); // existing token stops working at once
  const login = await call("POST", "/api/admin/login", { body: { email: "alpha@example.test", password: "another-pass-123" } });
  assert.equal(login.status, 403);
  assert.match(login.json.error, /disabled/);
  assert.equal((await call("PATCH", "/api/admin/specialist-logins/sA/enable", { token: SUPER() })).status, 200);
  assert.equal((await call("GET", "/api/specialist-portal/me", { token })).status, 200);
});

test("specialist email is the login email: editing one keeps the other in step; deleting removes the login", async () => {
  reset();
  const put = await call("PUT", "/api/specialists/sA", { token: SUPER(), body: { name: "Dr Alpha", email: "alpha.new@example.test" } });
  assert.equal(put.status, 200);
  assert.equal(db.adminUser.find((u) => u.id === "u_A").email, "alpha.new@example.test");
  assert.equal((await call("PUT", "/api/specialists/sA", { token: SUPER(), body: { name: "Dr Alpha", email: "beta@example.test" } })).status, 409);
  assert.equal((await call("PUT", "/api/specialists/sA", { token: SUPER(), body: { name: "Dr Alpha", email: "" } })).status, 400);
  assert.equal((await call("DELETE", "/api/specialists/sB", { token: SUPER() })).status, 204);
  assert.ok(!db.adminUser.some((u) => u.id === "u_B"));
});

test("public specialist endpoints never return emails, logins or password data; the admin list shows login status only", async () => {
  reset();
  const list = await call("GET", "/api/specialists");
  const one = await call("GET", "/api/specialists/sA");
  for (const r of [list, one]) {
    assert.equal(r.status, 200);
    for (const leak of ["alpha@example.test", "beta@example.test", "email", "passwordHash", "login", "mustChangePassword", "isActive"]) assert.ok(!r.text.includes(leak), `public response leaked ${leak}`);
  }
  assert.equal((await call("GET", "/api/specialists/admin/all", { token: STAFF() })).status, 403);
  assert.equal((await call("GET", "/api/specialists/admin/all", { token: SPEC_A() })).status, 403);
  const admin = await call("GET", "/api/specialists/admin/all", { token: SUPER() });
  assert.equal(admin.json.find((s) => s.id === "sA").login.exists, true);
  assert.ok(!admin.text.includes("passwordHash") && !admin.text.includes("$2"));
});

// ---------- role isolation ----------

test("a specialist sees only their own bookings, sessions and clients, and nothing of another specialist", async () => {
  reset();
  booking({ id: "mine1", specialistId: "sA", memberId: "c1" });
  booking({ id: "mine2", specialistId: "sA", memberId: "c1", requestedDatetime: new Date(Date.now() + 9 * DAY) });
  booking({ id: "theirs", specialistId: "sB", memberId: "c2", guestName: "Ben Kamau", guestEmail: "ben@example.test", guestPhone: "555-0102", notes: "secret note for B" });

  const sched = await call("GET", "/api/specialist-portal/schedule", { token: SPEC_A() });
  assert.deepEqual(sched.json.upcoming.map((b) => b.id), ["mine1", "mine2"]); // soonest first
  assert.ok(!sched.text.includes("theirs") && !sched.text.includes("Ben"));

  assert.equal((await call("GET", "/api/specialist-portal/bookings/theirs", { token: SPEC_A() })).status, 404);
  assert.equal((await call("GET", "/api/specialist-portal/bookings/mine1", { token: SPEC_A() })).status, 200);
  assert.equal((await call("GET", "/api/specialist-portal/bookings/mine1", { token: SPEC_B() })).status, 404);
  assert.equal((await call("GET", "/api/specialist-portal/sessions/theirs", { token: SPEC_A() })).status, 404);
  assert.equal((await call("POST", "/api/specialist-portal/bookings/theirs/complete", { token: SPEC_A(), body: {} })).status, 404);
  assert.equal((await call("POST", "/api/specialist-portal/bookings/theirs/reschedule", { token: SPEC_A(), body: { date: clinicDay(12), time: "10:00" } })).status, 404);
  assert.equal(db.booking.find((b) => b.id === "theirs").rescheduleCount, 0);

  const sessions = await call("GET", "/api/specialist-portal/sessions", { token: SPEC_A() });
  assert.equal(sessions.json.total, 2);
  assert.ok(!sessions.text.includes("Ben"));
  // a specialist cannot widen the scope with a query parameter
  const wide = await call("GET", "/api/specialist-portal/sessions?specialist=sB&clientName=Ben", { token: SPEC_A() });
  assert.equal(wide.json.total, 0);

  const clients = await call("GET", "/api/specialist-portal/clients", { token: SPEC_A() });
  assert.deepEqual(clients.json.map((c) => c.name), ["Amina Otieno"]);
  assert.equal(clients.json[0].bookings.length, 2);
  assert.ok(!clients.text.includes("ben@example.test"));
});

test("a specialist is refused by every admin and staff endpoint (server-side)", async () => {
  reset();
  booking({ id: "b1" });
  const t = SPEC_A();
  const checks = [
    ["GET", "/api/bookings"], ["GET", "/api/bookings/pending"], ["PATCH", "/api/bookings/b1/confirm"], ["PATCH", "/api/bookings/b1/assign"],
    ["POST", "/api/bookings/b1/complete"], ["POST", "/api/bookings/b1/reschedule"],
    ["GET", "/api/sessions"], ["GET", "/api/sessions/b1"], ["DELETE", "/api/clients/x"], ["GET", "/api/memberships/members"], ["GET", "/api/memberships/fees"],
    ["GET", "/api/specialists/admin/all"], ["POST", "/api/admin/specialist-logins"], ["GET", "/api/admin/staff-accounts"],
  ];
  for (const [m, p] of checks) assert.equal((await call(m, p, { token: t, body: m === "GET" ? undefined : {} })).status, 403, `${m} ${p}`);
  // and staff/admin/client tokens cannot use the portal
  for (const tk of [SUPER(), STAFF(), CLIENT1()]) assert.equal((await call("GET", "/api/specialist-portal/schedule", { token: tk })).status, 403);
  assert.equal((await call("GET", "/api/specialist-portal/schedule")).status, 401);
});

test("portal booking detail is whitelisted: client contact and notes, no payment or internal fields", async () => {
  reset();
  booking({ id: "b1", status: "CONFIRMED" });
  db.payment = [];
  const r = await call("GET", "/api/specialist-portal/bookings/b1", { token: SPEC_A() });
  assert.equal(r.status, 200);
  assert.equal(r.json.client.name, "Amina Otieno");
  assert.equal(r.json.client.phone, "555-0101");
  assert.equal(r.json.client.email, "amina@example.test");
  assert.equal(r.json.customerNotes, "allergic to latex");
  assert.equal(r.json.formStatus, null);
  for (const leak of ["paymentOption", "PAY_NOW", "memberId", "specialistId", "alpha@example.test", "passwordHash", "loyaltyPoints", "notificationChannel", "referredByCode", "costUsd"]) {
    assert.ok(!r.text.includes(leak), `leaked ${leak}`);
  }
});

// ---------- Mark as Complete ----------

test("complete rules: confirmed, own booking, start time passed; notes archived; never goes back", async () => {
  reset();
  booking({ id: "future", requestedDatetime: new Date(Date.now() + 2 * HOUR) });
  booking({ id: "pending", status: "PENDING", requestedDatetime: new Date(Date.now() - 2 * HOUR) });
  booking({ id: "past", requestedDatetime: new Date(Date.now() - 2 * HOUR) });
  const t = SPEC_A();
  const f = await call("POST", "/api/specialist-portal/bookings/future/complete", { token: t, body: {} });
  assert.equal(f.status, 409); assert.equal(f.json.code, "NOT_STARTED");
  assert.equal((await call("POST", "/api/specialist-portal/bookings/pending/complete", { token: t, body: {} })).json.code, "NOT_CONFIRMED");
  assert.equal((await call("POST", "/api/specialist-portal/bookings/past/complete", { token: t, body: { notes: "x".repeat(5001) } })).status, 400);
  const ok = await call("POST", "/api/specialist-portal/bookings/past/complete", { token: t, body: { notes: "  Skin responded well.  " } });
  assert.equal(ok.status, 200);
  const b = db.booking.find((x) => x.id === "past");
  assert.equal(b.status, "COMPLETED");
  assert.ok(b.completedAt);
  assert.equal(b.completedById, "u_A");
  assert.equal(b.completionNotes, "Skin responded well.");
  assert.equal((await call("POST", "/api/specialist-portal/bookings/past/complete", { token: t, body: {} })).json.code, "ALREADY_COMPLETE");

  // a completed booking cannot go back to confirmed, declined, or be re-assigned
  const confirm = await call("PATCH", "/api/bookings/past/confirm", { token: SUPER(), body: { paymentOption: "PAY_NOW" } });
  assert.equal(confirm.status, 200);
  assert.equal(db.booking.find((x) => x.id === "past").status, "COMPLETED");
  assert.equal((await call("PATCH", "/api/bookings/past/decline", { token: SUPER() })).status, 409);
  assert.equal((await call("PATCH", "/api/bookings/past/assign", { token: SUPER(), body: { specialistId: "sB" } })).status, 409);
  assert.equal(db.booking.find((x) => x.id === "past").status, "COMPLETED");
});

test("Super Admin and Staff can also mark complete, with notes, under the same rules", async () => {
  reset();
  booking({ id: "p1", requestedDatetime: new Date(Date.now() - HOUR) });
  booking({ id: "p2", requestedDatetime: new Date(Date.now() - HOUR) });
  booking({ id: "f1", requestedDatetime: new Date(Date.now() + HOUR) });
  assert.equal((await call("POST", "/api/bookings/p1/complete", { token: CLIENT1(), body: {} })).status, 403);
  assert.equal((await call("POST", "/api/bookings/p1/complete", { token: STAFF(), body: { notes: "Done by staff" } })).status, 200);
  assert.equal(db.booking.find((b) => b.id === "p1").completedById, "a2");
  assert.equal((await call("POST", "/api/bookings/p2/complete", { token: SUPER(), body: {} })).status, 200);
  assert.equal((await call("POST", "/api/bookings/f1/complete", { token: SUPER(), body: {} })).status, 409);
  assert.equal((await call("POST", "/api/bookings/nope/complete", { token: SUPER(), body: {} })).status, 404);
});

// ---------- reschedule once ----------

test("reschedule works once: Central Time, logged, specialist and status kept, then 409 for everyone", async () => {
  reset();
  booking({ id: "r1", requestedDatetime: new Date(Date.now() + 3 * DAY), status: "CONFIRMED" });
  const day = clinicDay(12);
  const r = await call("POST", "/api/bookings/r1/reschedule", { token: STAFF(), body: { date: day, time: "10:00" } });
  assert.equal(r.status, 200);
  const b = db.booking.find((x) => x.id === "r1");
  assert.equal(b.rescheduleCount, 1);
  assert.equal(b.status, "CONFIRMED");
  assert.equal(b.specialistId, "sA");
  assert.ok(b.originalDatetime && b.rescheduledAt);
  // 10:00 on that clinic day, read as America/Chicago
  const wall = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(b.requestedDatetime);
  assert.equal(wall, "10:00");
  assert.equal(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(b.requestedDatetime), day);
  assert.equal(db.bookingRescheduleLog.length, 1);
  assert.equal(db.bookingRescheduleLog[0].actorRole, "STAFF");
  assert.equal(db.bookingRescheduleLog[0].actorId, "a2");
  assert.ok(db.bookingRescheduleLog[0].oldDatetime && db.bookingRescheduleLog[0].newDatetime);

  const MSG = "This client has already rescheduled once and cannot reschedule again.";
  const again = [
    await call("POST", "/api/bookings/r1/reschedule", { token: SUPER(), body: { date: clinicDay(14), time: "11:00" } }),
    await call("POST", "/api/bookings/r1/reschedule", { token: STAFF(), body: { date: clinicDay(14), time: "11:00" } }),
    await call("POST", "/api/specialist-portal/bookings/r1/reschedule", { token: SPEC_A(), body: { date: clinicDay(14), time: "11:00" } }),
    await call("POST", "/api/account/bookings/r1/reschedule", { token: CLIENT1(), body: { date: clinicDay(14), time: "11:00" } }),
  ];
  for (const a of again) { assert.equal(a.status, 409); assert.equal(a.json.error, MSG); }
  assert.equal(db.bookingRescheduleLog.length, 1);
  // the client's own view says it was rescheduled once and offers no more
  const me = await call("GET", "/api/account/me", { token: CLIENT1() });
  assert.equal(me.json.bookings[0].canReschedule, false);
  assert.equal(me.json.bookings[0].rescheduleCount, 1);
});

test("a client reschedules their own appointment once, never someone else's", async () => {
  reset();
  booking({ id: "mine", memberId: "c1", requestedDatetime: new Date(Date.now() + 3 * DAY), status: "PENDING", specialistId: null });
  booking({ id: "other", memberId: "c2", requestedDatetime: new Date(Date.now() + 3 * DAY) });
  const body = { date: clinicDay(11), time: "14:30" };
  assert.equal((await call("POST", "/api/account/bookings/mine/reschedule", { body })).status, 401);
  assert.equal((await call("POST", "/api/account/bookings/other/reschedule", { token: CLIENT1(), body })).status, 404);
  assert.equal((await call("POST", "/api/account/bookings/mine/reschedule", { token: SPEC_A(), body })).status, 403);
  assert.equal((await call("POST", "/api/account/bookings/mine/reschedule", { token: CLIENT1(), body })).status, 200);
  assert.equal(db.booking.find((b) => b.id === "mine").status, "PENDING");
  assert.equal(db.bookingRescheduleLog[0].actorRole, "CLIENT");
  assert.equal(db.booking.find((b) => b.id === "other").rescheduleCount, 0);
  const second = await call("POST", "/api/account/bookings/mine/reschedule", { token: CLIENT1(), body: { date: clinicDay(13), time: "09:00" } });
  assert.equal(second.status, 409);
  assert.equal(second.json.error, "This client has already rescheduled once and cannot reschedule again.");
});

test("reschedule refuses past appointments, past new times, bad input, wrong statuses and a busy specialist", async () => {
  reset();
  booking({ id: "past", requestedDatetime: new Date(Date.now() - HOUR) });
  booking({ id: "done", status: "COMPLETED", requestedDatetime: new Date(Date.now() + DAY) });
  booking({ id: "dec", status: "DECLINED", requestedDatetime: new Date(Date.now() + DAY) });
  booking({ id: "ok", requestedDatetime: new Date(Date.now() + 4 * DAY) });
  const T = STAFF(); const good = { date: clinicDay(12), time: "10:00" };
  assert.equal((await call("POST", "/api/bookings/past/reschedule", { token: T, body: good })).json.code, "ALREADY_PAST");
  assert.equal((await call("POST", "/api/bookings/done/reschedule", { token: T, body: good })).json.code, "NOT_RESCHEDULABLE");
  assert.equal((await call("POST", "/api/bookings/dec/reschedule", { token: T, body: good })).json.code, "NOT_RESCHEDULABLE");
  assert.equal((await call("POST", "/api/bookings/ok/reschedule", { token: T, body: { date: clinicDay(-2), time: "10:00" } })).json.code, "NEW_IN_PAST");
  assert.equal((await call("POST", "/api/bookings/ok/reschedule", { token: T, body: { date: "tomorrow", time: "10:00" } })).json.code, "BAD_TIME");
  assert.equal((await call("POST", "/api/bookings/ok/reschedule", { token: T, body: {} })).json.code, "BAD_TIME");
  assert.equal((await call("POST", "/api/bookings/ok/reschedule", { token: T, body: { date: "2027-03-14", time: "02:30" } })).json.code, "NONEXISTENT_TIME");
  assert.equal(db.booking.find((b) => b.id === "ok").rescheduleCount, 0); // failures never use up the one reschedule

  // The specialist already has an overlapping 60-minute appointment: refused, and still not used up.
  const taken = await call("POST", "/api/bookings/ok/reschedule", { token: T, body: good });
  assert.equal(taken.status, 200); // free at that time
  db.booking.find((b) => b.id === "ok").rescheduleCount = 0;
  const when = db.booking.find((b) => b.id === "ok").requestedDatetime;
  booking({ id: "blocker", specialistId: "sA", requestedDatetime: new Date(when.getTime() + 30 * 60000), memberId: "c2" });
  booking({ id: "mover", specialistId: "sA", requestedDatetime: new Date(Date.now() + 6 * DAY), memberId: "c2" });
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(when);
  const o = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const busy = await call("POST", "/api/bookings/mover/reschedule", { token: T, body: { date: `${o.year}-${o.month}-${o.day}`, time: `${o.hour}:${o.minute}` } });
  assert.equal(busy.status, 409);
  assert.equal(busy.json.code, "SPECIALIST_BUSY");
  assert.equal(db.booking.find((b) => b.id === "mover").rescheduleCount, 0);
});

test("two reschedules sent at once: only one wins", async () => {
  reset();
  booking({ id: "race", requestedDatetime: new Date(Date.now() + 3 * DAY), specialistId: null });
  const [a, b] = await Promise.all([
    call("POST", "/api/bookings/race/reschedule", { token: STAFF(), body: { date: clinicDay(10), time: "10:00" } }),
    call("POST", "/api/bookings/race/reschedule", { token: SUPER(), body: { date: clinicDay(11), time: "10:00" } }),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  assert.equal(db.bookingRescheduleLog.length, 1);
});

test("reschedule emails: customer, staff and specialist, logged as RESCHEDULED; EMAIL_ENABLED off is SKIPPED and never blocks", async () => {
  reset();
  booking({ id: "e1", requestedDatetime: new Date(Date.now() + 3 * DAY) });
  const off = await call("POST", "/api/bookings/e1/reschedule", { token: STAFF(), body: { date: clinicDay(12), time: "10:00" } });
  assert.equal(off.status, 200);
  assert.ok(await waitFor(() => db.emailLog.length >= 3));
  assert.ok(db.emailLog.every((l) => l.type === "RESCHEDULED" && l.status === "SKIPPED" && l.bookingId === "e1"));
  const to = db.emailLog.map((l) => l.toEmail).sort();
  assert.deepEqual(to, ["admin@example.test", "alpha@example.test", "amina@example.test"].sort()); // not the staff member who did it

  // enabled: real content, old and new time in Central, no phone or notes in staff emails; a failing send never blocks
  process.env.EMAIL_ENABLED = "true"; process.env.BREVO_API_KEY = "k"; process.env.MAIL_FROM_EMAIL = "from@example.test";
  const sent = [];
  global.fetch = async (url, opts) => {
    if (String(url).startsWith(base)) return realFetch(url, opts);
    const p = JSON.parse(opts.body);
    if (p.to[0].email === "alpha@example.test") throw new Error("network down");
    sent.push(p);
    return { ok: true, json: async () => ({ messageId: "m" }) };
  };
  try {
    db.emailLog.length = 0;
    booking({ id: "e2", requestedDatetime: new Date(Date.now() + 3 * DAY) });
    const on = await call("POST", "/api/account/bookings/e2/reschedule", { token: CLIENT1(), body: { date: clinicDay(13), time: "15:00" } });
    assert.equal(on.status, 200);
    assert.ok(await waitFor(() => db.emailLog.length >= 3));
    const cust = sent.find((p) => p.to[0].email === "amina@example.test");
    assert.equal(cust.subject, "Your appointment has been rescheduled");
    assert.match(cust.htmlContent, /Central Time/);
    assert.match(cust.htmlContent, /previously/);
    assert.ok(!cust.htmlContent.includes("—") && !/!(?!DOCTYPE)/.test(cust.htmlContent));
    const staff = sent.find((p) => p.to[0].email === "staff@example.test");
    for (const secret of ["555-0101", "amina@example.test", "latex"]) assert.ok(!staff.htmlContent.includes(secret), secret);
    assert.ok(db.emailLog.some((l) => l.toEmail === "alpha@example.test" && l.status === "FAILED"));
    assert.ok(db.emailLog.every((l) => l.type === "RESCHEDULED"));
    assert.equal(db.booking.find((b) => b.id === "e2").rescheduleCount, 1);
  } finally {
    global.fetch = realFetch; delete process.env.EMAIL_ENABLED;
  }
});

// ---------- password reset ----------

test("forgot password: same answer for known and unknown emails, single-use hashed link, expires, logged as PASSWORD_RESET", async () => {
  reset();
  process.env.EMAIL_ENABLED = "true"; process.env.BREVO_API_KEY = "k"; process.env.MAIL_FROM_EMAIL = "from@example.test";
  const mails = [];
  global.fetch = async (url, opts) => {
    if (String(url).startsWith(base)) return realFetch(url, opts);
    mails.push(JSON.parse(opts.body));
    return { ok: true, json: async () => ({ messageId: "m" }) };
  };
  try {
    const known = await call("POST", "/api/admin/forgot-password", { body: { email: "alpha@example.test" } });
    const unknown = await call("POST", "/api/admin/forgot-password", { body: { email: "nobody@example.test" } });
    assert.equal(known.status, 200);
    assert.deepEqual(known.json, unknown.json); // never reveals whether an email exists
    assert.equal((await call("POST", "/api/admin/forgot-password", { body: {} })).status, 200);
    assert.ok(await waitFor(() => mails.length === 1));
    assert.equal(mails.length, 1);
    assert.equal(mails[0].to[0].email, "alpha@example.test");
    assert.ok(db.emailLog.some((l) => l.type === "PASSWORD_RESET" && l.toEmail === "alpha@example.test" && l.status === "SENT"));
    assert.equal(db.passwordResetToken.length, 1);

    const token = /token=([0-9a-f]{64})/.exec(mails[0].htmlContent)[1];
    assert.notEqual(db.passwordResetToken[0].tokenHash, token); // only a hash is stored
    assert.ok(!JSON.stringify(db.emailLog).includes(token)); // and the link is not logged

    // a second request within a minute does not mint another link
    await call("POST", "/api/admin/forgot-password", { body: { email: "alpha@example.test" } });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(db.passwordResetToken.length, 1);

    assert.equal((await call("POST", "/api/admin/reset-password", { body: { token, password: "short" } })).status, 400);
    assert.equal((await call("POST", "/api/admin/reset-password", { body: { token: "f".repeat(64), password: "brand-new-pass-1" } })).status, 400);
    const ok = await call("POST", "/api/admin/reset-password", { body: { token, password: "brand-new-pass-1" } });
    assert.equal(ok.status, 200);
    assert.ok(!ok.text.includes("brand-new-pass-1"));
    // single use
    assert.equal((await call("POST", "/api/admin/reset-password", { body: { token, password: "another-new-pass-2" } })).status, 400);
    assert.equal((await call("POST", "/api/admin/login", { body: { email: "alpha@example.test", password: "brand-new-pass-1" } })).status, 200);
    assert.equal((await call("POST", "/api/admin/login", { body: { email: "alpha@example.test", password: PW } })).status, 401);
  } finally {
    global.fetch = realFetch; delete process.env.EMAIL_ENABLED;
  }
});

test("reset link expiry, disabled logins, and reset clears the must-change flag", async () => {
  reset();
  const { newResetToken, RESET_TOKEN_TTL_MS } = require("../src/lib/passwords");
  assert.equal(RESET_TOKEN_TTL_MS, 3600000);
  const mk = (expiresAt) => { const t = newResetToken(); db.passwordResetToken.push({ id: "t" + Math.random(), adminUserId: "u_A", tokenHash: t.tokenHash, expiresAt, usedAt: null, createdAt: new Date() }); return t.token; };
  const expired = mk(new Date(Date.now() - 1000));
  const r1 = await call("POST", "/api/admin/reset-password", { body: { token: expired, password: "brand-new-pass-1" } });
  assert.equal(r1.status, 400);
  assert.match(r1.json.error, /not valid or has expired/);
  assert.ok(await bcrypt.compare(PW, db.adminUser.find((u) => u.id === "u_A").passwordHash)); // unchanged

  db.adminUser.find((u) => u.id === "u_A").mustChangePassword = true;
  const live = mk(new Date(Date.now() + 59 * 60000));
  const other = mk(new Date(Date.now() + 59 * 60000));
  assert.equal((await call("POST", "/api/admin/reset-password", { body: { token: live, password: "brand-new-pass-1" } })).status, 200);
  assert.equal(db.adminUser.find((u) => u.id === "u_A").mustChangePassword, false);
  // using one link invalidates the person's other open links
  assert.equal((await call("POST", "/api/admin/reset-password", { body: { token: other, password: "yet-another-pass-3" } })).status, 400);

  db.adminUser.find((u) => u.id === "u_A").isActive = false;
  const t3 = mk(new Date(Date.now() + 59 * 60000));
  assert.equal((await call("POST", "/api/admin/reset-password", { body: { token: t3, password: "yet-another-pass-3" } })).status, 400);
});

// ---------- Sessions panel ----------

test("Sessions panel: 12-month window, derived statuses, filters, search, pagination, detail with archived notes", async () => {
  reset();
  const past = (d) => new Date(Date.now() - d * DAY);
  booking({ id: "up", requestedDatetime: new Date(Date.now() + 3 * DAY), status: "CONFIRMED" });
  booking({ id: "done", requestedDatetime: past(10), status: "COMPLETED", completedAt: past(10), completionNotes: "Archived note", memberId: "c2", guestName: "Ben Kamau", specialistId: "sB" });
  booking({ id: "pend", requestedDatetime: new Date(Date.now() + 4 * DAY), status: "PENDING", specialistId: null });
  booking({ id: "dec", requestedDatetime: new Date(Date.now() + 5 * DAY), status: "DECLINED" });
  booking({ id: "old", requestedDatetime: past(400), status: "COMPLETED", completedAt: past(400) });
  for (const t of [tok("zz", "CLIENT")]) assert.equal((await call("GET", "/api/sessions", { token: t })).status, 403);
  assert.equal((await call("GET", "/api/sessions")).status, 401);

  const all = await call("GET", "/api/sessions", { token: STAFF() });
  assert.equal(all.status, 200);
  assert.equal(all.json.total, 4); // the 400-day-old one is outside the last 12 months
  assert.ok(!all.json.items.some((s) => s.id === "old"));
  const by = Object.fromEntries(all.json.items.map((s) => [s.id, s.status]));
  assert.deepEqual(by, { up: "UPCOMING", done: "COMPLETED", pend: "PENDING", dec: "DECLINED" });
  const row = all.json.items.find((s) => s.id === "done");
  assert.deepEqual(Object.keys(row).sort(), ["bookedAt", "clientEmail", "clientName", "doneAt", "formStatus", "id", "overdue", "requestedDatetime", "specialist", "status", "treatment"]);
  assert.equal(row.clientName, "Ben Kamau"); assert.equal(row.specialist, "Dr Beta"); assert.ok(row.doneAt && row.bookedAt);
  for (const leak of ["alpha@example.test", "beta@example.test", "paymentOption", "memberId", "passwordHash"]) assert.ok(!all.text.includes(leak), leak);

  const q = async (s) => (await call("GET", "/api/sessions?" + s, { token: SUPER() })).json;
  assert.deepEqual((await q("status=COMPLETED")).items.map((s) => s.id), ["done"]);
  assert.equal((await q("clientName=ben")).total, 1);
  assert.equal((await q("clientEmail=amina@")).total, 3);
  assert.equal((await q("specialist=sB")).total, 1);
  assert.equal((await q("q=hydra")).total, 4);
  assert.equal((await q("q=zzzz")).total, 0);
  const p = await q("pageSize=3&page=2");
  assert.equal(p.pages, 2); assert.equal(p.items.length, 1); assert.equal(p.page, 2);

  const detail = await call("GET", "/api/sessions/done", { token: STAFF() });
  assert.equal(detail.json.completionNotes, "Archived note");
  assert.equal(detail.json.formStatus, null); // no questionnaire on this treatment
  assert.equal((await call("GET", "/api/sessions/nope", { token: STAFF() })).status, 404);
});

test("a confirmed session past its time stays Upcoming but is flagged until someone marks it done", async () => {
  reset();
  booking({ id: "late", requestedDatetime: new Date(Date.now() - 3 * HOUR), status: "CONFIRMED" });
  const r = await call("GET", "/api/sessions?status=UPCOMING", { token: STAFF() });
  assert.equal(r.json.items[0].status, "UPCOMING");
  assert.equal(r.json.items[0].overdue, true);
});
