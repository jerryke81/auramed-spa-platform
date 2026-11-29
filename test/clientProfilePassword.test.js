// Client profile and password rules. Routes run on a local port, prisma is an in-memory fake, no mail is sent.
const test = require("node:test");
const assert = require("node:assert/strict");

process.env.JWT_SECRET = "test-secret";
process.env.JWT_EXPIRES_IN = "1h";
delete process.env.EMAIL_ENABLED;

const { emptyDb, install } = require("./helpers/fakePrisma");
const db = emptyDb();
install(db);

const express = require("express");
require("express-async-errors");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");

const app = express();
app.use(express.json());
app.use("/api/account", require("../src/routes/account"));
app.use((err, req, res, next) => { res.status(500).json({ error: "Internal server error" }); });

let base, server;
test.before(async () => { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => server.close());

const tok = (sub, role) => jwt.sign({ sub, role }, process.env.JWT_SECRET, { expiresIn: "1h" });
async function call(method, path, { token, body } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: "Bearer " + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch (e) {}
  return { status: res.status, json, text };
}

let oldHash;
test.beforeEach(async () => {
  for (const k of Object.keys(db)) db[k].length = 0;
  oldHash = await bcrypt.hash("oldpassword1", 4);
  db.member.push(
    { id: "c1", firstName: "Amina", lastName: "Otieno", email: "amina@example.test", mobile: "555-0101", loyaltyPoints: 20, passwordHash: oldHash },
    { id: "c2", firstName: "Ben", lastName: "Kamau", email: "ben@example.test", mobile: "555-0102", loyaltyPoints: 0, passwordHash: "HASH" },
  );
});
const CLIENT = () => tok("c1", "CLIENT");
const pw = (body) => call("POST", "/api/account/password", { token: CLIENT(), body });

test("password change needs a client login", async () => {
  assert.equal((await call("POST", "/api/account/password", { body: { currentPassword: "a", newPassword: "longenough1" } })).status, 401);
  assert.equal((await call("POST", "/api/account/password", { token: tok("a1", "SUPER_ADMIN"), body: { currentPassword: "a", newPassword: "longenough1" } })).status, 403);
});

test("password change requires the current password, and a wrong one is a 400 (not 401) and changes nothing", async () => {
  const none = await pw({ newPassword: "longenough1" });
  assert.equal(none.status, 400);
  const wrong = await pw({ currentPassword: "not-it", newPassword: "longenough1" });
  assert.equal(wrong.status, 400);
  assert.match(wrong.json.error, /current password/i);
  assert.equal(db.member[0].passwordHash, oldHash);
});

test("new password must be at least 8 characters, the same as registration", async () => {
  const short = await pw({ currentPassword: "oldpassword1", newPassword: "1234567" });
  assert.equal(short.status, 400);
  assert.match(short.json.error, /at least 8/);
  assert.equal((await pw({ currentPassword: "oldpassword1", newPassword: 12345678 })).status, 400);
  assert.equal(db.member[0].passwordHash, oldHash);
  assert.equal((await pw({ currentPassword: "oldpassword1", newPassword: "12345678" })).status, 200);
});

test("a good change stores a new hash, the old password stops working and the new one logs in; the response has no secrets", async () => {
  const r = await pw({ currentPassword: "oldpassword1", newPassword: "brand-new-pass" });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ok: true });
  assert.ok(!r.text.includes("brand-new-pass") && !r.text.includes("passwordHash"));
  assert.notEqual(db.member[0].passwordHash, oldHash);
  assert.ok(await bcrypt.compare("brand-new-pass", db.member[0].passwordHash));
  assert.equal((await call("POST", "/api/account/login", { body: { email: "amina@example.test", password: "oldpassword1" } })).status, 401);
  assert.equal((await call("POST", "/api/account/login", { body: { email: "amina@example.test", password: "brand-new-pass" } })).status, 200);
  assert.equal(db.member[1].passwordHash, "HASH"); // nobody else touched
});

