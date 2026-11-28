// Pre-treatment questionnaires. THIS HOLDS HEALTH DATA. Rules enforced here and in the routes:
//  - answers are returned only by single-booking endpoints, to the owning client, the
//    assigned specialist or the Super Admin, never in lists, emails, logs or errors;
//  - every read by a specialist or the Super Admin is written to QuestionnaireAccessLog;
//  - nothing in this file prints answer values. Validation reports question ids only.
const prisma = require("./prisma");

const CONSENT_TEXT = "I confirm these answers are accurate to the best of my knowledge.";
const DEFAULT_PRIVACY_NOTE = "Your answers are only seen by the clinic team involved in your care.";
const PRIVACY_KEY = "questionnaire.privacyNote";
const L = { questions: 50, prompt: 400, intro: 2000, choices: 20, choice: 120, short: 500, long: 4000, note: 600 };

// ---------- form definition ----------

function publicQuestion(q) {
  return {
    id: q.id, prompt: q.prompt, type: q.type, longText: !!q.longText,
    choices: q.type === "CHOICE" ? parseChoices(q.choices) : [], allowMultiple: !!q.allowMultiple, required: !!q.required,
  };
}
function parseChoices(v) {
  if (Array.isArray(v)) return v;
  try { const a = JSON.parse(v || "[]"); return Array.isArray(a) ? a : []; } catch (e) { return []; }
}

// Checks what the admin sent. Returns { intro, questions } or { error }. Messages never echo input.
function parseFormInput(body) {
  const b = body || {};
  let intro = b.intro == null ? "" : b.intro;
  if (typeof intro !== "string") return { error: "The introduction must be text." };
  intro = intro.trim();
  if (intro.length > L.intro) return { error: `The introduction can be up to ${L.intro} characters.` };
  const list = b.questions == null ? [] : b.questions;
  if (!Array.isArray(list)) return { error: "Questions must be a list." };
  if (list.length > L.questions) return { error: `A form can have up to ${L.questions} questions.` };
  const questions = [];
  for (let i = 0; i < list.length; i++) {
    const q = list[i] || {};
    const n = i + 1;
    const prompt = typeof q.prompt === "string" ? q.prompt.trim() : "";
    if (!prompt) return { error: `Question ${n} needs some text.` };
    if (prompt.length > L.prompt) return { error: `Question ${n} is too long (up to ${L.prompt} characters).` };
    if (q.type !== "TEXT" && q.type !== "CHOICE") return { error: `Question ${n} needs a type.` };
    const out = { prompt, type: q.type, required: q.required === true, longText: false, allowMultiple: false, choices: null };
    if (q.type === "TEXT") {
      out.longText = q.longText === true;
    } else {
      const raw = Array.isArray(q.choices) ? q.choices : [];
      const seen = new Set(); const choices = [];
      for (const c of raw) {
        const t = typeof c === "string" ? c.trim() : "";
        if (!t) continue;
        if (t.length > L.choice) return { error: `A choice in question ${n} is too long (up to ${L.choice} characters).` };
        if (seen.has(t.toLowerCase())) return { error: `Question ${n} has the same choice twice.` };
        seen.add(t.toLowerCase()); choices.push(t);
      }
      if (choices.length < 2) return { error: `Question ${n} needs at least two choices.` };
      if (choices.length > L.choices) return { error: `Question ${n} can have up to ${L.choices} choices.` };
      out.choices = choices;
      out.allowMultiple = q.allowMultiple === true;
    }
    questions.push(out);
  }
  return { intro: intro || null, questions };
}

async function loadForm(treatmentId, db = prisma) {
  const [t, qs] = await Promise.all([
    db.treatment.findUnique({ where: { id: treatmentId }, select: { id: true, formIntro: true } }),
    db.preTreatmentQuestion.findMany({ where: { treatmentId }, orderBy: { position: "asc" } }),
  ]);
  if (!t) return null;
  return { intro: t.formIntro || null, questions: qs.map(publicQuestion) };
}

// Replaces a treatment's whole form (reorder, edit, remove are all just a new list).
async function saveForm(treatmentId, form) {
  return prisma.$transaction(async (tx) => {
    await tx.treatment.update({ where: { id: treatmentId }, data: { formIntro: form.intro } });
    await tx.preTreatmentQuestion.deleteMany({ where: { treatmentId } });
    for (let i = 0; i < form.questions.length; i++) {
      const q = form.questions[i];
      await tx.preTreatmentQuestion.create({
        data: {
          treatmentId, position: i, prompt: q.prompt, type: q.type, longText: q.longText,
          choices: q.choices ? JSON.stringify(q.choices) : null, allowMultiple: q.allowMultiple, required: q.required,
        },
      });
    }
  });
}

// ---------- answers ----------

// input: { [questionId]: string | string[] }. Returns { clean } or { problems: [{ id, reason }] }
// (reason: "required" | "invalid"). It never returns or logs the values themselves.
function validateAnswers(questions, input) {
  const src = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const clean = {}; const problems = [];
  for (const q of questions) {
    const v = src[q.id];
    if (q.type === "TEXT") {
      const max = q.longText ? L.long : L.short;
      if (v != null && typeof v !== "string") { problems.push({ id: q.id, reason: "invalid" }); continue; }
      const t = (v || "").trim();
      if (t.length > max) { problems.push({ id: q.id, reason: "invalid" }); continue; }
      if (!t) { if (q.required) problems.push({ id: q.id, reason: "required" }); continue; }
      clean[q.id] = t;
    } else {
      const arr = v == null || v === "" ? [] : Array.isArray(v) ? v : [v];
      if (arr.some((x) => typeof x !== "string") || new Set(arr).size !== arr.length) { problems.push({ id: q.id, reason: "invalid" }); continue; }
      if (arr.some((x) => !q.choices.includes(x)) || (!q.allowMultiple && arr.length > 1)) { problems.push({ id: q.id, reason: "invalid" }); continue; }
      if (!arr.length) { if (q.required) problems.push({ id: q.id, reason: "required" }); continue; }
      clean[q.id] = q.allowMultiple ? arr : arr[0];
    }
  }
  return problems.length ? { problems } : { clean };
}

