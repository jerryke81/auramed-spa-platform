// Pre-treatment questionnaires (health data). Routes run for real on a local port; prisma is an in-memory
// fake; fetch (Brevo) is mocked; EMAIL_ENABLED is off except where a test reads the emails.
// Every answer in these tests contains the marker below, so any leak into a list, an email, a log or an
// error shows up as a failed assertion.
const test = require("node:test");
const assert = require("node:assert/strict");

process.env.JWT_SECRET = "test-secret";
process.env.JWT_EXPIRES_IN = "1h";
delete process.env.EMAIL_ENABLED;
delete process.env.MAIL_TEST_RECIPIENT;

const MARK = "SECRET-ANSWER-9f3";

// Capture everything the app prints, quietly, so the last test can prove no answer reached the logs.
const printed = [];
for (const m of ["log", "error", "warn", "info", "debug"]) console[m] = (...a) => printed.push(a.map((x) => (x && x.stack) || (typeof x === "string" ? x : JSON.stringify(x))).join(" "));

const { emptyDb, install } = require("./helpers/fakePrisma");
const db = emptyDb();
const fake = install(db);

const express = require("express");
require("express-async-errors");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const { describeError } = require("../src/lib/safeLog");
const Q = require("../src/lib/questionnaire");

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/api/account", require("../src/routes/account"));
app.use("/api/pretreatment", require("../src/routes/pretreatment"));
app.use("/api/specialist-portal", require("../src/routes/specialistPortal"));
app.use("/api/sessions", require("../src/routes/sessions"));
app.use("/api/bookings", require("../src/routes/bookings"));
app.use("/api/treatments", require("../src/routes/treatments"));
app.use((err, req, res, next) => {
  if (err && err.type === "entity.parse.failed") return res.status(400).json({ error: "That request could not be read." });
  console.error(describeError(err)); res.status(500).json({ error: "Internal server error" });
});

