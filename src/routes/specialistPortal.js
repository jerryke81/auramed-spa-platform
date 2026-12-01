// Specialist portal API. Every route is behind requireSpecialist (role SPECIALIST,
// login active, initial password already changed) and is scoped to the specialist's own
// bookings with { specialistId: req.specialistId }. A booking that belongs to someone
// else is answered with 404, exactly as if it did not exist. Responses are built from
// whitelists: no payments, no other specialists' bookings, no admin data.
const express = require("express");
const prisma = require("../lib/prisma");
const { requireSpecialist } = require("../middleware/auth");
const { listSessions, getSession, clientNameOf, clientEmailOf, clientPhoneOf, treatmentView, include } = require("../lib/sessions");
const { completeBooking, rescheduleBooking, sendFailure } = require("../lib/bookingActions");
const { notifyRescheduled } = require("../lib/rescheduleNotify");
const { sendReviewRequest } = require("../lib/reviewRequest");
const { sendThankYou } = require("../lib/thankYou");
const questionnaire = require("../lib/questionnaire");
const { describeError } = require("../lib/safeLog");

const router = express.Router();
router.use(...requireSpecialist);

const VISIBLE_STATUSES = ["PENDING", "CONFIRMED", "COMPLETED"]; // declined and cancelled are not shown
const own = (req) => ({ specialistId: req.specialistId });

function scheduleRow(b, now) {
  const started = new Date(b.requestedDatetime) <= now;
  return {
    id: b.id,
    requestedDatetime: b.requestedDatetime,
    status: b.status,
    clientName: clientNameOf(b),
    treatment: treatmentView(b.treatment),
    completedAt: b.completedAt || null,
    canComplete: b.status === "CONFIRMED" && started,
    canReschedule: ["PENDING", "CONFIRMED"].includes(b.status) && !started && (b.rescheduleCount || 0) < 1,
    rescheduleCount: b.rescheduleCount || 0,
  };
}

// GET /api/specialist-portal/me
router.get("/me", async (req, res) => {
  const s = await prisma.specialist.findUnique({ where: { id: req.specialistId } });
  res.json({ name: s ? s.name : "", photoUrl: s ? s.photoUrl : null });
});

// GET /api/specialist-portal/schedule — upcoming first (soonest first), then past (latest first).
router.get("/schedule", async (req, res) => {
  const now = new Date();
  const rows = await prisma.booking.findMany({
    where: { specialistId: req.specialistId, status: { in: VISIBLE_STATUSES } },
    include, orderBy: { requestedDatetime: "asc" },
  });
  const upcoming = rows.filter((b) => new Date(b.requestedDatetime) > now && b.status !== "COMPLETED");
  const past = rows.filter((b) => !upcoming.includes(b)).reverse();
  res.json({ upcoming: upcoming.map((b) => scheduleRow(b, now)), past: past.slice(0, 200).map((b) => scheduleRow(b, now)) });
});

// GET /api/specialist-portal/bookings/:id
router.get("/bookings/:id", async (req, res) => {
  const now = new Date();
  const b = await prisma.booking.findFirst({ where: { id: req.params.id, ...own(req) }, include });
  if (!b) return res.status(404).json({ error: "We could not find that booking." });
  res.json({
    ...scheduleRow(b, now),
    client: { name: clientNameOf(b), phone: clientPhoneOf(b), email: clientEmailOf(b) },
    customerNotes: b.notes || null, // what the customer wrote when booking
    completionNotes: b.completionNotes || null,
    originalDatetime: b.originalDatetime || null,
    bookedAt: b.createdAt,
    formStatus: (await questionnaire.formStatuses([b])).get(b.id) || null, // status only; answers are a separate call
  });
});

// GET /api/specialist-portal/bookings/:id/questionnaire[?for=print] — the client's answers for THIS
// specialist's own booking only (another specialist's booking is a 404). Every call is logged.
router.get("/bookings/:id/questionnaire", async (req, res) => {
  try {
    const r = await questionnaire.readForStaffRole(req.params.id, { role: "SPECIALIST", id: req.adminUserId }, own(req), req.query.for === "print" ? "PRINT" : "VIEW");
    if (r.error) return res.status(404).json({ error: "We could not find that booking." });
    res.json(r);
  } catch (err) {
    console.error("[questionnaire] read failed:", describeError(err));
    res.status(500).json({ error: "We could not load the questionnaire. Please try again." });
  }
});

// GET /api/specialist-portal/clients — view only: clients who have bookings with THIS specialist.
router.get("/clients", async (req, res) => {
  const rows = await prisma.booking.findMany({
    where: { specialistId: req.specialistId, status: { in: VISIBLE_STATUSES } },
    include, orderBy: { requestedDatetime: "desc" },
  });
  const byClient = new Map();
  for (const b of rows) {
    const key = b.memberId || clientEmailOf(b);
    if (!byClient.has(key)) byClient.set(key, { name: clientNameOf(b), phone: clientPhoneOf(b), email: clientEmailOf(b), bookings: [] });
    byClient.get(key).bookings.push({
      id: b.id, requestedDatetime: b.requestedDatetime, status: b.status,
      treatment: b.treatment ? b.treatment.name : null, completedAt: b.completedAt || null,
    });
  }
  res.json([...byClient.values()].sort((a, b) => a.name.localeCompare(b.name)));
});

// GET /api/specialist-portal/sessions and /sessions/:id — their own sessions only.
router.get("/sessions", async (req, res) => {
  const { q, clientName, clientEmail, status, page, pageSize } = req.query;
  res.json(await listSessions({ scope: own(req), q, clientName, clientEmail, status, page, pageSize, hideCancelled: true }));
});
router.get("/sessions/:id", async (req, res) => {
  const s = await getSession(req.params.id, own(req));
  if (!s) return res.status(404).json({ error: "We could not find that session." });
  res.json(s);
});

// POST /api/specialist-portal/bookings/:id/complete { notes }
router.post("/bookings/:id/complete", async (req, res) => {
  const r = await completeBooking(req.params.id, { role: "SPECIALIST", id: req.adminUserId }, req.body && req.body.notes, own(req));
  if (sendFailure(res, r)) return;
  // Thank the client and ask for feedback. See bookings.js: neither ever blocks completing.
  sendThankYou(req.params.id, req.adminUserId).catch(() => {});
  sendReviewRequest(req.params.id, req.adminUserId).catch(() => {});
  res.json({ ok: true, completedAt: r.booking.completedAt });
});

// POST /api/specialist-portal/bookings/:id/reschedule { date: "YYYY-MM-DD", time: "HH:mm" } (Central Time)
router.post("/bookings/:id/reschedule", async (req, res) => {
  const actor = { role: "SPECIALIST", id: req.adminUserId };
  const r = await rescheduleBooking(req.params.id, req.body || {}, actor, own(req));
  if (sendFailure(res, r)) return;
  notifyRescheduled(req.params.id, r.oldDatetime, r.newDatetime, actor).catch(() => {});
  res.json({ ok: true, requestedDatetime: r.newDatetime });
});

module.exports = router;