// Full check of a submission at booking time or on update. submission: { answers, consent }.
// Returns { clean } or { error, problems }.
function checkSubmission(questions, submission) {
  const s = submission || {};
  const r = validateAnswers(questions, s.answers);
  if (r.problems) {
    const missing = r.problems.some((p) => p.reason === "required");
    return { error: missing ? "Please answer the required questions before continuing." : "Some answers are not valid. Please check them and try again.", problems: r.problems };
  }
  if (s.consent !== true) return { error: "Please tick the box to confirm your answers are accurate.", problems: [] };
  return { clean: r.clean };
}

const snapshotOf = (form) => JSON.stringify({ intro: form.intro || null, questions: form.questions });

// Stores a first submission. `db` may be a transaction client.
function createAnswers(db, bookingId, form, clean, now = new Date()) {
  return db.bookingQuestionnaire.create({
    data: { bookingId, formSnapshot: snapshotOf(form), answers: JSON.stringify(clean), consentText: CONSENT_TEXT, consentAt: now, submittedAt: now },
  });
}

// ---------- views ----------

function parseSnapshot(row) {
  try { const s = JSON.parse(row.formSnapshot); return { intro: s.intro || null, questions: Array.isArray(s.questions) ? s.questions : [] }; }
  catch (e) { return { intro: null, questions: [] }; }
}
function parseAnswers(row) {
  try { const a = JSON.parse(row.answers); return a && typeof a === "object" ? a : {}; } catch (e) { return {}; }
}

// Answers in the order of the questions as they were answered. Answer values only appear here.
function answersView(row) {
  return {
    form: parseSnapshot(row), answers: parseAnswers(row), consentText: row.consentText,
    consentAt: row.consentAt, submittedAt: row.submittedAt, updatedAt: row.lastUpdatedAt || null,
  };
}

// "COMPLETED" | "PENDING" | null (the treatment has no form), per booking id. Status only, no answers.
async function formStatuses(bookings) {
  const out = new Map();
  if (!bookings.length) return out;
  const treatmentIds = [...new Set(bookings.map((b) => b.treatmentId))];
  const [qs, answered] = await Promise.all([
    prisma.preTreatmentQuestion.findMany({ where: { treatmentId: { in: treatmentIds } }, select: { treatmentId: true } }),
    prisma.bookingQuestionnaire.findMany({ where: { bookingId: { in: bookings.map((b) => b.id) } }, select: { bookingId: true } }),
  ]);
  const withForm = new Set(qs.map((q) => q.treatmentId));
  const done = new Set(answered.map((a) => a.bookingId));
  for (const b of bookings) out.set(b.id, done.has(b.id) ? "COMPLETED" : withForm.has(b.treatmentId) ? "PENDING" : null);
  return out;
}

async function getPrivacyNote() {
  const row = await prisma.setting.findUnique({ where: { key: PRIVACY_KEY } });
  return row && row.value && row.value.trim() ? row.value : DEFAULT_PRIVACY_NOTE;
}

// ---------- access log ----------

// actor: { role, id }. action: VIEW | PRINT. Never throws into the caller's response path.
async function logAccess(bookingId, actor, action) {
  await prisma.questionnaireAccessLog.create({ data: { bookingId, actorRole: actor.role, actorId: actor.id || null, action } });
}

// Reads one booking's answers for an authorised reader and writes the access-log row.
// scope narrows the booking ({ specialistId } for a specialist); out of scope is NOT_FOUND.
async function readForStaffRole(bookingId, actor, scope, action = "VIEW") {
  const b = await prisma.booking.findFirst({
    where: { id: bookingId, ...scope },
    include: { treatment: true, member: { select: { firstName: true, lastName: true } } },
  });
  if (!b) return { error: "NOT_FOUND" };
  const row = await prisma.bookingQuestionnaire.findUnique({ where: { bookingId: b.id } });
  await logAccess(b.id, actor, action);
  const booking = {
    id: b.id,
    clientName: b.member ? `${b.member.firstName} ${b.member.lastName}`.trim() : b.guestName || "",
    treatment: b.treatment ? b.treatment.name : null,
    requestedDatetime: b.requestedDatetime,
    status: b.status,
  };
  if (!row) {
    const form = await loadForm(b.treatmentId);
    return { booking, status: form && form.questions.length ? "PENDING" : "NONE", questionnaire: null };
  }
  return { booking, status: "COMPLETED", questionnaire: answersView(row) };
}

module.exports = {
  CONSENT_TEXT, DEFAULT_PRIVACY_NOTE, PRIVACY_KEY, LIMITS: L,
  publicQuestion, parseFormInput, loadForm, saveForm, validateAnswers, checkSubmission, createAnswers,
  answersView, parseSnapshot, parseAnswers, snapshotOf, formStatuses, getPrivacyNote, logAccess, readForStaffRole,
};