let base, server;
test.before(async () => { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => server.close());

const realFetch = global.fetch;
async function call(method, path, { token, body, raw } = {}) {
  const res = await realFetch(base + path, {
    method,
    headers: { ...(body || raw ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: "Bearer " + token } : {}) },
    body: raw !== undefined ? raw : body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch (e) {}
  return { status: res.status, json, text };
}
const tok = (sub, role) => jwt.sign({ sub, role }, process.env.JWT_SECRET, { expiresIn: "1h" });
const SUPER = () => tok("a1", "SUPER_ADMIN");
const STAFF = () => tok("a2", "STAFF");
const SPEC_A = () => tok("uA", "SPECIALIST");
const SPEC_B = () => tok("uB", "SPECIALIST");
const C1 = () => tok("c1", "CLIENT");
const C2 = () => tok("c2", "CLIENT");
const DAY = 86400e3, HOUR = 3600e3;
const clinicDay = (n) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date(Date.now() + n * DAY));
async function waitFor(cond, ms = 2000) { const end = Date.now() + ms; while (Date.now() < end) { if (cond()) return true; await new Promise((r) => setTimeout(r, 20)); } return cond(); }

const FORM = {
  intro: "Please tell us about your health.",
  questions: [
    { prompt: "Do you have any allergies?", type: "TEXT", required: true },
    { prompt: "Are you pregnant or breastfeeding?", type: "CHOICE", choices: ["Yes", "No"], required: true },
    { prompt: "Which areas concern you?", type: "CHOICE", choices: ["Face", "Neck", "Hands"], allowMultiple: true, required: false },
    { prompt: "Anything else?", type: "TEXT", longText: true, required: false },
  ],
};

function reset() {
  for (const k of Object.keys(db)) db[k].length = 0;
  db.member.push(
    { id: "c1", firstName: "Amina", lastName: "Otieno", email: "amina@example.test", mobile: "555-0101", passwordHash: "H", loyaltyPoints: 0 },
    { id: "c2", firstName: "Ben", lastName: "Kamau", email: "ben@example.test", mobile: "555-0102", passwordHash: "H", loyaltyPoints: 0 },
  );
  db.treatment.push(
    { id: "t1", name: "Hydrafacial", durationValue: 60, durationUnit: "MINUTES", costUsd: 120 },
    { id: "t2", name: "Massage", durationValue: 60, durationUnit: "MINUTES", costUsd: 90 },
    { id: "t3", name: "Peel", durationValue: 30, durationUnit: "MINUTES", costUsd: 80 },
  );
  db.specialist.push({ id: "sA", name: "Dr Alpha", photoUrl: "/a.png", email: "alpha@example.test" }, { id: "sB", name: "Dr Beta", photoUrl: "/b.png", email: "beta@example.test" });
  db.adminUser.push(
    { id: "a1", name: "Admin", email: "admin@example.test", role: "SUPER_ADMIN", passwordHash: "x" },
    { id: "a2", name: "Staff One", email: "staff@example.test", role: "STAFF", passwordHash: "x" },
    { id: "uA", name: "Dr Alpha", email: "alpha@example.test", role: "SPECIALIST", specialistId: "sA", passwordHash: "x" },
    { id: "uB", name: "Dr Beta", email: "beta@example.test", role: "SPECIALIST", specialistId: "sB", passwordHash: "x" },
  );
}
async function setForm(treatmentId, form = FORM) {
  const r = await call("PUT", `/api/pretreatment/treatments/${treatmentId}/form`, { token: SUPER(), body: form });
  assert.equal(r.status, 200, r.text);
  return r.json;
}
const qid = (form, text) => form.questions.find((q) => q.prompt === text).id;
function answersFor(form, over = {}) {
  return {
    [qid(form, "Do you have any allergies?")]: `Latex ${MARK}`,
    [qid(form, "Are you pregnant or breastfeeding?")]: "No",
    [qid(form, "Which areas concern you?")]: ["Face", "Hands"],
    [qid(form, "Anything else?")]: `Nothing ${MARK}`,
    ...over,
  };
}
async function book(token, treatmentId, questionnaire, days = 7) {
  return call("POST", "/api/bookings", { token, body: { treatmentId, requestedDate: clinicDay(days), requestedTime: "11:00", notificationChannel: "email", notes: "booking note", questionnaire } });
}
// A booking row assigned to a specialist, with answers, created directly.
async function seedAnswered(form, { id = "bk", memberId = "c1", specialistId = "sA", treatmentId = "t1", status = "CONFIRMED", when = new Date(Date.now() + 5 * DAY) } = {}) {
  db.booking.push({ id, memberId, guestName: "X", guestEmail: "x@example.test", guestPhone: "1", treatmentId, specialistId, requestedDatetime: when, status, notificationChannel: "email", createdAt: new Date(), rescheduleCount: 0 });
  await Q.createAnswers(fake, id, form, answersFor(form), new Date());
}

// ---------- form builder ----------

test("form builder is Super Admin only; Staff, specialists, clients and visitors are refused", async () => {
  reset();
  const body = FORM;
  for (const [m, p, b] of [["GET", "/api/pretreatment/treatments/t1/form"], ["PUT", "/api/pretreatment/treatments/t1/form", body], ["POST", "/api/pretreatment/treatments/t1/copy-from/t2", {}], ["GET", "/api/pretreatment/settings"], ["PUT", "/api/pretreatment/settings", { privacyNote: "x" }], ["GET", "/api/pretreatment/access-log"]]) {
    assert.equal((await call(m, p, { body: b })).status, 401, `${m} ${p} anon`);
    for (const t of [STAFF(), SPEC_A(), C1()]) assert.equal((await call(m, p, { token: t, body: b })).status, 403, `${m} ${p}`);
  }
  assert.equal(db.preTreatmentQuestion.length, 0);
  const ok = await setForm("t1");
  assert.equal(ok.intro, "Please tell us about your health.");
  assert.equal(ok.questions.length, 4);
  assert.deepEqual(ok.questions.map((q) => q.prompt), FORM.questions.map((q) => q.prompt)); // order kept
  assert.equal(ok.questions[2].allowMultiple, true);
  assert.deepEqual(ok.questions[1].choices, ["Yes", "No"]);
  assert.equal((await call("GET", "/api/pretreatment/treatments/nope/form", { token: SUPER() })).status, 404);
});

test("form builder validates input, reorders, removes, and an empty list means no form", async () => {
  reset();
  const put = (b) => call("PUT", "/api/pretreatment/treatments/t1/form", { token: SUPER(), body: b });
  const bad = [
    { questions: [{ prompt: "", type: "TEXT" }] },
    { questions: [{ prompt: "Q", type: "NOPE" }] },
    { questions: [{ prompt: "Q", type: "CHOICE", choices: ["Only one"] }] },
    { questions: [{ prompt: "Q", type: "CHOICE", choices: ["Same", "same"] }] },
    { questions: [{ prompt: "Q".repeat(401), type: "TEXT" }] },
    { questions: Array.from({ length: 51 }, () => ({ prompt: "Q", type: "TEXT" })) },
    { intro: "x".repeat(2001), questions: [] },
    { questions: "not a list" },
  ];
  for (const b of bad) assert.equal((await put(b)).status, 400);
  assert.equal(db.preTreatmentQuestion.length, 0);

  const first = await put({ questions: [{ prompt: "One", type: "TEXT" }, { prompt: "Two", type: "TEXT", required: true }, { prompt: "Three", type: "TEXT" }] });
  assert.deepEqual(first.json.questions.map((q) => q.prompt), ["One", "Two", "Three"]);
  const reordered = await put({ questions: [{ prompt: "Three", type: "TEXT" }, { prompt: "One", type: "TEXT" }] }); // reorder + remove
  assert.deepEqual(reordered.json.questions.map((q) => q.prompt), ["Three", "One"]);
  const none = await put({ questions: [] });
  assert.equal(none.json.questions.length, 0);
  assert.equal((await call("GET", "/api/account/forms/t1", { token: C1() })).json.questions.length, 0); // no form for the booking flow
});

test("copy a form to another treatment", async () => {
  reset();
  await setForm("t1");
  assert.equal((await call("POST", "/api/pretreatment/treatments/t1/copy-from/t1", { token: SUPER() })).status, 400);
  assert.equal((await call("POST", "/api/pretreatment/treatments/t2/copy-from/nope", { token: SUPER() })).status, 404);
  const r = await call("POST", "/api/pretreatment/treatments/t2/copy-from/t1", { token: SUPER() });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.questions.map((q) => q.prompt), FORM.questions.map((q) => q.prompt));
  assert.equal(r.json.intro, FORM.intro);
  assert.notEqual(r.json.questions[0].id, (await call("GET", "/api/pretreatment/treatments/t1/form", { token: SUPER() })).json.questions[0].id); // independent copies
  await setForm("t2", { questions: [{ prompt: "Only", type: "TEXT" }] });
  assert.equal((await call("GET", "/api/pretreatment/treatments/t1/form", { token: SUPER() })).json.questions.length, 4); // the source is untouched
});

