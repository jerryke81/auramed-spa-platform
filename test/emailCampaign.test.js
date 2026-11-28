// Inactive-client email campaign. Routes run for real on a local port; prisma is an in-memory fake; fetch (Brevo) is
// mocked, so no real mail is ever sent. EMAIL_ENABLED is switched on only inside the tests that need to see sending.
const test = require("node:test");
const assert = require("node:assert/strict");

process.env.JWT_SECRET = "test-secret";
process.env.JWT_EXPIRES_IN = "1h";
process.env.SITE_URL = "https://site.example.test";
delete process.env.EMAIL_ENABLED;
delete process.env.MAIL_TEST_RECIPIENT;

const { emptyDb, install } = require("./helpers/fakePrisma");
const db = emptyDb();
const fake = install(db);

const express = require("express");
require("express-async-errors");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const { clinicLocalToUtc } = require("../src/lib/clinicTime");
const campaign = require("../src/lib/campaign");
const { toEmailHtml } = require("../src/lib/campaignFormat");

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/api/campaign", require("../src/routes/campaign"));
app.use("/api/clients", require("../src/routes/clients"));
app.use("/api/email-logs", require("../src/routes/emailLogs"));
app.use("/api/bookings", require("../src/routes/bookings"));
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
const CLIENT = () => tok("c1", "CLIENT");
const DAY = 86400e3;
const daysAgo = (n, from = Date.now()) => new Date(from - n * DAY);

// Run a test with mail switched on and Brevo mocked. `failFor` is a list of addresses whose send fails.
async function withMail(fn, { failFor = [] } = {}) {
  process.env.EMAIL_ENABLED = "true"; process.env.BREVO_API_KEY = "k"; process.env.MAIL_FROM_EMAIL = "from@example.test";
  const mails = [];
  global.fetch = async (url, opts) => {
    if (String(url).startsWith(base)) return realFetch(url, opts);
    const p = JSON.parse(opts.body);
    if (failFor.includes(p.to[0].email)) return { ok: false, status: 500, statusText: "err", json: async () => ({ message: "boom" }) };
    mails.push(p);
    return { ok: true, json: async () => ({ messageId: "m" + mails.length }) };
  };
  try { return await fn(mails); } finally { global.fetch = realFetch; delete process.env.EMAIL_ENABLED; }
}

let n = 0;
function addClient(o = {}) {
  const i = ++n;
  const m = { id: "m" + i, firstName: "Client", lastName: "N" + i, email: `client${i}@example.test`, mobile: "913-555-01" + String(i).padStart(2, "0"), passwordHash: "H", createdAt: daysAgo(200), emailUnsubscribedAt: null, unsubscribeToken: null, ...o };
  db.member.push(m); return m;
}
function addBooking(memberId, when, status = "COMPLETED") {
  db.booking.push({ id: "b" + ++n, memberId, treatmentId: "t1", requestedDatetime: when, status, createdAt: daysAgo(300), guestName: "x", guestEmail: "x@example.test", guestPhone: "1", notificationChannel: "email", rescheduleCount: 0 });
}
function reset() {
  for (const k of Object.keys(db)) db[k].length = 0;
  db.treatment.push({ id: "t1", name: "Hydrafacial", durationValue: 60, durationUnit: "MINUTES", costUsd: 120 });
  db.adminUser.push(
    { id: "a1", name: "Admin", email: "admin@example.test", role: "SUPER_ADMIN", passwordHash: "x" },
    { id: "a2", name: "Staff", email: "staff@example.test", role: "STAFF", passwordHash: "x" },
    { id: "uA", name: "Dr", email: "dr@example.test", role: "SPECIALIST", specialistId: "sA", passwordHash: "x", isActive: true, mustChangePassword: false },
  );
  n = 0;
}
const CONTENT = { subject: "We miss you", body: "## Hello\n\nIt has been a while. [Book a visit](/appointment.html)\n\n![Our spa](/uploads/spa.jpg)", signature: "Warm regards,\nThe AuraMed team" };
async function saveContent(over = {}) { return call("PUT", "/api/campaign", { token: SUPER(), body: { ...CONTENT, ...over } }); }

// ---------- the audience rule ----------

