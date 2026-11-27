// Staff notification emails, with prisma and the Brevo fetch both mocked.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const logs = [];
const state = { admins: [], booking: null, treatment: { name: "Hydrafacial" } };
const fakePrisma = {
  emailLog: { create: async ({ data }) => { logs.push(data); return data; } },
  adminUser: { findMany: async () => state.admins },
  treatment: { findUnique: async () => state.treatment },
  member: { findUnique: async () => null },
  booking: { findUnique: async () => state.booking },
};
const prismaPath = require.resolve(path.join("..", "src", "lib", "prisma.js"));
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: fakePrisma };

const { notifyNewRequest, notifySpecialistAssigned, nameWithInitial, dedupeRecipients } = require("../src/lib/staffNotify");
const { centralStamp, newRequestStaffEmail, bookingAssignedSpecialistEmail } = require("../src/lib/emailTemplates");

const sent = [];
let failFetch = false;
global.fetch = async (url, opts) => {
  if (failFetch) throw new Error("boom");
  sent.push(JSON.parse(opts.body));
  return { ok: true, json: async () => ({ messageId: "m1" }) };
};

function reset(enabled = "true") {
  logs.length = 0; sent.length = 0; failFetch = false;
  process.env.EMAIL_ENABLED = enabled;
  process.env.BREVO_API_KEY = "k";
  process.env.MAIL_FROM_EMAIL = "from@example.com";
}

const WHEN = new Date("2026-12-03T21:00:00Z"); // 3:00 PM CST
const SECRET_BOOKING = {
  id: "b1", treatmentId: "t1", requestedDatetime: WHEN, memberId: null,
  guestName: "Jane Doe", guestEmail: "jane@secret.test", guestPhone: "555-0199", notes: "allergic to latex",
};

test("centralStamp uses dd/mm/yyyy, h:mm AM/PM CT", () => {
  assert.equal(centralStamp(WHEN), "03/12/2026, 3:00 PM CT");
  assert.equal(centralStamp(new Date("2026-07-04T15:05:00Z")), "04/07/2026, 10:05 AM CT"); // CDT
});

test("nameWithInitial and dedupeRecipients", () => {
  assert.equal(nameWithInitial("Jane Marie Doe"), "Jane D.");
  assert.equal(nameWithInitial("Jane"), "Jane");
  assert.equal(nameWithInitial(""), "A customer");
  const d = dedupeRecipients([
    { id: 1, name: "A", email: "x@y.com" }, { id: 2, name: "B", email: " X@Y.com " },
    { id: 3, name: "C", email: "" }, { id: 3, name: "C", email: null },
  ]);
  assert.equal(d.length, 2);
});

test("new request email goes to each admin individually, deduped, skips missing email", async () => {
  reset();
  state.admins = [
    { id: "1", name: "Boss", email: "boss@example.com" },
    { id: "2", name: "Boss again", email: "BOSS@example.com" },
    { id: "3", name: "Staffer", email: "staff@example.com" },
    { id: "4", name: "No Mail", email: "" },
  ];
  await notifyNewRequest(SECRET_BOOKING);
  assert.equal(sent.length, 2);
  for (const m of sent) assert.equal(m.to.length, 1); // never a shared list
  assert.deepEqual(sent.map((m) => m.to[0].email), ["boss@example.com", "staff@example.com"]);
  assert.equal(logs.filter((l) => l.type === "NEW_REQUEST_STAFF" && l.status === "SENT").length, 2);
  const skipped = logs.filter((l) => l.status === "SKIPPED");
  assert.equal(skipped.length, 1);
  assert.match(skipped[0].error, /No Mail has no email address/);
  const html = sent[0].htmlContent;
  assert.match(html, /Hydrafacial/);
  assert.match(html, /03\/12\/2026, 3:00 PM CT/);
  assert.match(html, /Jane Doe/);
  assert.match(html, /https:\/\/auramedspaandwellness\.com\/admin\/bookings\.html/);
  for (const secret of ["555-0199", "jane@secret.test", "latex"]) assert.ok(!html.includes(secret), secret);
});

test("new request: EMAIL_ENABLED off logs SKIPPED and sends nothing", async () => {
  reset("false");
  state.admins = [{ id: "1", name: "Boss", email: "boss@example.com" }];
  await notifyNewRequest(SECRET_BOOKING);
  assert.equal(sent.length, 0);
  assert.equal(logs[0].status, "SKIPPED");
});

test("new request: a failing send never throws and is logged FAILED", async () => {
  reset();
  failFetch = true;
  state.admins = [{ id: "1", name: "Boss", email: "boss@example.com" }];
  await assert.doesNotReject(notifyNewRequest(SECRET_BOOKING));
  assert.equal(logs[0].status, "FAILED");
});

test("new request: a database error while preparing never throws", async () => {
  reset();
  const orig = fakePrisma.adminUser.findMany;
  fakePrisma.adminUser.findMany = async () => { throw new Error("db down"); };
  await assert.doesNotReject(notifyNewRequest(SECRET_BOOKING));
  fakePrisma.adminUser.findMany = orig;
});

function confirmed(specialist) {
  return { ...SECRET_BOOKING, treatment: { name: "Hydrafacial" }, specialist, member: null };
}

test("specialist email: first name + last initial, time, schedule link, no phone/notes", async () => {
  reset();
  state.booking = confirmed({ name: "Maci Chambers", email: "maci@example.com" });
  await notifySpecialistAssigned("b1", "admin1");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to[0].email, "maci@example.com");
  const html = sent[0].htmlContent;
  assert.match(html, /Jane D\./);
  assert.ok(!html.includes("Doe"));
  assert.match(html, /03\/12\/2026, 3:00 PM CT/);
  assert.match(html, /admin\/schedule\.html/);
  for (const secret of ["555-0199", "jane@secret.test", "latex"]) assert.ok(!html.includes(secret), secret);
  assert.equal(logs[0].type, "BOOKING_ASSIGNED_SPECIALIST");
  assert.equal(logs[0].status, "SENT");
  assert.equal(logs[0].sentById, "admin1");
});

test("specialist email: no address or no specialist is SKIPPED with a reason", async () => {
  reset();
  state.booking = confirmed({ name: "Maci Chambers", email: null });
  await notifySpecialistAssigned("b1");
  state.booking = confirmed(null);
  await notifySpecialistAssigned("b1");
  assert.equal(sent.length, 0);
  assert.deepEqual(logs.map((l) => l.status), ["SKIPPED", "SKIPPED"]);
  assert.match(logs[0].error, /Maci Chambers has no email/);
  assert.match(logs[1].error, /No specialist is assigned/);
});

test("templates contain no em-dashes or exclamation marks", () => {
  const a = newRequestStaffEmail({ name: "J", treatmentName: "T", requestedDatetime: WHEN, adminUrl: "https://x.test" }).html;
  const b = bookingAssignedSpecialistEmail({ specialistName: "S", customerLabel: "J D.", treatmentName: "T", requestedDatetime: WHEN, scheduleUrl: "https://x.test" }).html;
  for (const h of [a, b]) { assert.ok(!h.includes("—")); assert.ok(!/!(?!DOCTYPE)/.test(h)); }
});