test("privacy note is editable in settings with a sensible default; consent wording is fixed", async () => {
  reset();
  await setForm("t1");
  const f1 = await call("GET", "/api/account/forms/t1", { token: C1() });
  assert.equal(f1.json.privacyNote, "Your answers are only seen by the clinic team involved in your care.");
  assert.equal(f1.json.consentText, "I confirm these answers are accurate to the best of my knowledge.");
  assert.equal((await call("PUT", "/api/pretreatment/settings", { token: SUPER(), body: { privacyNote: "x".repeat(601) } })).status, 400);
  assert.equal((await call("PUT", "/api/pretreatment/settings", { token: SUPER(), body: { privacyNote: "Only your specialist sees this." } })).status, 200);
  assert.equal((await call("GET", "/api/account/forms/t1", { token: C1() })).json.privacyNote, "Only your specialist sees this.");
  await call("PUT", "/api/pretreatment/settings", { token: SUPER(), body: { privacyNote: "  " } });
  assert.match((await call("GET", "/api/account/forms/t1", { token: C1() })).json.privacyNote, /clinic team involved in your care/);
  assert.equal((await call("GET", "/api/account/forms/t1")).status, 401);
  assert.equal((await call("GET", "/api/account/forms/t1", { token: STAFF() })).status, 403);
  assert.equal((await call("GET", "/api/account/forms/nope", { token: C1() })).status, 404);
});

test("the public treatment endpoints never show the questionnaire intro or questions", async () => {
  reset();
  const form = await setForm("t1");
  db.treatment.forEach((t) => { t.isPublished = true; t.images = "[]"; });
  const list = await call("GET", "/api/treatments");
  const one = await call("GET", "/api/treatments/t1");
  for (const r of [list, one]) {
    assert.equal(r.status, 200);
    for (const leak of ["formIntro", FORM.intro, "allergies", "formQuestions", form.questions[0].id]) assert.ok(!r.text.includes(leak), `public treatment response leaked ${leak}`);
  }
  assert.equal(one.json.name, "Hydrafacial"); // the normal fields are still there
  const adminList = await call("GET", "/api/treatments/admin/all", { token: SUPER() });
  assert.equal(adminList.status, 200); // the admin list is unchanged
});

// ---------- client side: intake validation ----------