test("inactive means 90 days or more since the latest booking; an upcoming booking never qualifies; no booking counts from registration", () => {
  const now = new Date("2027-01-11T18:00:00Z");
  const t = (d) => daysAgo(d, now.getTime());
  assert.equal(campaign.isInactive([], t(100), now), true);   // never booked, registered 100 days ago
  assert.equal(campaign.isInactive([], t(89), now), false);   // registered 89 days ago
  assert.equal(campaign.isInactive([], t(90), now), true);    // exactly 90 days counts
  assert.equal(campaign.isInactive([t(91)], t(400), now), true);
  assert.equal(campaign.isInactive([t(89)], t(400), now), false);
  assert.equal(campaign.isInactive([t(500), t(30)], t(600), now), false); // the LATEST booking is used
  assert.equal(campaign.isInactive([t(400), new Date(now.getTime() + 5 * DAY)], t(600), now), false); // an upcoming booking
  assert.equal(campaign.isInactive([t(400)], t(10), now), true); // registered recently does not matter once they have a booking
});

test("audience: declined and cancelled bookings do not count, unsubscribed and recently-sent clients are left out, reset starts a new period", async () => {
  reset();
  const now = new Date();
  const never = addClient({ createdAt: daysAgo(120) });
  const newbie = addClient({ createdAt: daysAgo(20) });
  const old = addClient(); addBooking(old.id, daysAgo(150));
  const recent = addClient(); addBooking(recent.id, daysAgo(30));
  const upcoming = addClient(); addBooking(upcoming.id, daysAgo(200)); addBooking(upcoming.id, new Date(now.getTime() + 3 * DAY), "PENDING");
  const declinedOnly = addClient(); addBooking(declinedOnly.id, daysAgo(10), "DECLINED"); addBooking(declinedOnly.id, daysAgo(5), "CANCELLED"); addBooking(declinedOnly.id, daysAgo(130));
  const unsub = addClient({ createdAt: daysAgo(300), emailUnsubscribedAt: daysAgo(5) });
  const sentLately = addClient({ createdAt: daysAgo(300) }); db.campaignSend.push({ id: "s1", memberId: sentLately.id, sentAt: daysAgo(40) });
  const sentLongAgo = addClient({ createdAt: daysAgo(300) }); db.campaignSend.push({ id: "s2", memberId: sentLongAgo.id, sentAt: daysAgo(91) });
  const cfg = await campaign.getConfig();
  const ids = async () => (await campaign.eligibleClients(now, await campaign.getConfig())).map((m) => m.id).sort();
  assert.deepEqual(await ids(), [never.id, old.id, declinedOnly.id, sentLongAgo.id].sort());
  assert.ok(!(await ids()).some((x) => [newbie, recent, upcoming, unsub, sentLately].map((m) => m.id).includes(x)));
  // "Reset sent history": the send from 40 days ago stops counting, but nothing is deleted
  await fake.emailCampaign.update({ where: { id: "main" }, data: { historyResetAt: daysAgo(1) } });
  assert.ok((await ids()).includes(sentLately.id));
  assert.equal(db.campaignSend.length, 2);
  // a reset older than the 90-day window changes nothing
  await fake.emailCampaign.update({ where: { id: "main" }, data: { historyResetAt: daysAgo(200) } });
  assert.ok(!(await ids()).includes(sentLately.id));
  void cfg;
});

// ---------- the email text ----------