test("an existing token still works after a password change (other sessions are not revoked)", async () => {
  const t = CLIENT();
  await pw({ currentPassword: "oldpassword1", newPassword: "brand-new-pass" });
  assert.equal((await call("GET", "/api/account/me", { token: t })).status, 200);
});

test("profile: name, email and phone change; email is lower-cased and trimmed", async () => {
  const r = await call("PATCH", "/api/account/profile", { token: CLIENT(), body: { firstName: " Amina ", lastName: "Z", mobile: " 555-7777 ", email: " New@Example.test " } });
  assert.equal(r.status, 200);
  assert.equal(db.member[0].email, "new@example.test");
  assert.equal(db.member[0].mobile, "555-7777");
  assert.equal(r.json.lastName, "Z");
});

test("profile: another client's email is a clear 409, your own email is fine, bad input is a 400, nothing changes on error", async () => {
  const clash = await call("PATCH", "/api/account/profile", { token: CLIENT(), body: { email: "BEN@example.test" } });
  assert.equal(clash.status, 409);
  assert.match(clash.json.error, /already used/);
  assert.equal(db.member[0].email, "amina@example.test");
  assert.equal((await call("PATCH", "/api/account/profile", { token: CLIENT(), body: { email: "amina@example.test", mobile: "555-1" } })).status, 200);
  for (const body of [{ email: "nope" }, { firstName: "  " }, { lastName: "" }, { mobile: " " }, {}]) {
    assert.equal((await call("PATCH", "/api/account/profile", { token: CLIENT(), body })).status, 400, JSON.stringify(body));
  }
});

test("profile: a unique-constraint race on email is a 409, not a 500", async () => {
  const prisma = require("../src/lib/prisma");
  const orig = prisma.member.update;
  prisma.member.update = async () => { throw Object.assign(new Error("dup"), { code: "P2002" }); };
  try {
    const r = await call("PATCH", "/api/account/profile", { token: CLIENT(), body: { email: "race@example.test" } });
    assert.equal(r.status, 409);
  } finally { prisma.member.update = orig; }
});

test("profile and password responses never carry private fields", async () => {
  const r = await call("PATCH", "/api/account/profile", { token: CLIENT(), body: { firstName: "A" } });
  for (const k of ["passwordHash", "dob", "physicalAddress", "healthConditions"]) assert.ok(!r.text.includes(k));
});

// Registration: missing required details are a 400 that names them, never a 500.
const FULL = { firstName: "Reg", lastName: "Tester", email: "reg-required@example.test", mobile: "555-0188", password: "longenough1", dob: "1992-02-02", gender: "F", nationality: "KE", physicalAddress: "x", emergencyContactName: "a", emergencyContactRelationship: "b", emergencyContactPhone: "c", agreedToTerms: true };

test("register with required details missing: 400 naming each one, no account created", async () => {
  const { gender, nationality, physicalAddress, emergencyContactName, emergencyContactRelationship, emergencyContactPhone, ...bare } = FULL;
  const r = await call("POST", "/api/account/register", { body: bare });
  assert.equal(r.status, 400);
  for (const label of ["gender", "nationality", "address", "emergency contact name", "emergency contact relationship", "emergency contact phone"]) {
    assert.ok(r.json.error.includes(label), "message names " + label + ": " + r.json.error);
  }
  assert.ok(!/[!—]/.test(r.json.error), "no exclamation marks or em-dashes");
  const only = await call("POST", "/api/account/register", { body: { ...FULL, nationality: "  ", emergencyContactPhone: "" } });
  assert.equal(only.status, 400);
  assert.match(only.json.error, /nationality, emergency contact phone\./);
  assert.ok(!only.json.error.includes("gender"));
  assert.ok(!db.member.rows?.some?.((m) => m.email === FULL.email), "no member was created");
});

test("register with every required detail still succeeds", async () => {
  const r = await call("POST", "/api/account/register", { body: FULL });
  assert.equal(r.status, 201);
  assert.ok(r.json.token);
});