test("booking intake: required answers and consent are validated on the server, with no answer echoed or logged", async () => {
  reset();
  const form = await setForm("t1");
  const a = answersFor(form);
  const reqQ = qid(form, "Do you have any allergies?");

  const missing = await book(C1(), "t1", { answers: { ...a, [reqQ]: "   " }, consent: true });
  assert.equal(missing.status, 400); assert.equal(missing.json.code, "QUESTIONNAIRE");
  assert.deepEqual(missing.json.problems, [{ id: reqQ, reason: "required" }]);
  assert.ok(!missing.text.includes(MARK)); // ids only, never answer text
  assert.equal((await book(C1(), "t1", undefined)).status, 400); // a form exists: it must be sent
  assert.equal((await book(C1(), "t1", { answers: a })).status, 400); // no consent
  assert.equal((await book(C1(), "t1", { answers: a, consent: "yes" })).status, 400); // consent must be exactly true
  const badChoice = await book(C1(), "t1", { answers: answersFor(form, { [qid(form, "Are you pregnant or breastfeeding?")]: "Maybe" }), consent: true });
  assert.equal(badChoice.status, 400); assert.equal(badChoice.json.problems[0].reason, "invalid");
  assert.equal((await book(C1(), "t1", { answers: answersFor(form, { [qid(form, "Are you pregnant or breastfeeding?")]: ["Yes", "No"] }), consent: true })).status, 400); // single choice
  assert.equal((await book(C1(), "t1", { answers: answersFor(form, { [qid(form, "Which areas concern you?")]: ["Face", "Knees"] }), consent: true })).status, 400);
  assert.equal((await book(C1(), "t1", { answers: answersFor(form, { [reqQ]: "x".repeat(501) }), consent: true })).status, 400); // short box limit
  assert.equal(db.booking.length, 0); // nothing was created by any refused request

  const ok = await book(C1(), "t1", { answers: { ...a, junk: "ignored" }, consent: true });
  assert.equal(ok.status, 201);
  assert.ok(!ok.text.includes(MARK));
  assert.equal(db.booking.length, 1);
  const row = db.bookingQuestionnaire[0];
  assert.equal(row.bookingId, db.booking[0].id);
  assert.equal(row.consentText, Q.CONSENT_TEXT);
  const stored = JSON.parse(row.answers);
  assert.equal(stored[reqQ], `Latex ${MARK}`);
  assert.deepEqual(stored[qid(form, "Which areas concern you?")], ["Face", "Hands"]);
  assert.ok(!("junk" in stored));
  assert.equal(JSON.parse(row.formSnapshot).questions.length, 4);
});

test("a treatment with no form skips the step; optional questions can stay empty", async () => {
  reset();
  const none = await book(C1(), "t2", undefined);
  assert.equal(none.status, 201);
  assert.equal(db.bookingQuestionnaire.length, 0);
  const form = await setForm("t1");
  const onlyRequired = { [qid(form, "Do you have any allergies?")]: "None", [qid(form, "Are you pregnant or breastfeeding?")]: "No" };
  assert.equal((await book(C1(), "t1", { answers: onlyRequired, consent: true })).status, 201);
  assert.deepEqual(Object.keys(JSON.parse(db.bookingQuestionnaire[0].answers)).sort(), Object.keys(onlyRequired).sort());
});

test("a database failure while saving answers is a generic error and the answers are not logged", async () => {
  reset();
  const form = await setForm("t1");
  const original = fake.bookingQuestionnaire.create;
  fake.bookingQuestionnaire.create = async ({ data }) => { // like Prisma: the message carries the arguments
    const e = new Error("Invalid `prisma.bookingQuestionnaire.create()` invocation: " + JSON.stringify(data));
    e.name = "PrismaClientKnownRequestError"; e.code = "P2000"; throw e;
  };
  try {
    const r = await book(C1(), "t1", { answers: answersFor(form), consent: true });
    assert.equal(r.status, 500);
    assert.equal(r.json.error, "We could not save your request. Please try again.");
    assert.ok(!r.text.includes(MARK));
    assert.equal(db.booking.length, 0); // the booking and its answers are saved together or not at all
  } finally { fake.bookingQuestionnaire.create = original; }
  assert.ok(!printed.join("\n").includes(MARK));
  assert.ok(printed.some((l) => /PrismaClientKnownRequestError P2000 \(details withheld\)/.test(l)));
});

// ---------- snapshots ----------

