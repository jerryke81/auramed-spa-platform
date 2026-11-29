// Enquiries: threads by email address, Respond (saved + emailed, outcome shown to staff), Discard (Super Admin only).
// Routes run for real on a local port; prisma is an in-memory fake; fetch (Brevo) is mocked, so no real mail is sent.
const test = require("node:test");
const assert = require("node:assert/strict");

process.env.JWT_SECRET = "test-secret";
process.env.JWT_EXPIRES_IN = "1h";
delete process.env.MAIL_TEST_RECIPIENT;
process.env.MAIL_REPLY_TO = "info@clinic.example.test";

const { emptyDb, install } = require("./helpers/fakePrisma");
const db = emptyDb();
install(db);

const express = require("express");
require("express-async-errors");
const jwt = require("jsonwebtoken");
const { buildThreads } = require("../src/lib/enquiryThreads");
const { enquiryReplyEmail } = require("../src/lib/emailTemplates");

const app = express();
app.use(express.json());
app.use("/api/enquiries", require("../src/routes/enquiries"));
app.use((err, req, res, next) => { res.status(500).json({ error: "Internal server error" }); });

let base, server;
test.before(async () => { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => server.close());

const realFetch = global.fetch;
const sent = [];
let brevo = "ok"; // ok | http500 | down
global.fetch = async (url, opts) => {
  if (String(url).startsWith(base)) return realFetch(url, opts);
  if (brevo === "down") throw new Error("network down");
  sent.push(JSON.parse(opts.body));
  if (brevo === "http500") return { ok: false, status: 500, statusText: "Server Error", json: async () => ({ message: "provider is unhappy" }) };
  return { ok: true, json: async () => ({ messageId: "m1" }) };
};

const tok = (sub, role) => jwt.sign({ sub, role }, process.env.JWT_SECRET, { expiresIn: "1h" });
const SUPER = tok("a1", "SUPER_ADMIN"), STAFF = tok("s1", "STAFF");
async function call(method, path, { token, body } = {}) {
  const res = await realFetch(base + path, {
    method, headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: "Bearer " + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch (e) {}
  return { status: res.status, json, text };
}
const submit = (over = {}) => call("POST", "/api/enquiries", { body: { name: "Wanjiru Kamau", email: "wanjiru@example.test", phone: "555-0110", message: "Do you offer hydrafacials?", ...over } });

function reset(enabled = "true") {
  for (const k of Object.keys(db)) db[k].length = 0;
  sent.length = 0; brevo = "ok";
  process.env.EMAIL_ENABLED = enabled; process.env.BREVO_API_KEY = "k"; process.env.MAIL_FROM_EMAIL = "from@example.test";
  db.adminUser.push({ id: "a1", name: "Grace Admin", email: "admin@example.test", role: "SUPER_ADMIN", passwordHash: "x" });
  db.adminUser.push({ id: "s1", name: "Sam Staff", email: "staff@example.test", role: "STAFF", passwordHash: "x" });
}
const at = (iso) => new Date(iso);

// ---------- threads ----------

test("messages from the same email address (any case, stray spaces) form one thread in time order; other addresses stay separate", async () => {
  reset();
  db.enquiry.push(
    { id: "e1", name: "Wanjiru Kamau", email: "wanjiru@example.test", phone: null, message: "First question", status: "RESPONDED", createdAt: at("2026-11-01T10:00:00Z") },
    { id: "e2", name: "Someone Else", email: "other@example.test", phone: null, message: "Unrelated", status: "RESPONDED", createdAt: at("2026-11-02T10:00:00Z") },
    { id: "e3", name: "W Kamau", email: " Wanjiru@Example.TEST ", phone: "555-0110", message: "Follow-up question", status: "NEW", createdAt: at("2026-11-05T10:00:00Z") },
  );
  db.enquiryReply.push({ id: "r1", enquiryId: "e1", body: "Yes we do.", sentById: "a1", sentByName: "Grace Admin", emailStatus: "SENT", emailError: null, createdAt: at("2026-11-01T12:00:00Z") });

  const r = await call("GET", "/api/enquiries/threads", { token: STAFF });
  assert.equal(r.status, 200);
  assert.equal(r.json.threads.length, 2);
  const t = r.json.threads.find((x) => x.key === "wanjiru@example.test");
  assert.deepEqual(t.messages.map((m) => m.id), ["e1", "r1", "e3"], "enquiry, our reply, then the follow-up, oldest first");
  assert.equal(t.messageCount, 2);
  assert.equal(t.needsReply, true, "the follow-up has no reply yet");
  assert.equal(t.email, "Wanjiru@Example.TEST", "the newest message's spelling is shown, trimmed");
  assert.equal(r.json.threads.find((x) => x.key === "other@example.test").needsReply, false);
  assert.equal(r.json.threads[0].key, "wanjiru@example.test", "threads waiting for a reply come first");
});

test("a message sent through the website form joins the earlier thread and flags it", async () => {
  reset();
  assert.equal((await submit()).status, 201);
  const first = db.enquiry[0];
  first.status = "RESPONDED";
  assert.equal((await submit({ email: "WANJIRU@example.test", message: "One more thing" })).status, 201);
  const r = await call("GET", "/api/enquiries/threads", { token: SUPER });
  assert.equal(r.json.threads.length, 1);
  assert.equal(r.json.threads[0].messageCount, 2);
  assert.equal(r.json.threads[0].needsReply, true);
});

test("the threads list needs a Super Admin or Staff login", async () => {
  reset();
  assert.equal((await call("GET", "/api/enquiries/threads")).status, 401);
  assert.equal((await call("GET", "/api/enquiries/threads", { token: tok("c1", "CLIENT") })).status, 403);
  assert.equal((await call("GET", "/api/enquiries/threads", { token: tok("sp1", "SPECIALIST") })).status, 403);
  assert.equal((await call("GET", "/api/enquiries/threads", { token: SUPER })).json.canDiscard, true);
  assert.equal((await call("GET", "/api/enquiries/threads", { token: STAFF })).json.canDiscard, false);
});

test("buildThreads ignores a reply whose enquiry is gone and never returns raw rows", () => {
  const th = buildThreads(
    [{ id: "e1", name: "A", email: "a@x.test", phone: null, message: "hi", status: "NEW", createdAt: at("2026-11-01T10:00:00Z"), secret: "x" }],
    [{ id: "r9", enquiryId: "missing", body: "lost", sentByName: "S", emailStatus: "SENT", createdAt: at("2026-11-02T10:00:00Z") }],
  );
  assert.equal(th.length, 1);
  assert.equal(th[0].messages.length, 1);
  assert.ok(!JSON.stringify(th).includes("secret"));
});

// ---------- respond ----------

test("Respond: saved with who and when, emailed to the address given with Reply-To, logged ENQUIRY_REPLY, enquiry becomes Responded", async () => {
  reset();
  await submit({ message: "Do you offer <b>hydrafacials</b>?" });
  const id = db.enquiry[0].id;
  const r = await call("POST", `/api/enquiries/${id}/reply`, { token: STAFF, body: { message: "Yes, we do.\nCome and see us on a Tuesday." } });
  assert.equal(r.status, 201);
  assert.equal(r.json.email.status, "SENT");
  assert.equal(r.json.enquiryStatus, "RESPONDED");
  assert.equal(r.json.reply.by, "Sam Staff");
  assert.ok(r.json.reply.at);

  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].to.map((t) => t.email), ["wanjiru@example.test"]);
  assert.equal(sent[0].replyTo.email, "info@clinic.example.test");
  assert.match(sent[0].subject, /^Re: your enquiry/);
  assert.match(sent[0].htmlContent, /Yes, we do\.<br>Come and see us on a Tuesday\./);
  assert.match(sent[0].htmlContent, /Suzanne Gunn FNP/, "the clinic block is there");
  assert.ok(!sent[0].htmlContent.includes("<b>hydrafacials</b>"), "the quoted original is escaped");

  assert.equal(db.emailLog.length, 1);
  assert.equal(db.emailLog[0].type, "ENQUIRY_REPLY");
  assert.equal(db.emailLog[0].status, "SENT");
  assert.equal(db.emailLog[0].sentById, "s1");
  assert.equal(db.enquiry[0].status, "RESPONDED");

  const th = (await call("GET", "/api/enquiries/threads", { token: SUPER })).json.threads[0];
  const reply = th.messages.find((m) => m.kind === "reply");
  assert.equal(reply.by, "Sam Staff");
  assert.equal(reply.text, "Yes, we do.\nCome and see us on a Tuesday.");
  assert.equal(th.needsReply, false);
});

test("Respond works for the Super Admin too", async () => {
  reset();
  await submit();
  const r = await call("POST", `/api/enquiries/${db.enquiry[0].id}/reply`, { token: SUPER, body: { message: "Hello." } });
  assert.equal(r.status, 201);
  assert.equal(r.json.reply.by, "Grace Admin");
});

test("Respond with email switched off: the reply is saved, staff are told it was not emailed, the enquiry stays New", async () => {
  reset("false");
  await submit();
  const r = await call("POST", `/api/enquiries/${db.enquiry[0].id}/reply`, { token: STAFF, body: { message: "Hello." } });
  assert.equal(r.status, 201);
  assert.equal(r.json.email.status, "SKIPPED");
  assert.match(r.json.email.message, /not emailed/);
  assert.match(r.json.email.message, /switched off/);
  assert.equal(r.json.enquiryStatus, "NEW");
  assert.equal(sent.length, 0);
  assert.equal(db.emailLog[0].status, "SKIPPED");
  assert.equal(db.enquiryReply.length, 1);
  assert.equal(db.enquiryReply[0].emailStatus, "SKIPPED");
});

test("Respond when the mail provider fails: the failure is shown to the staff member and kept on the reply", async () => {
  reset();
  await submit();
  const id = db.enquiry[0].id;
  brevo = "http500";
  const r = await call("POST", `/api/enquiries/${id}/reply`, { token: STAFF, body: { message: "Hello." } });
  assert.equal(r.status, 201, "the reply itself was saved");
  assert.equal(r.json.email.status, "FAILED");
  assert.match(r.json.email.message, /could not be sent/);
  assert.match(r.json.email.message, /provider is unhappy/);
  assert.equal(r.json.enquiryStatus, "NEW", "not marked Responded when nobody received it");
  assert.equal(db.emailLog[0].status, "FAILED");

  brevo = "down";
  const r2 = await call("POST", `/api/enquiries/${id}/reply`, { token: STAFF, body: { message: "Trying again." } });
  assert.equal(r2.json.email.status, "FAILED");

  const th = (await call("GET", "/api/enquiries/threads", { token: STAFF })).json.threads[0];
  const replies = th.messages.filter((m) => m.kind === "reply");
  assert.equal(replies.length, 2);
  assert.ok(replies.every((m) => m.emailStatus === "FAILED" && m.emailError), "failed replies carry their error");
  assert.equal(th.needsReply, true);

  brevo = "ok";
  const r3 = await call("POST", `/api/enquiries/${id}/reply`, { token: STAFF, body: { message: "Third time." } });
  assert.equal(r3.json.email.status, "SENT");
  assert.equal(r3.json.enquiryStatus, "RESPONDED");
});

test("Respond rules: empty, whitespace-only and over-long replies are 400, an unknown enquiry is 404, no login is 401, wrong roles 403", async () => {
  reset();
  await submit();
  const id = db.enquiry[0].id;
  for (const message of ["", "   \n ", undefined, 42]) {
    assert.equal((await call("POST", `/api/enquiries/${id}/reply`, { token: STAFF, body: { message } })).status, 400);
  }
  assert.equal((await call("POST", `/api/enquiries/${id}/reply`, { token: STAFF, body: { message: "x".repeat(5001) } })).status, 400);
  assert.equal((await call("POST", "/api/enquiries/nope/reply", { token: STAFF, body: { message: "Hi" } })).status, 404);
  assert.equal((await call("POST", `/api/enquiries/${id}/reply`, { body: { message: "Hi" } })).status, 401);
  assert.equal((await call("POST", `/api/enquiries/${id}/reply`, { token: tok("c1", "CLIENT"), body: { message: "Hi" } })).status, 403);
  assert.equal((await call("POST", `/api/enquiries/${id}/reply`, { token: tok("sp1", "SPECIALIST"), body: { message: "Hi" } })).status, 403);
  assert.equal(db.enquiryReply.length, 0);
  assert.equal(sent.length, 0);
});

test("the reply email follows the house voice and escapes staff text", () => {
  const { subject, html } = enquiryReplyEmail({ name: "Wanjiru Kamau", replyText: "A <script>x</script> reply", originalMessage: "Question & answer", originalAt: at("2026-11-01T10:00:00Z") });
  assert.ok(!html.includes("<script>x</script>"));
  assert.match(html, /Hello Wanjiru,/);
  assert.match(html, /Question &amp; answer/);
  // Check the wording the template adds itself: same email with the typed parts replaced by plain letters.
  const plain = enquiryReplyEmail({ name: "Ann", replyText: "x", originalMessage: "y", originalAt: at("2026-11-01T10:00:00Z") });
  const words = plain.subject + " " + plain.html.replace(/<[^>]+>/g, " ");
  assert.ok(!/[!—]|&mdash;/.test(words), "found an exclamation mark or em-dash in: " + words.replace(/\s+/g, " "));
  assert.ok(/getting in touch/.test(words) && subject.startsWith("Re:"));
});

// ---------- discard ----------

test("Discard: Staff get 403 and nothing is deleted", async () => {
  reset();
  await submit();
  const id = db.enquiry[0].id;
  const r = await call("DELETE", `/api/enquiries/${id}`, { token: STAFF });
  assert.equal(r.status, 403);
  assert.equal(db.enquiry.length, 1);
  assert.equal((await call("DELETE", `/api/enquiries/${id}`)).status, 401);
  assert.equal((await call("DELETE", `/api/enquiries/${id}`, { token: tok("c1", "CLIENT") })).status, 403);
  assert.equal((await call("DELETE", `/api/enquiries/${id}`, { token: tok("sp1", "SPECIALIST") })).status, 403);
  assert.equal(db.enquiry.length, 1);
});

test("Discard: the Super Admin deletes the enquiry and its replies; an unknown id is 404; other people's threads are untouched", async () => {
  reset();
  await submit();
  await submit({ email: "keep@example.test", name: "Keep", message: "Stay" });
  const id = db.enquiry[0].id;
  await call("POST", `/api/enquiries/${id}/reply`, { token: STAFF, body: { message: "Hello." } });
  assert.equal(db.enquiryReply.length, 1);

  const r = await call("DELETE", `/api/enquiries/${id}`, { token: SUPER });
  assert.equal(r.status, 200);
  assert.equal(db.enquiry.length, 1);
  assert.equal(db.enquiry[0].email, "keep@example.test");
  assert.equal(db.enquiryReply.length, 0);
  assert.equal((await call("DELETE", `/api/enquiries/${id}`, { token: SUPER })).status, 404);
});

// ---------- the page ----------

test("the Enquiries page escapes every value and gives Staff a disabled Discard", () => {
  const fs = require("node:fs");
  const html = fs.readFileSync(require("node:path").join(__dirname, "../public/admin/enquiries.html"), "utf8");
  assert.match(html, /canDiscard \? "" : 'disabled/);
  assert.match(html, /confirm\("Discard this enquiry\?/);
  const bare = html.match(/\$\{(?!esc\(|isOpen|m\.status|m\.emailStatus|m\.phone|t\.needsReply|t\.phone|t\.messages|t\.messageCount|canDiscard|!?r\.email|m\.kind)[^}]*\}/g) || [];
  assert.ok(!bare.some((x) => /\.(name|email|text|message|by|emailError)\b/.test(x)), "unescaped user text in template: " + bare.join(" | "));
});