test("campaign text: marks become inline-styled HTML, images and links are made safe, site paths become full addresses", () => {
  const html = toEmailHtml("## Hi\n\nSome **bold** and *soft* text. [Book](/appointment.html) and [site](https://example.com/a?x=1&y=2)\n\n- one\n- two\n\n![Spa](/uploads/spa.jpg)\n![Remote](https://cdn.example.com/p.png)", "https://site.example.test");
  assert.match(html, /<h2 style="[^"]*">Hi<\/h2>/);
  assert.match(html, /<p style="[^"]*">Some <strong>bold<\/strong> and <em>soft<\/em> text\./);
  assert.match(html, /<a style="[^"]*" href="https:\/\/site\.example\.test\/appointment\.html"/);
  assert.match(html, /href="https:\/\/example\.com\/a\?x=1&amp;y=2"/);
  assert.match(html, /<ul style="[^"]*"><li style="[^"]*">one<\/li>/);
  assert.match(html, /<img src="https:\/\/site\.example\.test\/uploads\/spa\.jpg" alt="Spa"/);
  assert.match(html, /<img src="https:\/\/cdn\.example\.com\/p\.png" alt="Remote"/);
  const evil = toEmailHtml('<script>alert(1)</script> [x](javascript:alert(1)) [y](//evil.test)\n![a](http://insecure.test/x.png)\n![b](javascript:alert(1))\n![c](/uploads/../../etc/passwd)\n![d](/other/x.png)\n![e"onerror="x](/uploads/ok.png)', "https://site.example.test");
  assert.ok(!/<script|javascript:|\sonerror=|href="\/\/|http:\/\/insecure|etc\/passwd|\/other\/x/.test(evil), evil);
  assert.match(evil, /&lt;script&gt;/);
  assert.equal((evil.match(/<img/g) || []).length, 1); // only the safe /uploads/ok.png survives, its alt escaped
  assert.equal(toEmailHtml("", "https://site.example.test"), "");
});

// ---------- admin API: permissions, content, switch, preview, test ----------

test("only the Super Admin can use the campaign admin; the weekly send starts OFF", async () => {
  reset();
  for (const [m, p, b] of [["GET", "/api/campaign"], ["PUT", "/api/campaign", CONTENT], ["PATCH", "/api/campaign/enabled", { enabled: true }], ["POST", "/api/campaign/preview", {}], ["POST", "/api/campaign/test-send", {}], ["POST", "/api/campaign/send-now", {}], ["POST", "/api/campaign/reset-history", {}]]) {
    assert.equal((await call(m, p, { body: b })).status, 401, `${m} ${p}`);
    for (const t of [STAFF(), SPEC(), CLIENT()]) assert.equal((await call(m, p, { token: t, body: b })).status, 403, `${m} ${p}`);
  }
  const s = await call("GET", "/api/campaign", { token: SUPER() });
  assert.equal(s.status, 200);
  assert.equal(s.json.enabled, false); assert.equal(s.json.dailyLimit, 250); assert.equal(s.json.subject, "");
  assert.equal(db.campaignSend.length, 0);
});

test("saving the campaign: validation, partial edits, and the switch needs content", async () => {
  reset();
  const T = SUPER();
  for (const bad of [{ subject: "x".repeat(201) }, { body: "x".repeat(50001) }, { signature: "x".repeat(2001) }, { dailyLimit: 0 }, { dailyLimit: 1001 }, { dailyLimit: "abc" }, { dailyLimit: 2.5 }, {}]) {
    assert.equal((await call("PUT", "/api/campaign", { token: T, body: bad })).status, 400, JSON.stringify(bad).slice(0, 40));
  }
  assert.equal((await call("PATCH", "/api/campaign/enabled", { token: T, body: { enabled: true } })).status, 400); // no content yet
  assert.equal((await saveContent({ dailyLimit: 120 })).status, 200);
  const row = db.emailCampaign[0];
  assert.deepEqual([row.subject, row.dailyLimit, row.enabled, row.updatedById], ["We miss you", 120, false, "a1"]);
  assert.equal((await call("PUT", "/api/campaign", { token: T, body: { subject: "New subject" } })).status, 200);
  assert.deepEqual([db.emailCampaign[0].subject, db.emailCampaign[0].body === CONTENT.body], ["New subject", true]); // only what was sent changed
  assert.equal((await call("PATCH", "/api/campaign/enabled", { token: T, body: { enabled: true } })).status, 200);
  assert.equal(db.emailCampaign[0].enabled, true);
  assert.equal((await call("PATCH", "/api/campaign/enabled", { token: T, body: { enabled: false } })).status, 200);
  assert.equal(db.emailCampaign[0].enabled, false);
  assert.equal((await call("PATCH", "/api/campaign/enabled", { token: T, body: { enabled: "yes" } })).json.enabled, false); // only a real true switches it on
});

test("preview shows the saved or unsaved email with the clinic address and an unsubscribe link", async () => {
  reset();
  await saveContent();
  const r = await call("POST", "/api/campaign/preview", { token: SUPER(), body: {} });
  assert.equal(r.status, 200);
  assert.equal(r.json.subject, "We miss you");
  for (const part of ["It has been a while.", "https://site.example.test/appointment.html", "https://site.example.test/uploads/spa.jpg", "Warm regards,", "9561 W. 87th St", "unsubscribe here", "/unsubscribe.html?t=preview"]) assert.ok(r.json.html.includes(part), part);
  const unsaved = await call("POST", "/api/campaign/preview", { token: SUPER(), body: { subject: "Draft subject", body: "Only this <script>x</script>", signature: "" } });
  assert.equal(unsaved.json.subject, "Draft subject");
  assert.ok(unsaved.json.html.includes("Only this") && !unsaved.json.html.includes("<script>x") && !unsaved.json.html.includes("It has been a while"));
  assert.ok(!r.json.html.includes("—") && !/!(?!DOCTYPE)/.test(r.json.html)); // the wording around the text follows the house style
  assert.equal((await call("POST", "/api/campaign/preview", { token: SUPER(), body: { subject: "x".repeat(201) } })).status, 400);
});

test("Send test to me goes only to the signed-in admin, is logged as CAMPAIGN_TEST, and respects EMAIL_ENABLED", async () => {
  reset();
  await saveContent();
  const off = await call("POST", "/api/campaign/test-send", { token: SUPER(), body: {} });
  assert.equal(off.status, 200); assert.equal(off.json.status, "SKIPPED"); assert.match(off.json.message, /switched off/);
  assert.equal(db.emailLog[0].status, "SKIPPED");
  await withMail(async (mails) => {
    db.emailLog.length = 0;
    const r = await call("POST", "/api/campaign/test-send", { token: SUPER(), body: { subject: "Unsaved test subject" } });
    assert.equal(r.status, 200); assert.equal(r.json.status, "SENT");
    assert.equal(mails.length, 1);
    assert.deepEqual(mails[0].to.map((x) => x.email), ["admin@example.test"]);
    assert.equal(mails[0].subject, "Test: Unsaved test subject");
    assert.deepEqual([db.emailLog[0].type, db.emailLog[0].toEmail], ["CAMPAIGN_TEST", "admin@example.test"]);
    assert.equal(db.campaignSend.length, 0); // a test is not a send to a client
  });
  reset(); // no content: refused
  assert.equal((await call("POST", "/api/campaign/test-send", { token: SUPER(), body: {} })).status, 400);
});

// ---------- sending ----------

test("sending: only the due clients get it, each with their own unsubscribe link and header, logged as CAMPAIGN", async () => {
  reset();
  await saveContent();
  const due1 = addClient(); const due2 = addClient({ createdAt: daysAgo(130) });
  const recent = addClient(); addBooking(recent.id, daysAgo(10));
  const unsub = addClient({ emailUnsubscribedAt: daysAgo(2) });
  await withMail(async (mails) => {
    const r = await campaign.sendNow(new Date(), { wait: true });
    assert.deepEqual([r.started, r.sent, r.failed, r.done], [true, 2, 0, true]);
    assert.deepEqual(mails.map((m) => m.to[0].email).sort(), [due1.email, due2.email].sort());
    for (const [m, who] of [[mails.find((x) => x.to[0].email === due1.email), due1], [mails.find((x) => x.to[0].email === due2.email), due2]]) {
      const token = db.member.find((x) => x.id === who.id).unsubscribeToken;
      assert.match(token, /^[0-9a-f]{48}$/);
      assert.ok(m.htmlContent.includes(`https://site.example.test/unsubscribe.html?t=${token}`), "unsubscribe link in the email");
      assert.equal(m.headers["List-Unsubscribe"], `<https://site.example.test/api/campaign/unsubscribe/${token}>`);
      assert.equal(m.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
      assert.ok(m.htmlContent.includes("9561 W. 87th St")); // the clinic's postal address
      assert.equal(m.subject, "We miss you");
    }
    assert.notEqual(db.member.find((x) => x.id === due1.id).unsubscribeToken, db.member.find((x) => x.id === due2.id).unsubscribeToken);
    const logs = db.emailLog.filter((l) => l.type === "CAMPAIGN");
    assert.deepEqual(logs.map((l) => l.status), ["SENT", "SENT"]); // every send is in the Email Log
    assert.deepEqual(db.campaignSend.map((s) => s.memberId).sort(), [due1.id, due2.id].sort());
    assert.ok(!db.campaignSend.some((s) => [recent.id, unsub.id].includes(s.memberId)));
    assert.equal(db.campaignRun[0].status, "DONE"); assert.equal(db.campaignRun[0].sentCount, 2);
  });
});

test("at most once per 90 days, until the admin resets the history", async () => {
  reset();
  await saveContent();
  addClient(); addClient();
  await withMail(async (mails) => {
    assert.equal((await campaign.sendNow(new Date(), { wait: true })).sent, 2);
    assert.equal((await campaign.sendNow(new Date(), { wait: true })).sent, 0); // nobody is due again
    assert.equal(mails.length, 2);
    // 89 days later still not due, 91 days later due again
    assert.equal((await campaign.eligibleClients(new Date(Date.now() + 89 * DAY), await campaign.getConfig())).length, 0);
    assert.equal((await campaign.eligibleClients(new Date(Date.now() + 91 * DAY), await campaign.getConfig())).length, 2);
    // the admin resets it
    const reset1 = await call("POST", "/api/campaign/reset-history", { token: SUPER() });
    assert.equal(reset1.status, 200); assert.equal(reset1.json.audienceNow, 2);
    assert.equal((await campaign.sendNow(new Date(Date.now() + 1000), { wait: true })).sent, 2);
    assert.equal(mails.length, 4);
    assert.equal(db.campaignSend.length, 4); // history is kept, not deleted
  });
});

test("the daily limit: batches up to the limit, the rest go out on the next days, and nothing is sent twice", async () => {
  reset();
  await saveContent({ dailyLimit: 3 });
  const clients = Array.from({ length: 8 }, () => addClient());
  await withMail(async (mails) => {
    const day1 = new Date("2027-02-02T17:00:00Z"); // all "now" values are explicit and on different Central days
    const r1 = await campaign.sendNow(day1, { wait: true });
    assert.deepEqual([r1.sent, r1.done], [3, false]);
    assert.match(r1.note, /Daily limit reached\. 5 still to send/);
    assert.equal(db.campaignRun[0].status, "RUNNING");
    const r1b = await campaign.sendNow(new Date(day1.getTime() + 3600e3), { wait: true }); // same day again: nothing more allowed
    assert.equal(r1b.sent, 0); assert.equal(mails.length, 3);
    const r2 = await campaign.sendNow(new Date(day1.getTime() + DAY), { wait: true });
    assert.deepEqual([r2.sent, r2.done], [3, false]);
    const r3 = await campaign.sendNow(new Date(day1.getTime() + 2 * DAY), { wait: true });
    assert.deepEqual([r3.sent, r3.done], [2, true]); // the last two, and the run is finished
    assert.equal(db.campaignRun.length, 1); // all three days were one run
    assert.deepEqual([db.campaignRun[0].status, db.campaignRun[0].sentCount], ["DONE", 8]);
    const emails = mails.map((m) => m.to[0].email);
    assert.equal(new Set(emails).size, 8); assert.deepEqual([...emails].sort(), clients.map((c) => c.email).sort()); // each exactly once
  });
});

test("one client's failure never stops the others; failures are retried later and are not counted as sent", async () => {
  reset();
  await saveContent();
  const a = addClient(), bad = addClient(), c = addClient();
  await withMail(async (mails) => {
    const r = await campaign.sendNow(new Date(), { wait: true });
    assert.deepEqual([r.sent, r.failed, r.done], [2, 1, true]);
    assert.deepEqual(mails.map((m) => m.to[0].email).sort(), [a.email, c.email].sort());
    assert.deepEqual(db.emailLog.filter((l) => l.type === "CAMPAIGN").map((l) => l.status).sort(), ["FAILED", "SENT", "SENT"]);
    assert.ok(!db.campaignSend.some((s) => s.memberId === bad.id));
    assert.equal(db.campaignRun[0].failedCount, 1);
    assert.equal((await campaign.eligibleClients(new Date(), await campaign.getConfig())).map((m) => m.id).join(), bad.id); // still due: tried again next time
  }, { failFor: ["client2@example.test"] });
});

test("several failures in a row end the pass (Brevo down or over its limit) without losing anyone, and it carries on later", async () => {
  reset();
  await saveContent();
  const all = Array.from({ length: 9 }, () => addClient());
  await withMail(async () => {
    const r = await campaign.sendNow(new Date(), { wait: true });
    assert.equal(r.sent, 0); assert.equal(r.failed, 5); assert.equal(r.done, false); // stopped after 5 in a row, not 9 attempts
    assert.match(r.note, /Stopped after several failures/);
    assert.equal(db.campaignRun[0].status, "RUNNING");
  }, { failFor: all.map((c) => c.email) });
  await withMail(async (mails) => {
    const r = await campaign.sendNow(new Date(Date.now() + 1000), { wait: true }); // Brevo is back
    assert.deepEqual([r.sent, r.done], [9, true]);
    assert.equal(mails.length, 9);
  });
});

test("EMAIL_ENABLED off: nothing is sent, nothing is recorded as sent, and the admin is told", async () => {
  reset();
  await saveContent();
  addClient();
  global.fetch = async (url, opts) => { if (String(url).startsWith(base)) return realFetch(url, opts); throw new Error("no mail should be sent"); };
  try {
    const r = await campaign.sendNow(new Date(), { wait: true });
    assert.match(r.skipped, /switched off/);
    const api = await call("POST", "/api/campaign/send-now", { token: SUPER() });
    assert.equal(api.status, 409); assert.match(api.json.error, /switched off/);
    await call("PATCH", "/api/campaign/enabled", { token: SUPER(), body: { enabled: true } });
    assert.match((await campaign.tick(new Date("2027-01-11T17:00:00Z"))).skipped, /switched off/);
    assert.equal(db.campaignSend.length, 0); assert.equal(db.campaignRun.length, 0); assert.equal(db.emailLog.length, 0);
    assert.equal((await call("GET", "/api/campaign", { token: SUPER() })).json.emailEnabled, false);
  } finally { global.fetch = realFetch; }
});

test("send now through the admin API starts in the background and the audience can be read", async () => {
  reset();
  await saveContent();
  addClient(); addClient();
  await withMail(async (mails) => {
    const before = await call("GET", "/api/campaign", { token: SUPER() });
    assert.equal(before.json.audienceNow, 2); assert.equal(before.json.remainingToday, 250);
    const r = await call("POST", "/api/campaign/send-now", { token: SUPER() });
    assert.equal(r.status, 200); assert.equal(r.json.started, true);
    const end = Date.now() + 3000; while (Date.now() < end && mails.length < 2) await new Promise((x) => setTimeout(x, 20));
    assert.equal(mails.length, 2);
    await new Promise((x) => setTimeout(x, 80));
    const after = await call("GET", "/api/campaign", { token: SUPER() });
    assert.deepEqual([after.json.audienceNow, after.json.sentToday, after.json.remainingToday, after.json.running], [0, 2, 248, false]);
    assert.equal(after.json.runs[0].sentCount, 2);
  });
});

// ---------- weekly job, lock ----------

test("weekly job: only when the switch is on and Monday 10:00 Central has come, and once per week", async () => {
  reset();
  await saveContent();
  addClient();
  const mon = (hhmm) => clinicLocalToUtc("2027-01-11", hhmm).date; // a Monday
  await withMail(async (mails) => {
    assert.match((await campaign.tick(mon("10:30"))).skipped, /switched off/); // switch is off by default
    await call("PATCH", "/api/campaign/enabled", { token: SUPER(), body: { enabled: true } });
    assert.match((await campaign.tick(mon("09:00"))).skipped, /Not time/); // Monday, before 10:00
    assert.equal(mails.length, 0);
    const first = await campaign.tick(mon("10:30"));
    assert.deepEqual([first.sent, first.done], [1, true]);
    assert.equal(db.campaignRun[0].weekKey, "2027-01-11"); assert.equal(db.campaignRun[0].trigger, "WEEKLY");
    addClient(); // a new inactive client appears later the same week
    assert.match((await campaign.tick(mon("11:00"))).skipped, /already run/); // never twice in a week
    assert.match((await campaign.tick(clinicLocalToUtc("2027-01-14", "12:00").date)).skipped, /already run/); // not on Thursday either
    assert.equal(mails.length, 1);
    const next = await campaign.tick(clinicLocalToUtc("2027-01-18", "10:05").date); // the next week
    assert.deepEqual([next.sent, next.done], [1, true]);
    assert.deepEqual(db.campaignRun.map((r) => r.weekKey).sort(), ["2027-01-11", "2027-01-18"]);
    // a week the app was down on Monday still runs when it is back
    const late = await campaign.tick(clinicLocalToUtc("2027-01-27", "15:00").date); // a Wednesday
    assert.equal(late.done, true); assert.equal(db.campaignRun.length, 3);
  });
});

test("an unfinished run carries on by itself the next day while the switch is on", async () => {
  reset();
  await saveContent({ dailyLimit: 2 });
  for (let i = 0; i < 5; i++) addClient();
  await call("PATCH", "/api/campaign/enabled", { token: SUPER(), body: { enabled: true } });
  await withMail(async (mails) => {
    const mon = clinicLocalToUtc("2027-02-01", "10:30").date;
    assert.equal((await campaign.tick(mon)).sent, 2);
    assert.equal((await campaign.tick(new Date(mon.getTime() + 1800e3))).sent, 0); // later the same day: at the limit
    assert.equal((await campaign.tick(new Date(mon.getTime() + DAY))).sent, 2);     // Tuesday: carries on, not due-time dependent
    const last = await campaign.tick(new Date(mon.getTime() + 2 * DAY));
    assert.deepEqual([last.sent, last.done], [1, true]);
    assert.equal(mails.length, 5); assert.equal(db.campaignRun.length, 1);
    // when it is switched off mid-way, the automatic carry-on stops
    reset(); await saveContent({ dailyLimit: 1 }); addClient(); addClient();
    await call("PATCH", "/api/campaign/enabled", { token: SUPER(), body: { enabled: true } });
    assert.equal((await campaign.tick(mon)).sent, 1);
    await call("PATCH", "/api/campaign/enabled", { token: SUPER(), body: { enabled: false } });
    assert.match((await campaign.tick(new Date(mon.getTime() + DAY))).skipped, /switched off/);
  });
});

test("a lock stops two sends overlapping or doubling, and a stale lock does not block forever", async () => {
  reset();
  await saveContent();
  const c1 = addClient(), c2 = addClient(), c3 = addClient();
  await withMail(async (mails) => {
    // two "Send now" at the same instant: only one does the work
    const [a, b] = await Promise.all([campaign.sendNow(new Date(), { wait: true }), campaign.sendNow(new Date(), { wait: true })]);
    assert.equal([a, b].filter((r) => r.skipped).length, 1);
    assert.match([a, b].find((r) => r.skipped).skipped, /already in progress/);
    assert.equal(mails.length, 3);
    assert.equal(new Set(mails.map((m) => m.to[0].email)).size, 3);
    assert.equal(db.emailCampaign[0].lockedUntil, null); // let go afterwards
    // a pass in progress (lock held in the future) blocks both the job and Send now
    reset(); await saveContent(); addClient();
    db.emailCampaign[0].lockedUntil = new Date(Date.now() + 600e3);
    assert.match((await campaign.sendNow(new Date(), { wait: true })).skipped, /already in progress/);
    assert.equal((await call("POST", "/api/campaign/send-now", { token: SUPER() })).status, 409);
    assert.equal((await call("GET", "/api/campaign", { token: SUPER() })).json.running, true);
    // a lock left behind by a crash expires
    db.emailCampaign[0].lockedUntil = new Date(Date.now() - 1000);
    assert.equal((await campaign.sendNow(new Date(), { wait: true })).sent, 1);
    assert.equal(db.emailCampaign[0].lockedUntil, null);
    void [c1, c2, c3];
  });
});

test("the weekly run is created once even if two instances race for it", async () => {
  reset();
  await saveContent();
  addClient();
  await call("PATCH", "/api/campaign/enabled", { token: SUPER(), body: { enabled: true } });
  const original = fake.campaignRun.create;
  fake.campaignRun.create = async () => { const e = new Error("unique"); e.code = "P2002"; throw e; }; // another instance just created it
  try {
    await withMail(async (mails) => {
      const r = await campaign.tick(clinicLocalToUtc("2027-03-01", "10:30").date);
      assert.match(r.skipped, /already run/);
      assert.equal(mails.length, 0); assert.equal(db.emailCampaign[0].lockedUntil, null);
    });
  } finally { fake.campaignRun.create = original; }
});

test("the lock is released even when a pass blows up", async () => {
  reset();
  await saveContent();
  addClient();
  const original = fake.campaignSend.count;
  fake.campaignSend.count = async () => { throw new Error("db down"); };
  try {
    await withMail(async () => { await assert.rejects(campaign.sendNow(new Date(), { wait: true }), /db down/); });
  } finally { fake.campaignSend.count = original; }
  assert.equal(db.emailCampaign[0].lockedUntil, null);
});

// ---------- unsubscribe ----------

test("unsubscribe: the link works without logging in, is honoured, repeatable, and nothing else about the client changes", async () => {
  reset();
  await saveContent();
  const c = addClient();
  await withMail(async () => { await campaign.sendNow(new Date(), { wait: true }); });
  const token = db.member.find((m) => m.id === c.id).unsubscribeToken;
  const g = await call("GET", `/api/campaign/unsubscribe/${token}`);
  assert.deepEqual(g.json, { valid: true, already: false });
  assert.ok(!g.text.includes(c.email) && !g.text.includes("Client")); // the link does not reveal who it belongs to
  assert.equal(db.member.find((m) => m.id === c.id).emailUnsubscribedAt, null); // opening the page changes nothing (mail scanners open links)
  assert.equal((await call("POST", `/api/campaign/unsubscribe/${token}`)).status, 200);
  const stamp = db.member.find((m) => m.id === c.id).emailUnsubscribedAt;
  assert.ok(stamp);
  assert.equal((await call("POST", `/api/campaign/unsubscribe/${token}`)).status, 200); // safe to repeat
  assert.equal(String(db.member.find((m) => m.id === c.id).emailUnsubscribedAt), String(stamp));
  assert.deepEqual((await call("GET", `/api/campaign/unsubscribe/${token}`)).json, { valid: true, already: true });
  assert.equal(db.member.find((m) => m.id === c.id).email, c.email);
  assert.equal(db.member.find((m) => m.id === c.id).passwordHash, "H");
  // honoured from then on, even after a reset
  await call("POST", "/api/campaign/reset-history", { token: SUPER() });
  assert.ok(!(await campaign.eligibleClients(new Date(Date.now() + 200 * DAY), await campaign.getConfig())).some((m) => m.id === c.id));
  // bad links
  for (const bad of ["nope", "0".repeat(48), "<script>", "../x"]) assert.equal((await call("GET", `/api/campaign/unsubscribe/${encodeURIComponent(bad)}`)).status, 404, bad);
  assert.equal((await call("POST", "/api/campaign/unsubscribe/" + "f".repeat(48))).status, 404);
  assert.equal((await call("POST", "/api/campaign/unsubscribe/preview")).json.preview, true); // the preview link is harmless
  assert.equal(db.member.filter((m) => m.emailUnsubscribedAt).length, 1);
});

test("transactional emails are unaffected by unsubscribing: a booking is still confirmed by email", async () => {
  reset();
  const c = addClient({ emailUnsubscribedAt: daysAgo(3) });
  db.specialist.push({ id: "sA", name: "Dr A", photoUrl: "/a", email: "a@example.test" });
  db.booking.push({ id: "bk", memberId: c.id, guestName: "Client", guestEmail: c.email, guestPhone: "1", treatmentId: "t1", specialistId: "sA", requestedDatetime: new Date(Date.now() + 5 * DAY), status: "PENDING", notificationChannel: "email", createdAt: new Date(), rescheduleCount: 0 });
  await withMail(async (mails) => {
    assert.equal((await call("PATCH", "/api/bookings/bk/confirm", { token: STAFF(), body: { paymentOption: "PAY_LATER" } })).status, 200);
    const end = Date.now() + 2000; while (Date.now() < end && !mails.some((m) => m.subject === "Your appointment is confirmed")) await new Promise((x) => setTimeout(x, 20));
    const conf = mails.find((m) => m.subject === "Your appointment is confirmed");
    assert.ok(conf, "the confirmation email was sent");
    assert.equal(conf.to[0].email, c.email);
    assert.ok(!conf.htmlContent.includes("unsubscribe")); // no marketing footer on transactional mail
    assert.ok(!conf.headers);
    assert.ok(db.emailLog.some((l) => l.type === "CONFIRMATION" && l.status === "SENT"));
  });
});

test("the Clients panel shows who has unsubscribed (Super Admin, Staff and Specialists), and the Email Log can filter campaign mail", async () => {
  reset();
  const a = addClient({ emailUnsubscribedAt: daysAgo(4) }); const b = addClient();
  const full = await call("GET", "/api/clients", { token: SUPER() });
  assert.ok(full.json.find((x) => x.id === a.id).marketingUnsubscribedAt);
  assert.equal(full.json.find((x) => x.id === b.id).marketingUnsubscribedAt, null);
  for (const t of [STAFF(), SPEC()]) {
    const r = await call("GET", "/api/clients", { token: t });
    assert.equal(r.json.find((x) => x.id === a.id).marketingUnsubscribed, true);
    assert.equal(r.json.find((x) => x.id === b.id).marketingUnsubscribed, false);
    assert.ok(!r.text.includes("unsubscribeToken")); // the unsubscribe token is never listed
  }
  assert.ok(!full.text.includes("unsubscribeToken"));
  for (const type of ["CAMPAIGN", "CAMPAIGN_TEST", "REVIEW_REQUEST", "PASSWORD_RESET", "RESCHEDULED"]) assert.equal((await call("GET", `/api/email-logs?type=${type}`, { token: STAFF() })).status, 200, type);
  assert.equal((await call("GET", "/api/email-logs?type=NOPE", { token: STAFF() })).status, 400);
});