test("editing a form later does not change answers already given", async () => {
  reset();
  const form = await setForm("t1");
  const r = await book(C1(), "t1", { answers: answersFor(form), consent: true });
  assert.equal(r.status, 201);
  const bookingId = db.booking[0].id;
  db.booking[0].specialistId = "sA"; db.booking[0].status = "CONFIRMED";

  // The admin reworks the form: new wording, a removed question, a new required question.
  const edited = await setForm("t1", { intro: "NEW INTRO", questions: [
    { prompt: "Do you have any known allergies or sensitivities?", type: "TEXT", required: true },
    { prompt: "Any recent surgery?", type: "TEXT", required: true },
  ] });
  assert.equal(edited.questions.length, 2);

  const asSuper = await call("GET", `/api/pretreatment/bookings/${bookingId}`, { token: SUPER() });
  assert.equal(asSuper.json.questionnaire.form.questions.length, 4);
  assert.equal(asSuper.json.questionnaire.form.questions[0].prompt, "Do you have any allergies?"); // the old wording
  assert.equal(asSuper.json.questionnaire.form.intro, "Please tell us about your health.");
  assert.equal(asSuper.json.questionnaire.answers[form.questions[0].id], `Latex ${MARK}`);
  const asClient = await call("GET", `/api/account/bookings/${bookingId}/questionnaire`, { token: C1() });
  assert.equal(asClient.json.form.questions.length, 4);
  // The client updates against the questions as they were answered: the new required question is not forced on them.
  const upd = await call("PUT", `/api/account/bookings/${bookingId}/questionnaire`, { token: C1(), body: { answers: answersFor(form, { [form.questions[0].id]: `Updated ${MARK}` }), consent: true } });
  assert.equal(upd.status, 200);
  // A booking made after the edit gets the new form.
  const next = await book(C2(), "t1", { answers: { [edited.questions[0].id]: "None", [edited.questions[1].id]: "None" }, consent: true }, 9);
  assert.equal(next.status, 201);
  assert.equal(JSON.parse(db.bookingQuestionnaire[1].formSnapshot).questions[1].prompt, "Any recent surgery?");
  assert.equal(JSON.parse(db.bookingQuestionnaire[0].formSnapshot).questions[1].prompt, "Are you pregnant or breastfeeding?");
});

// ---------- client: view and update ----------

test("a client reads and edits only their own answers, until the appointment is complete", async () => {
  reset();
  const form = await setForm("t1");
  await seedAnswered(form, { id: "mine", memberId: "c1" });
  await seedAnswered(form, { id: "theirs", memberId: "c2" });
  const get = await call("GET", "/api/account/bookings/mine/questionnaire", { token: C1() });
  assert.equal(get.status, 200); assert.equal(get.json.status, "COMPLETED"); assert.equal(get.json.canEdit, true);
  assert.equal(get.json.answers[form.questions[0].id], `Latex ${MARK}`);
  assert.equal((await call("GET", "/api/account/bookings/theirs/questionnaire", { token: C1() })).status, 404);
  assert.equal((await call("PUT", "/api/account/bookings/theirs/questionnaire", { token: C1(), body: { answers: answersFor(form), consent: true } })).status, 404);
  assert.equal((await call("GET", "/api/account/bookings/mine/questionnaire", { token: SPEC_A() })).status, 403);
  assert.equal(db.questionnaireAccessLog.length, 0); // a client reading their own answers is not an access by someone else

  const body = (over, consent = true) => ({ answers: answersFor(form, over), consent });
  assert.equal((await call("PUT", "/api/account/bookings/mine/questionnaire", { token: C1(), body: body({}, false) })).status, 400);
  assert.equal((await call("PUT", "/api/account/bookings/mine/questionnaire", { token: C1(), body: body({ [form.questions[0].id]: "" }) })).status, 400);
  const ok = await call("PUT", "/api/account/bookings/mine/questionnaire", { token: C1(), body: body({ [form.questions[1].id]: "Yes" }) });
  assert.equal(ok.status, 200);
  const row = db.bookingQuestionnaire.find((r) => r.bookingId === "mine");
  assert.equal(JSON.parse(row.answers)[form.questions[1].id], "Yes");
  assert.ok(row.lastUpdatedAt); // "updated" time is recorded
  assert.equal(db.bookingQuestionnaire.find((r) => r.bookingId === "theirs").lastUpdatedAt, undefined);

  db.booking.find((b) => b.id === "mine").status = "COMPLETED";
  const late = await call("PUT", "/api/account/bookings/mine/questionnaire", { token: C1(), body: body({}) });
  assert.equal(late.status, 409);
  assert.equal((await call("GET", "/api/account/bookings/mine/questionnaire", { token: C1() })).json.canEdit, false);
  assert.equal(JSON.parse(db.bookingQuestionnaire.find((r) => r.bookingId === "mine").answers)[form.questions[1].id], "Yes"); // kept after completion
  db.booking.find((b) => b.id === "theirs").status = "DECLINED";
  assert.equal((await call("PUT", "/api/account/bookings/theirs/questionnaire", { token: C2(), body: body({}) })).status, 409);
});

