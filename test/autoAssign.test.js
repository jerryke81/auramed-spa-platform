// Automatic specialist assignment. Routes run for real on a local port; prisma is an in-memory fake;
// EMAIL_ENABLED is off (no real mail).
const test = require("node:test");
const assert = require("node:assert/strict");

process.env.JWT_SECRET = "test-secret";
process.env.JWT_EXPIRES_IN = "1h";
delete process.env.EMAIL_ENABLED;

const { emptyDb, install } = require("./helpers/fakePrisma");
const db = emptyDb();
const fake = install(db);

const express = require("express");
require("express-async-errors");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const { clinicLocalToUtc } = require("../src/lib/clinicTime");
const A = require("../src/lib/autoAssign");

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/api/bookings", require("../src/routes/bookings"));
app.use("/api/specialists", require("../src/routes/specialists"));
app.use((err, req, res, next) => { res.status(500).json({ error: "Internal server error" }); });

let base, server;
test.before(async () => { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => server.close());

async function call(method, path, { token, body } = {}) {
  const res = await fetch(base + path, {
    method, headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: "Bearer " + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch (e) {}
  return { status: res.status, json, text };
}
const tok = (sub, role) => jwt.sign({ sub, role }, process.env.JWT_SECRET, { expiresIn: "1h" });
const SUPER = () => tok("a1", "SUPER_ADMIN");
const STAFF = () => tok("a2", "STAFF");
const CLIENT = (id = "c1") => tok(id, "CLIENT");
const DAY = 86400e3;
const dateFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" });
const dowFmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", weekday: "short" });

// The next Central date (at least `min` days ahead) that falls on the given weekday: "mon".."sun".
function nextDay(key, min = 3) {
  for (let n = min; n < min + 14; n++) {
    const d = new Date(Date.now() + n * DAY);
    if (dowFmt.format(d).toLowerCase().slice(0, 3) === key) return dateFmt.format(d);
  }
}
const at = (date, time) => clinicLocalToUtc(date, time).date;

function reset() {
  for (const k of Object.keys(db)) db[k].length = 0;
  db.member.push(
    { id: "c1", firstName: "Amina", lastName: "Otieno", email: "amina@example.test", mobile: "555-0101", passwordHash: "H", loyaltyPoints: 0 },
    { id: "c2", firstName: "Ben", lastName: "Kamau", email: "ben@example.test", mobile: "555-0102", passwordHash: "H", loyaltyPoints: 0 },
  );
  db.treatment.push(
    { id: "t1", name: "Hydrafacial", durationValue: 60, durationUnit: "MINUTES", costUsd: 120 },
    { id: "t2", name: "Long treatment", durationValue: 2, durationUnit: "HOURS", costUsd: 200 },
    { id: "t3", name: "Unlinked", durationValue: 30, durationUnit: "MINUTES", costUsd: 50 },
  );
  for (const id of ["s1", "s2", "s3"]) db.specialist.push({ id, name: "Dr " + id, photoUrl: "/x.png", email: id + "@example.test", workingHours: null });
  for (const treatmentId of ["t1", "t2"]) for (const specialistId of ["s1", "s2"]) db.treatmentSpecialist.push({ treatmentId, specialistId });
  db.adminUser.push({ id: "a1", name: "Admin", email: "admin@example.test", role: "SUPER_ADMIN", passwordHash: "x" });
}
let n = 0;
function existing(o) { // a booking already on the books
  const b = { id: "e" + ++n, memberId: "c2", treatmentId: "t1", specialistId: "s1", status: "CONFIRMED", requestedDatetime: at(nextDay("tue"), "14:00"), createdAt: new Date(), rescheduleCount: 0, ...o };
  db.booking.push(b); return b;
}
async function request(date, time, { treatmentId = "t1", client = "c1" } = {}) {
  const r = await call("POST", "/api/bookings", { token: CLIENT(client), body: { treatmentId, requestedDate: date, requestedTime: time, notificationChannel: "email" } });
  assert.equal(r.status, 201, r.text);
  return db.booking.find((b) => b.id === r.json.id);
}

// ---------- the rules, in isolation ----------

test("duty hours: the whole appointment must fit inside the Central Time working hours, through daylight saving", () => {
  const h = A.CLINIC_HOURS;
  assert.deepEqual(Object.keys(h).sort(), ["fri", "thu", "tue", "wed"]);
  assert.deepEqual(h.tue, { start: "13:00", end: "19:00" });
  assert.deepEqual(h.fri, { start: "10:00", end: "18:00" });
  // A winter Tuesday (CST, UTC-6) and a summer Tuesday (CDT, UTC-5): the same wall-clock times decide, not the UTC time.
  for (const [date] of [["2026-12-08"], ["2027-07-13"]]) {
    assert.equal(new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", weekday: "short" }).format(at(date, "13:00")), "Tue");
    assert.equal(A.onDuty(h, at(date, "13:00"), 60), true, date + " opens at 13:00");
    assert.equal(A.onDuty(h, at(date, "12:59"), 30), false, date + " before opening");
    assert.equal(A.onDuty(h, at(date, "18:00"), 60), true, date + " ends exactly at closing");
    assert.equal(A.onDuty(h, at(date, "18:30"), 60), false, date + " runs past closing");
    assert.equal(A.onDuty(h, at(date, "13:00"), 361), false);
  }
  assert.equal(A.onDuty(h, at("2026-12-07", "14:00"), 60), false); // Monday
  assert.equal(A.onDuty(h, at("2026-12-12", "14:00"), 60), false); // Saturday
  assert.equal(A.onDuty(h, at("2026-12-11", "10:00"), 60), true);  // Friday opens at 10
  assert.equal(A.onDuty(h, at("2026-12-11", "17:30"), 60), false); // Friday closes at 18
  // 7 PM Central on a Tuesday in winter is 01:00 UTC on Wednesday: still judged as Tuesday 19:00 (closed).
  assert.equal(A.onDuty(h, at("2026-12-08", "19:00"), 30), false);
});

test("working hours validation and defaults", () => {
  assert.deepEqual(A.validateHours({ mon: { start: "09:00", end: "12:30" } }).hours, { mon: { start: "09:00", end: "12:30" } });
  assert.deepEqual(A.validateHours({}).hours, {});
  for (const bad of [null, [], "x", { xyz: { start: "09:00", end: "10:00" } }, { mon: { start: "9", end: "10:00" } }, { mon: { start: "10:00", end: "10:00" } }, { mon: { start: "11:00", end: "10:00" } }, { mon: { start: "09:00", end: "24:00" } }, { mon: null }]) {
    assert.ok(A.validateHours(bad).error, JSON.stringify(bad));
  }
  assert.equal(A.effectiveHours(null), A.CLINIC_HOURS);
  assert.equal(A.effectiveHours("not json"), A.CLINIC_HOURS);
  assert.deepEqual(A.effectiveHours('{"mon":{"start":"09:00","end":"10:00"}}'), { mon: { start: "09:00", end: "10:00" } });
  assert.deepEqual(A.effectiveHours("{}"), {});
});

test("overlap is start to start + duration; back-to-back is free", () => {
  const t = Date.UTC(2026, 11, 8, 20, 0);
  assert.equal(A.overlaps(t, 60, t + 30 * 60000, 60), true);
  assert.equal(A.overlaps(t, 60, t - 30 * 60000, 60), true);
  assert.equal(A.overlaps(t, 60, t, 15), true);
  assert.equal(A.overlaps(t, 60, t + 60 * 60000, 60), false);
  assert.equal(A.overlaps(t, 60, t - 60 * 60000, 60), false);
});

// ---------- through the booking request ----------

test("a request is assigned automatically to a linked, on-duty, free specialist, and stays PENDING", async () => {
  reset();
  const b = await request(nextDay("tue"), "14:00");
  assert.ok(["s1", "s2"].includes(b.specialistId));
  assert.equal(b.status, "PENDING"); // confirmation stays manual
  assert.ok(!db.emailLog.some((l) => l.type === "BOOKING_ASSIGNED_SPECIALIST")); // the specialist is told on confirmation, as before
  assert.ok(db.emailLog.some((l) => l.type === "NEW_REQUEST_STAFF")); // staff are still told about the request
  const r = await call("POST", "/api/bookings", { token: CLIENT(), body: { treatmentId: "t1", requestedDate: nextDay("wed"), requestedTime: "15:00", notificationChannel: "email" } });
  assert.deepEqual(Object.keys(r.json).sort(), ["id", "requestedDatetime", "status"]); // the client's response carries no referral code any more
});

test("only specialists linked to the treatment are candidates", async () => {
  reset();
  db.treatmentSpecialist.length = 0;
  db.treatmentSpecialist.push({ treatmentId: "t1", specialistId: "s3" });
  assert.equal((await request(nextDay("tue"), "14:00")).specialistId, "s3");
  const none = await request(nextDay("tue"), "14:00", { treatmentId: "t3" }); // linked to nobody
  assert.ok(!none.specialistId);
  assert.equal(none.status, "PENDING");
});

test("not on duty: days off, outside hours, or a treatment that would run past closing", async () => {
  reset();
  for (const [day, time] of [["mon", "14:00"], ["sat", "14:00"], ["sun", "14:00"], ["tue", "12:00"], ["tue", "19:00"], ["tue", "18:30"], ["fri", "09:00"], ["fri", "17:30"]]) {
    const b = await request(nextDay(day), time);
    assert.ok(!b.specialistId, `${day} ${time} should be unassigned`);
    assert.equal(b.status, "PENDING");
  }
  assert.ok((await request(nextDay("tue"), "18:00")).specialistId); // ends exactly at 19:00
  assert.ok((await request(nextDay("fri"), "10:00")).specialistId);
  assert.ok(!(await request(nextDay("tue"), "17:30", { treatmentId: "t2" })).specialistId); // 2 hours does not fit
  assert.ok((await request(nextDay("tue"), "16:00", { treatmentId: "t2" })).specialistId);
});

test("each specialist's own working hours decide, and clinic hours are the default", async () => {
  reset();
  const mon = nextDay("mon");
  assert.ok(!(await request(mon, "10:00")).specialistId); // nobody works Mondays by default
  db.specialist.find((s) => s.id === "s2").workingHours = JSON.stringify({ mon: { start: "09:00", end: "12:00" } });
  assert.equal((await request(mon, "10:00")).specialistId, "s2");
  assert.ok(!(await request(mon, "11:30")).specialistId); // would end at 12:30
  // s2 now only works Mondays; Tuesday goes to s1 (clinic hours)
  assert.equal((await request(nextDay("tue"), "14:00")).specialistId, "s1");
  db.specialist.find((s) => s.id === "s1").workingHours = "{}"; // no working days at all
  assert.ok(!(await request(nextDay("tue"), "14:00")).specialistId);
});

test("free: overlapping bookings block; declined and cancelled are ignored; back-to-back is fine", async () => {
  reset();
  const date = nextDay("tue");
  existing({ specialistId: "s1", requestedDatetime: at(date, "14:00") });                    // s1 busy 14:00-15:00
  assert.equal((await request(date, "14:30")).specialistId, "s2");
  existing({ specialistId: "s2", requestedDatetime: at(date, "14:00"), status: "PENDING" }); // a pending one blocks too
  assert.ok(!(await request(date, "14:30")).specialistId);                                   // both busy: nobody
  db.booking.forEach((b) => { if (b.id.startsWith("e")) { b.status = b.specialistId === "s1" ? "DECLINED" : "CANCELLED"; } });
  assert.ok((await request(date, "14:30")).specialistId);                                    // ignored once declined or cancelled
  const date2 = nextDay("wed");
  existing({ specialistId: "s1", requestedDatetime: at(date2, "14:00") });
  existing({ specialistId: "s2", requestedDatetime: at(date2, "16:00"), status: "COMPLETED" });
  assert.equal((await request(date2, "15:00")).specialistId, "s1");                         // s1 free from 15:00; s2 free until 16:00 too
});

test("a long existing treatment blocks by its own duration", async () => {
  reset();
  const date = nextDay("thu");
  existing({ specialistId: "s1", treatmentId: "t2", requestedDatetime: at(date, "13:00") }); // 13:00-15:00
  existing({ specialistId: "s2", treatmentId: "t2", requestedDatetime: at(date, "13:00") });
  assert.ok(!(await request(date, "14:30")).specialistId);
  assert.ok((await request(date, "15:00")).specialistId);
});

test("several free: prefer someone other than who did this client's previous procedure of this treatment", async () => {
  reset();
  const date = nextDay("tue");
  const past = (specialistId, days, over = {}) => existing({ memberId: "c1", specialistId, requestedDatetime: new Date(Date.now() - days * DAY), status: "COMPLETED", ...over });
  past("s1", 30);
  assert.equal((await request(date, "14:00")).specialistId, "s2"); // last time was s1
  db.booking.length = 0;
  past("s2", 30);
  assert.equal((await request(date, "14:00")).specialistId, "s1"); // last time was s2
  db.booking.length = 0;
  past("s1", 90); past("s2", 10);                                   // the MOST RECENT one counts
  assert.equal((await request(date, "14:00")).specialistId, "s1");
  db.booking.length = 0;
  past("s1", 30); existing({ memberId: "c2", specialistId: "s2", status: "COMPLETED", requestedDatetime: new Date(Date.now() - DAY) });
  assert.equal((await request(date, "14:00")).specialistId, "s2"); // another client's history is irrelevant
  db.booking.length = 0;
  past("s1", 30, { treatmentId: "t2" });                            // a different treatment is irrelevant
  const b = await request(date, "14:00");
  assert.equal(b.specialistId, "s1");                               // tie, equal load, lowest id
  db.booking.length = 0;
  past("s1", 30, { status: "DECLINED" });                           // only confirmed or completed history counts
  assert.equal((await request(date, "14:00")).specialistId, "s1");
  db.booking.length = 0;
  past("s1", 30, { status: "CONFIRMED" });
  assert.equal((await request(date, "14:00")).specialistId, "s2"); // confirmed counts
});

test("an upcoming booking never counts as the previous procedure; only earlier ones do", async () => {
  const date = nextDay("tue");
  const later = () => at(nextDay("tue", 10), "14:00"); // a later Tuesday: always after the requested one

  // Only an upcoming CONFIRMED booking with s1: there is no previous procedure, so it is a plain tie (lowest id, s1).
  reset();
  existing({ memberId: "c1", specialistId: "s1", status: "CONFIRMED", requestedDatetime: later() });
  assert.equal((await request(date, "14:00")).specialistId, "s1");

  // An earlier COMPLETED booking with s1 is the previous procedure: s2 is picked, upcoming s1 or not.
  reset();
  existing({ memberId: "c1", specialistId: "s1", status: "CONFIRMED", requestedDatetime: later() });
  existing({ memberId: "c1", specialistId: "s1", status: "COMPLETED", requestedDatetime: new Date(Date.now() - 20 * DAY) });
  assert.equal((await request(date, "14:00")).specialistId, "s2");

  // The previous one is the most recent EARLIER booking (s2, 5 days ago), not the older s1 and not the upcoming s1.
  reset();
  existing({ memberId: "c1", specialistId: "s1", status: "COMPLETED", requestedDatetime: new Date(Date.now() - 20 * DAY) });
  existing({ memberId: "c1", specialistId: "s2", status: "COMPLETED", requestedDatetime: new Date(Date.now() - 5 * DAY) });
  existing({ memberId: "c1", specialistId: "s1", status: "CONFIRMED", requestedDatetime: later() });
  assert.equal((await request(date, "14:00")).specialistId, "s1");

  // An upcoming booking with s2 that is the newest of all must not push the choice towards s1 either.
  reset();
  existing({ memberId: "c1", specialistId: "s1", status: "COMPLETED", requestedDatetime: new Date(Date.now() - 20 * DAY) });
  existing({ memberId: "c1", specialistId: "s2", status: "CONFIRMED", requestedDatetime: later() });
  assert.equal((await request(date, "14:00")).specialistId, "s2"); // previous = s1 (earlier), so s2
});

test("the previous specialist is still used when they are the only one free", async () => {
  reset();
  const date = nextDay("tue");
  existing({ memberId: "c1", specialistId: "s1", status: "COMPLETED", requestedDatetime: new Date(Date.now() - 30 * DAY) });
  existing({ memberId: "c2", specialistId: "s2", requestedDatetime: at(date, "14:00") }); // s2 busy then
  assert.equal((await request(date, "14:00")).specialistId, "s1");
});

test("still tied: fewer bookings that day, then lowest id", async () => {
  reset();
  const date = nextDay("tue");
  existing({ specialistId: "s1", requestedDatetime: at(date, "13:00") });
  existing({ specialistId: "s1", requestedDatetime: at(date, "16:00") });
  existing({ specialistId: "s2", requestedDatetime: at(date, "17:00") });
  assert.equal((await request(date, "14:30")).specialistId, "s2"); // s1 has 2 that day, s2 has 1
  reset();
  existing({ specialistId: "s2", requestedDatetime: at(date, "13:00") });
  existing({ specialistId: "s2", requestedDatetime: at(date, "16:00"), status: "CANCELLED" }); // does not count
  existing({ specialistId: "s2", requestedDatetime: at(nextDay("wed"), "16:00") });             // another day does not count
  existing({ specialistId: "s1", requestedDatetime: at(date, "17:00") });
  assert.equal((await request(date, "14:30")).specialistId, "s1"); // 1 each: lowest id
  reset();
  assert.equal((await request(date, "14:30")).specialistId, "s1"); // nothing at all: lowest id
});

test("nobody free or on duty: unassigned, PENDING, flagged 'No specialist available' in the Booking Queue; staff assign by hand", async () => {
  reset();
  const none = await request(nextDay("sun"), "14:00");
  const ok = await request(nextDay("tue"), "14:00");
  assert.ok(!none.specialistId && none.status === "PENDING");
  const queue = await call("GET", "/api/bookings/pending", { token: STAFF() });
  assert.equal(queue.json.find((b) => b.id === none.id).noSpecialistAvailable, true);
  assert.equal(queue.json.find((b) => b.id === ok.id).noSpecialistAvailable, false);
  assert.equal((await call("GET", "/api/bookings/pending", { token: CLIENT() })).status, 403);
  // manual assignment still works (even to a specialist who is off duty), and clears the flag
  assert.equal((await call("PATCH", `/api/bookings/${none.id}/assign`, { token: STAFF(), body: { specialistId: "s3" } })).status, 200);
  assert.equal(db.booking.find((b) => b.id === none.id).specialistId, "s3");
  assert.equal((await call("GET", "/api/bookings/pending", { token: SUPER() })).json.find((b) => b.id === none.id).noSpecialistAvailable, false);
  // and an automatic choice can be changed by hand
  const autoPick = ok.specialistId;
  const other = autoPick === "s1" ? "s2" : "s1";
  assert.equal((await call("PATCH", `/api/bookings/${ok.id}/assign`, { token: SUPER(), body: { specialistId: other } })).status, 200);
  assert.equal(db.booking.find((b) => b.id === ok.id).specialistId, other);
  // confirmation stays manual
  assert.equal(db.booking.find((b) => b.id === none.id).status, "PENDING");
  assert.equal((await call("PATCH", `/api/bookings/${none.id}/confirm`, { token: STAFF(), body: { paymentOption: "PAY_LATER" } })).status, 200);
  assert.equal(db.booking.find((b) => b.id === none.id).status, "CONFIRMED");
});

test("if automatic assignment fails, the booking is still saved, unassigned", async () => {
  reset();
  const orig = fake.specialist.findMany;
  const err = console.error; console.error = () => {};
  fake.specialist.findMany = async () => { throw new Error("db hiccup"); };
  try {
    const b = await request(nextDay("tue"), "14:00");
    assert.ok(!b.specialistId); assert.equal(b.status, "PENDING");
  } finally { fake.specialist.findMany = orig; console.error = err; }
});

// ---------- working hours setting ----------

test("working hours: Super Admin only, validated, shown on the admin list, never on the public list", async () => {
  reset();
  const body = { hours: { tue: { start: "10:00", end: "14:00" } } };
  assert.equal((await call("PUT", "/api/specialists/s1/working-hours", { body })).status, 401);
  assert.equal((await call("PUT", "/api/specialists/s1/working-hours", { token: STAFF(), body })).status, 403);
  assert.equal((await call("PUT", "/api/specialists/s1/working-hours", { token: tok("u", "SPECIALIST"), body })).status, 403);
  assert.equal((await call("PUT", "/api/specialists/nope/working-hours", { token: SUPER(), body })).status, 404);
  for (const bad of [{ hours: { tue: { start: "14:00", end: "10:00" } } }, { hours: { xyz: { start: "10:00", end: "14:00" } } }, { hours: [] }, {}]) {
    assert.equal((await call("PUT", "/api/specialists/s1/working-hours", { token: SUPER(), body: bad })).status, 400);
  }
  assert.equal(db.specialist.find((s) => s.id === "s1").workingHours, null);
  const ok = await call("PUT", "/api/specialists/s1/working-hours", { token: SUPER(), body });
  assert.equal(ok.status, 200); assert.equal(ok.json.usesClinicHours, false);
  const admin = await call("GET", "/api/specialists/admin/all", { token: SUPER() });
  assert.deepEqual(admin.json.find((s) => s.id === "s1").workingHours, { tue: { start: "10:00", end: "14:00" } });
  assert.equal(admin.json.find((s) => s.id === "s1").usesClinicHours, false);
  assert.deepEqual(admin.json.find((s) => s.id === "s2").workingHours, A.CLINIC_HOURS); // the default shown as the hours in use
  assert.equal(admin.json.find((s) => s.id === "s2").usesClinicHours, true);
  const pub = await call("GET", "/api/specialists");
  assert.ok(!pub.text.includes("workingHours") && !pub.text.includes("10:00") && !pub.text.includes("@example.test"));
  assert.ok(!(await call("GET", "/api/specialists/s1")).text.includes("workingHours"));
  // the new hours take effect immediately, and null goes back to clinic hours
  assert.equal((await request(nextDay("tue"), "11:00")).specialistId, "s1");
  const reset1 = await call("PUT", "/api/specialists/s1/working-hours", { token: SUPER(), body: { hours: null } });
  assert.equal(reset1.json.usesClinicHours, true);
  assert.equal(db.specialist.find((s) => s.id === "s1").workingHours, null);
});
