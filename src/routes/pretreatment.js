// Pre-treatment questionnaires, admin side.
//   Form builder, copy and privacy note: Super Admin only (same as other treatment edits).
//   Answers: Super Admin only (Staff get a status elsewhere, never answers).
//   Access log: Super Admin only.
// Answers are returned only by GET /bookings/:id and are logged on every read.
const express = require("express");
const prisma = require("../lib/prisma");
const { requireAuth, requireRole } = require("../middleware/auth");
const q = require("../lib/questionnaire");
const { describeError } = require("../lib/safeLog");

const router = express.Router();
const SUPER = [requireAuth, requireRole("SUPER_ADMIN")];

// GET /api/pretreatment/treatments/:id/form
router.get("/treatments/:id/form", ...SUPER, async (req, res) => {
  const form = await q.loadForm(req.params.id);
  if (!form) return res.status(404).json({ error: "We could not find that treatment." });
  res.json(form);
});

// PUT /api/pretreatment/treatments/:id/form { intro, questions: [...] } — replaces the whole form.
// Editing a form never changes answers already given: those keep their own snapshot.
router.put("/treatments/:id/form", ...SUPER, async (req, res) => {
  const treatment = await prisma.treatment.findUnique({ where: { id: req.params.id }, select: { id: true } });
  if (!treatment) return res.status(404).json({ error: "We could not find that treatment." });
  const parsed = q.parseFormInput(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  await q.saveForm(treatment.id, parsed);
  res.json(await q.loadForm(treatment.id));
});

// POST /api/pretreatment/treatments/:id/copy-from/:sourceId — many treatments share the same questions.
router.post("/treatments/:id/copy-from/:sourceId", ...SUPER, async (req, res) => {
  if (req.params.id === req.params.sourceId) return res.status(400).json({ error: "Choose a different treatment to copy from." });
  const [target, source] = await Promise.all([q.loadForm(req.params.id), q.loadForm(req.params.sourceId)]);
  if (!target || !source) return res.status(404).json({ error: "We could not find that treatment." });
  const parsed = q.parseFormInput({
    intro: source.intro,
    questions: source.questions.map((x) => ({ prompt: x.prompt, type: x.type, longText: x.longText, choices: x.choices, allowMultiple: x.allowMultiple, required: x.required })),
  });
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  await q.saveForm(req.params.id, parsed);
  res.json(await q.loadForm(req.params.id));
});

// GET/PUT /api/pretreatment/settings — the privacy note under the client's questionnaire.
router.get("/settings", ...SUPER, async (req, res) => {
  res.json({ privacyNote: await q.getPrivacyNote(), defaultPrivacyNote: q.DEFAULT_PRIVACY_NOTE, consentText: q.CONSENT_TEXT });
});
router.put("/settings", ...SUPER, async (req, res) => {
  const v = req.body && req.body.privacyNote;
  if (typeof v !== "string" || v.trim().length > q.LIMITS.note) {
    return res.status(400).json({ error: `The privacy note can be up to ${q.LIMITS.note} characters.` });
  }
  if (!v.trim()) await prisma.setting.deleteMany({ where: { key: q.PRIVACY_KEY } }); // back to the default wording
  else await prisma.setting.upsert({ where: { key: q.PRIVACY_KEY }, update: { value: v.trim() }, create: { key: q.PRIVACY_KEY, value: v.trim() } });
  res.json({ privacyNote: await q.getPrivacyNote() });
});

// GET /api/pretreatment/bookings/:id[?for=print] — one booking's answers. Logged as VIEW (or PRINT).
router.get("/bookings/:id", ...SUPER, async (req, res) => {
  try {
    const r = await q.readForStaffRole(req.params.id, { role: "SUPER_ADMIN", id: req.user.sub }, {}, req.query.for === "print" ? "PRINT" : "VIEW");
    if (r.error) return res.status(404).json({ error: "We could not find that booking." });
    res.json(r);
  } catch (err) {
    console.error("[questionnaire] read failed:", describeError(err));
    res.status(500).json({ error: "We could not load the questionnaire. Please try again." });
  }
});

// GET /api/pretreatment/access-log?page=&pageSize=&bookingId=&action= — who opened which answers, and when.
router.get("/access-log", ...SUPER, async (req, res) => {
  const where = {};
  if (typeof req.query.bookingId === "string" && req.query.bookingId) where.bookingId = req.query.bookingId;
  if (req.query.action === "VIEW" || req.query.action === "PRINT") where.action = req.query.action;
  const pageSize = Math.min(Math.max(parseInt(req.query.pageSize, 10) || 25, 1), 100);
  const total = await prisma.questionnaireAccessLog.count({ where });
  const pages = Math.max(Math.ceil(total / pageSize), 1);
  const page = Math.min(Math.max(parseInt(req.query.page, 10) || 1, 1), pages);
  const rows = await prisma.questionnaireAccessLog.findMany({
    where, orderBy: { createdAt: "desc" }, skip: (page - 1) * pageSize, take: pageSize,
  });
  const [bookings, admins] = await Promise.all([
    prisma.booking.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.bookingId))] } },
      include: { treatment: true, member: { select: { firstName: true, lastName: true } } },
    }),
    prisma.adminUser.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.actorId).filter(Boolean))] } }, select: { id: true, name: true } }),
  ]);
  const bk = new Map(bookings.map((b) => [b.id, b]));
  const ad = new Map(admins.map((a) => [a.id, a.name]));
  res.json({
    page, pageSize, total, pages,
    items: rows.map((r) => {
      const b = bk.get(r.bookingId);
      return {
        id: r.id, at: r.createdAt, action: r.action, actorRole: r.actorRole, actorName: ad.get(r.actorId) || null,
        bookingId: r.bookingId,
        clientName: b && b.member ? `${b.member.firstName} ${b.member.lastName}`.trim() : null,
        treatment: b && b.treatment ? b.treatment.name : null,
        appointment: b ? b.requestedDatetime : null,
      };
    }),
  });
});

module.exports = router;