test("a booking with a form but no answers shows Questionnaire pending, then completed", async () => {
  reset();
  const form = await setForm("t1");
  db.booking.push({ id: "p1", memberId: "c1", treatmentId: "t1", specialistId: null, requestedDatetime: new Date(Date.now() + 3 * DAY), status: "PENDING", createdAt: new Date(), rescheduleCount: 0 });
  db.booking.push({ id: "p2", memberId: "c1", treatmentId: "t2", specialistId: null, requestedDatetime: new Date(Date.now() + 4 * DAY), status: "PENDING", createdAt: new Date(), rescheduleCount: 0 });
  let me = await call("GET", "/api/account/me", { token: C1() });
  const by = () => Object.fromEntries(me.json.bookings.map((b) => [b.id, b]));
  assert.equal(by().p1.questionnaire, "PENDING");
  assert.equal(by().p1.canEditQuestionnaire, true);
  assert.equal(by().p2.questionnaire, null);
  const pend = await call("GET", "/api/account/bookings/p1/questionnaire", { token: C1() });
  assert.equal(pend.json.status, "PENDING"); assert.equal(pend.json.form.questions.length, 4);
  assert.equal((await call("PUT", "/api/account/bookings/p1/questionnaire", { token: C1(), body: { answers: answersFor(form), consent: true } })).status, 200);
  me = await call("GET", "/api/account/me", { token: C1() });
  assert.equal(by().p1.questionnaire, "COMPLETED");
  assert.ok(!me.text.includes(MARK)); // My Account lists carry a status, never answers
  assert.equal((await call("PUT", "/api/account/bookings/p2/questionnaire", { token: C1(), body: { answers: {}, consent: true } })).status, 400); // no form on that treatment
});

test("rescheduling a booking keeps its answers", async () => {
  reset();
  const form = await setForm("t1");
  await seedAnswered(form, { id: "rs", specialistId: null });
  const before = JSON.stringify(db.bookingQuestionnaire[0]);
  const r = await call("POST", "/api/account/bookings/rs/reschedule", { token: C1(), body: { date: clinicDay(12), time: "10:00" } });
  assert.equal(r.status, 200);
  assert.equal(db.bookingQuestionnaire.length, 1);
  assert.equal(JSON.stringify(db.bookingQuestionnaire[0]), before);
  assert.equal((await call("GET", "/api/account/bookings/rs/questionnaire", { token: C1() })).json.answers[form.questions[0].id], `Latex ${MARK}`);
});

// ---------- access and isolation ----------

test("role isolation: only the Super Admin and the assigned specialist read answers; Staff get a status only", async () => {
  reset();
  const form = await setForm("t1");
  await seedAnswered(form, { id: "bkA", specialistId: "sA" });
  await seedAnswered(form, { id: "bkB", specialistId: "sB", memberId: "c2" });

  const a = await call("GET", "/api/specialist-portal/bookings/bkA/questionnaire", { token: SPEC_A() });
  assert.equal(a.status, 200);
  assert.equal(a.json.status, "COMPLETED");
  assert.equal(a.json.questionnaire.answers[form.questions[0].id], `Latex ${MARK}`);
  assert.equal(a.json.booking.clientName, "Amina Otieno");
  // Specialist B cannot read specialist A's booking: a 404, exactly as if it did not exist, and it is not logged as an access.
  const logsBefore = db.questionnaireAccessLog.length;
  const cross = await call("GET", "/api/specialist-portal/bookings/bkA/questionnaire", { token: SPEC_B() });
  assert.equal(cross.status, 404);
  assert.ok(!cross.text.includes(MARK));
  assert.equal(db.questionnaireAccessLog.length, logsBefore);
  assert.equal((await call("GET", "/api/specialist-portal/bookings/nope/questionnaire", { token: SPEC_A() })).status, 404);
  assert.equal((await call("GET", "/api/specialist-portal/bookings/bkA/questionnaire", { token: STAFF() })).status, 403);
  assert.equal((await call("GET", "/api/specialist-portal/bookings/bkA/questionnaire", { token: C1() })).status, 403);
  assert.equal((await call("GET", "/api/specialist-portal/bookings/bkA/questionnaire")).status, 401);

  assert.equal((await call("GET", "/api/pretreatment/bookings/bkA", { token: SUPER() })).status, 200);
  for (const [t, label] of [[STAFF(), "staff"], [SPEC_A(), "specialist"], [C1(), "client"]]) {
    const r = await call("GET", "/api/pretreatment/bookings/bkA", { token: t });
    assert.equal(r.status, 403, label); assert.ok(!r.text.includes(MARK));
  }
  assert.equal((await call("GET", "/api/pretreatment/bookings/nope", { token: SUPER() })).status, 404);
  assert.equal((await call("GET", "/api/account/bookings/bkA/questionnaire", { token: C2() })).status, 404);

  // Staff see the status in the queue and Sessions, but never an answer.
  db.booking.find((b) => b.id === "bkA").status = "PENDING";
  const queue = await call("GET", "/api/bookings/pending", { token: STAFF() });
  assert.equal(queue.json.find((b) => b.id === "bkA").formStatus, "COMPLETED");
  assert.ok(!queue.text.includes(MARK));
  const all = await call("GET", "/api/bookings", { token: STAFF() });
  assert.ok(!all.text.includes(MARK));
  const sessions = await call("GET", "/api/sessions", { token: STAFF() });
  assert.equal(sessions.json.items.find((s) => s.id === "bkA").formStatus, "COMPLETED");
  assert.ok(!sessions.text.includes(MARK));
  const detail = await call("GET", "/api/sessions/bkA", { token: STAFF() });
  assert.equal(detail.json.formStatus, "COMPLETED");
  assert.ok(!detail.text.includes(MARK) && !detail.text.includes("Latex"));
});

