// Welcome and "request received" emails. Routes run for real on a local port; prisma is an in-memory fake;
// fetch (Brevo) is mocked, so no real mail is ever sent.
const test = require("node:test");
const assert = require("node:assert/strict");

process.env.JWT_SECRET = "test-secret";
process.env.JWT_EXPIRES_IN = "1h";
process.env.SITE_URL = "https://site.example.test";
delete process.env.MAIL_TEST_RECIPIENT;

const { emptyDb, install } = require("./helpers/fakePrisma");
const db = emptyDb();
install(db);

const express = require("express");
require("express-async-errors");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const { welcomeEmail, requestReceivedEmail } = require("../src/lib/emailTemplates");

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/api/account", require("../src/routes/account"));
app.use("/api/bookings", require("../src/routes/bookings"));
app.use("/api/email-logs", require("../src/routes/emailLogs"));
app.use((err, req, res, next) => { res.status(500).json({ error: "Internal server error" }); });

let base, server;
test.before(async () => { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => server.close());

const realFetch = global.fetch;
const sent = [];
let failBrevo = false;
async function call(method, path, { token, body } = {}) {
  const res = await realFetch(base + path, {
    method, headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: "Bearer " + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch (e) {}
  return { status: res.status, json, text };
}
global.fetch = async (url, opts) => {
  if (String(url).startsWith(base)) return realFetch(url, opts);
  if (failBrevo) throw new Error("boom");
  sent.push(JSON.parse(opts.body));
  return { ok: true, json: async () => ({ messageId: "m1" }) };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function settle() { for (let i = 0; i < 40 && !db.emailLog.length; i++) await sleep(25); await sleep(80); }
const tok = (sub, role) => jwt.sign({ sub, role }, process.env.JWT_SECRET, { expiresIn: "1h" });

function reset(enabled = "true") {
  for (const k of Object.keys(db)) db[k].length = 0;
  sent.length = 0; failBrevo = false;
  process.env.EMAIL_ENABLED = enabled; process.env.BREVO_API_KEY = "k"; process.env.MAIL_FROM_EMAIL = "from@example.test";
  db.member.push({ id: "c1", firstName: "Amina", lastName: "Otieno", email: "amina@example.test", mobile: "555-0101", passwordHash: "H", loyaltyPoints: 0 });
  db.treatment.push({ id: "t1", name: "Hydrafacial", durationValue: 60, durationUnit: "MINUTES", costUsd: 120 });
  db.adminUser.push({ id: "a1", name: "Admin", email: "admin@example.test", role: "SUPER_ADMIN", passwordHash: "x" });
}
const PAYLOAD = { firstName: "Cy", lastName: "Mwangi", email: "cy@example.test", mobile: "555-0103", password: "longenough1", dob: "1992-02-02", gender: "F", nationality: "KE", physicalAddress: "x", emergencyContactName: "a", emergencyContactRelationship: "b", emergencyContactPhone: "c", agreedToTerms: true };
const dateFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" });
const futureDate = () => dateFmt.format(new Date(Date.now() + 7 * 86400e3));
const bookingBody = (extra = {}) => ({ treatmentId: "t1", requestedDate: futureDate(), requestedTime: "15:00", notificationChannel: "email", ...extra });
const RECEIVED = "We've received your request";

test("registering sends a WELCOME email to the new client only, with a book button and the clinic block, and logs it", async () => {
  reset();
  const r = await call("POST", "/api/account/register", { body: PAYLOAD });
  assert.equal(r.status, 201);
  await settle();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].to.map((t) => t.email), ["cy@example.test"]);
  assert.equal(sent[0].subject, "Welcome to AuraMed");
  assert.match(sent[0].htmlContent, /href="https:\/\/site\.example\.test\/appointment\.html"/);
  assert.match(sent[0].htmlContent, /9561 W\. 87th St/);
  assert.match(sent[0].htmlContent, /Hello Cy,/);
  assert.ok(!sent[0].htmlContent.includes("longenough1"));
  assert.equal(db.emailLog.length, 1);
  assert.equal(db.emailLog[0].type, "WELCOME");
  assert.equal(db.emailLog[0].status, "SENT");
  assert.equal(db.emailLog[0].toEmail, "cy@example.test");
});

test("a failed registration (duplicate, bad input) sends no welcome email", async () => {
  reset();
  await call("POST", "/api/account/register", { body: PAYLOAD });
  await settle(); sent.length = 0; db.emailLog.length = 0;
  assert.equal((await call("POST", "/api/account/register", { body: PAYLOAD })).status, 409);
  assert.equal((await call("POST", "/api/account/register", { body: { ...PAYLOAD, email: "z@example.test", password: "short" } })).status, 400);
  await sleep(150);
  assert.equal(sent.length, 0);
  assert.equal(db.emailLog.length, 0);
});

test("registration still succeeds when the mail provider fails or email is switched off", async () => {
  reset(); failBrevo = true;
  assert.equal((await call("POST", "/api/account/register", { body: PAYLOAD })).status, 201);
  await settle();
  assert.equal(db.emailLog[0].status, "FAILED");
  assert.equal(db.member.some((m) => m.email === "cy@example.test"), true);

  reset("false");
  const r = await call("POST", "/api/account/register", { body: PAYLOAD });
  assert.equal(r.status, 201);
  await settle();
  assert.equal(sent.length, 0);
  assert.equal(db.emailLog[0].type, "WELCOME");
  assert.equal(db.emailLog[0].status, "SKIPPED");
});

test("a booking request sends REQUEST_RECEIVED to the client with the treatment and Central time, and no health information", async () => {
  reset();
  const body = bookingBody({ notes: "I have a latex allergy and take medication" });
  const r = await call("POST", "/api/bookings", { token: tok("c1", "CLIENT"), body });
  assert.equal(r.status, 201);
  await settle();
  const mail = sent.filter((m) => m.subject === RECEIVED);
  assert.equal(mail.length, 1);
  assert.deepEqual(mail[0].to.map((t) => t.email), ["amina@example.test"]);
  const [y, m, d] = body.requestedDate.split("-");
  assert.match(mail[0].htmlContent, /Hydrafacial/);
  assert.ok(mail[0].htmlContent.includes(`${d}/${m}/${y}, 3:00 PM CT`));
  assert.match(mail[0].htmlContent, /We will confirm your appointment shortly/);
  assert.match(mail[0].htmlContent, /another email from us once it is confirmed/);
  assert.ok(!/latex|medication|allerg/i.test(mail[0].htmlContent));
  const log = db.emailLog.find((l) => l.type === "REQUEST_RECEIVED");
  assert.ok(log); assert.equal(log.status, "SENT"); assert.equal(log.toEmail, "amina@example.test"); assert.equal(log.bookingId, r.json.id);
});

test("the booking succeeds when the received email fails or email is off, and a rejected request sends nothing", async () => {
  reset(); failBrevo = true;
  assert.equal((await call("POST", "/api/bookings", { token: tok("c1", "CLIENT"), body: bookingBody() })).status, 201);
  await settle(); await sleep(100);
  assert.equal(db.booking.length, 1);
  assert.ok(db.emailLog.some((l) => l.type === "REQUEST_RECEIVED" && l.status === "FAILED"));

  reset("false");
  assert.equal((await call("POST", "/api/bookings", { token: tok("c1", "CLIENT"), body: bookingBody() })).status, 201);
  await settle(); await sleep(100);
  assert.equal(sent.length, 0);
  assert.ok(db.emailLog.some((l) => l.type === "REQUEST_RECEIVED" && l.status === "SKIPPED"));

  reset();
  assert.equal((await call("POST", "/api/bookings", { token: tok("c1", "CLIENT"), body: bookingBody({ treatmentId: "nope" }) })).status, 400);
  await sleep(150);
  assert.equal(db.emailLog.filter((l) => l.type === "REQUEST_RECEIVED").length, 0);
});

test("templates keep the house voice, and the Email Log filter accepts both types", async () => {
  const w = welcomeEmail({ name: "Cy Mwangi" });
  const q = requestReceivedEmail({ name: "Cy Mwangi", treatmentName: "Hydrafacial", requestedDatetime: new Date("2026-12-03T21:00:00Z") });
  for (const m of [w, q]) {
    const text = (m.subject + m.html.replace(/<[^>]*>/g, " ")).replace(/<!DOCTYPE/i, "");
    assert.ok(!/—|–/.test(text), "no dashes");
    assert.ok(!text.includes("!"), "no exclamation marks");
  }
  assert.ok(q.html.includes("03/12/2026, 3:00 PM CT"));
  reset();
  for (const type of ["WELCOME", "REQUEST_RECEIVED"]) assert.equal((await call("GET", `/api/email-logs?type=${type}`, { token: tok("a1", "SUPER_ADMIN") })).status, 200);
  assert.equal((await call("GET", "/api/email-logs?type=NOPE", { token: tok("a1", "SUPER_ADMIN") })).status, 400);
});