test("answers are never in a list, a schedule, a booking detail or a client list", async () => {
  reset();
  const form = await setForm("t1");
  await seedAnswered(form, { id: "bkA", specialistId: "sA" });
  const t = SPEC_A();
  const sched = await call("GET", "/api/specialist-portal/schedule", { token: t });
  const detail = await call("GET", "/api/specialist-portal/bookings/bkA", { token: t });
  const clients = await call("GET", "/api/specialist-portal/clients", { token: t });
  const sess = await call("GET", "/api/specialist-portal/sessions", { token: t });
  const sessOne = await call("GET", "/api/specialist-portal/sessions/bkA", { token: t });
  const adminSess = await call("GET", "/api/sessions", { token: SUPER() });
  const adminSessOne = await call("GET", "/api/sessions/bkA", { token: SUPER() });
  const me = await call("GET", "/api/account/me", { token: C1() });
  for (const r of [sched, detail, clients, sess, sessOne, adminSess, adminSessOne, me]) {
    assert.equal(r.status, 200);
    assert.ok(!r.text.includes(MARK) && !r.text.includes("Latex") && !r.text.includes("answers"), "an answer leaked into a list or detail");
  }
  assert.equal(detail.json.formStatus, "COMPLETED");
  assert.equal(sessOne.json.formStatus, "COMPLETED");
});

test("access log: views and prints are recorded for the Super Admin and specialists, and shown to the Super Admin only", async () => {
  reset();
  const form = await setForm("t1");
  await seedAnswered(form, { id: "bkA", specialistId: "sA" });
  await call("GET", "/api/specialist-portal/bookings/bkA/questionnaire", { token: SPEC_A() });
  await call("GET", "/api/specialist-portal/bookings/bkA/questionnaire?for=print", { token: SPEC_A() });
  await call("GET", "/api/pretreatment/bookings/bkA", { token: SUPER() });
  await call("GET", "/api/pretreatment/bookings/bkA?for=print", { token: SUPER() });
  const rows = db.questionnaireAccessLog;
  assert.deepEqual(rows.map((r) => [r.actorRole, r.actorId, r.action]), [["SPECIALIST", "uA", "VIEW"], ["SPECIALIST", "uA", "PRINT"], ["SUPER_ADMIN", "a1", "VIEW"], ["SUPER_ADMIN", "a1", "PRINT"]]);
  assert.ok(rows.every((r) => r.bookingId === "bkA" && r.createdAt));
  assert.ok(!JSON.stringify(rows).includes(MARK));

  const log = await call("GET", "/api/pretreatment/access-log", { token: SUPER() });
  assert.equal(log.status, 200); assert.equal(log.json.total, 4);
  const first = log.json.items.find((i) => i.actorName === "Dr Alpha" && i.action === "VIEW");
  assert.equal(first.clientName, "Amina Otieno"); assert.equal(first.treatment, "Hydrafacial"); assert.equal(first.actorRole, "SPECIALIST");
  assert.ok(!log.text.includes(MARK) && !log.text.includes("Latex"));
  assert.equal((await call("GET", "/api/pretreatment/access-log?action=PRINT", { token: SUPER() })).json.total, 2);
  assert.equal((await call("GET", "/api/pretreatment/access-log?pageSize=1&page=3", { token: SUPER() })).json.items.length, 1);
  for (const t of [STAFF(), SPEC_A(), C1()]) assert.equal((await call("GET", "/api/pretreatment/access-log", { token: t })).status, 403);

  // A booking with no answers yet is not an "opening of answers" in the sense of there being any, but the read is still logged.
  db.booking.push({ id: "empty", memberId: "c1", treatmentId: "t1", specialistId: "sA", requestedDatetime: new Date(Date.now() + DAY), status: "CONFIRMED", createdAt: new Date(), rescheduleCount: 0 });
  const e = await call("GET", "/api/specialist-portal/bookings/empty/questionnaire", { token: SPEC_A() });
  assert.equal(e.json.status, "PENDING"); assert.equal(e.json.questionnaire, null);
});

// ---------- emails, logs, errors ----------

test("no answers in any email or in the email log (booking, confirmation, reschedule)", async () => {
  reset();
  const form = await setForm("t1");
  process.env.EMAIL_ENABLED = "true"; process.env.BREVO_API_KEY = "k"; process.env.MAIL_FROM_EMAIL = "from@example.test";
  const mails = [];
  global.fetch = async (url, opts) => {
    if (String(url).startsWith(base)) return realFetch(url, opts);
    mails.push(JSON.parse(opts.body)); return { ok: true, json: async () => ({ messageId: "m" }) };
  };
  try {
    const r = await book(C1(), "t1", { answers: answersFor(form), consent: true });
    assert.equal(r.status, 201);
    const id = db.booking[0].id;
    await call("PATCH", `/api/bookings/${id}/assign`, { token: STAFF(), body: { specialistId: "sA" } });
    assert.equal((await call("PATCH", `/api/bookings/${id}/confirm`, { token: STAFF(), body: { paymentOption: "PAY_LATER" } })).status, 200);
    assert.equal((await call("POST", `/api/bookings/${id}/reschedule`, { token: STAFF(), body: { date: clinicDay(14), time: "10:00" } })).status, 200);
    assert.ok(await waitFor(() => mails.length >= 5 && db.emailLog.some((l) => l.type === "RESCHEDULED")));
    await new Promise((r) => setTimeout(r, 150));
    assert.ok(mails.length >= 5);
    for (const m of mails) {
      const all = JSON.stringify(m);
      assert.ok(!all.includes(MARK) && !all.includes("Latex") && !all.includes("allerg"), "an answer reached an email");
    }
    assert.ok(!JSON.stringify(db.emailLog).includes(MARK));
    assert.ok(db.emailLog.length >= 5);
  } finally { global.fetch = realFetch; delete process.env.EMAIL_ENABLED; }
});

test("error logging withholds request data; a malformed JSON body is a plain 400", async () => {
  const prismaLike = Object.assign(new Error("Invalid invocation: " + MARK), { name: "PrismaClientValidationError" });
  assert.ok(!describeError(prismaLike).includes(MARK));
  const known = Object.assign(new Error(MARK), { name: "PrismaClientKnownRequestError", code: "P2002" });
  assert.equal(describeError(known), "PrismaClientKnownRequestError P2002 (details withheld)");
  const parse = Object.assign(new SyntaxError(`Unexpected token in {"a":"${MARK}"}`), { type: "entity.parse.failed" });
  assert.ok(!describeError(parse).includes(MARK));
  assert.match(describeError(new Error("plain")), /plain/);
  reset();
  const r = await call("POST", "/api/bookings", { token: C1(), raw: `{"questionnaire":{"answers":{"x":"${MARK}"` });
  assert.equal(r.status, 400);
  assert.ok(!r.text.includes(MARK));
});

test("answer validation rules (unit)", () => {
  const qs = [
    { id: "t", type: "TEXT", required: true, longText: false, choices: [] },
    { id: "l", type: "TEXT", required: false, longText: true, choices: [] },
    { id: "s", type: "CHOICE", required: true, allowMultiple: false, choices: ["a", "b"] },
    { id: "m", type: "CHOICE", required: false, allowMultiple: true, choices: ["a", "b", "c"] },
  ];
  assert.deepEqual(Q.validateAnswers(qs, { t: " hi ", s: "a" }).clean, { t: "hi", s: "a" });
  assert.deepEqual(Q.validateAnswers(qs, { t: "hi", s: ["a"], m: ["b", "c"] }).clean, { t: "hi", s: "a", m: ["b", "c"] });
  assert.deepEqual(Q.validateAnswers(qs, {}).problems, [{ id: "t", reason: "required" }, { id: "s", reason: "required" }]);
  assert.equal(Q.validateAnswers(qs, { t: "x".repeat(501), s: "a" }).problems[0].reason, "invalid");
  assert.equal(Q.validateAnswers(qs, { t: "x", l: "y".repeat(4000), s: "a" }).clean.l.length, 4000);
  assert.equal(Q.validateAnswers(qs, { t: "x", s: "a", m: ["a", "a"] }).problems[0].reason, "invalid"); // duplicates
  assert.equal(Q.validateAnswers(qs, { t: 5, s: "a" }).problems[0].reason, "invalid");
  assert.equal(Q.validateAnswers(qs, null).problems.length, 2);
  assert.equal(Q.checkSubmission(qs, { answers: { t: "x", s: "a" }, consent: false }).error.includes("tick"), true);
});

// Last: nothing the app printed during this whole file contains an answer.
test("no answer text was ever printed to the console during these tests", () => {
  assert.ok(printed.length >= 0);
  assert.ok(!printed.join("\n").includes(MARK), "an answer reached the console");
});
