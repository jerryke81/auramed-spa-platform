// Provider treatment records. HOLDS CLINICAL DATA.
//   SUPER_ADMIN and STAFF: every record, and may save one on any booking.
//   SPECIALIST: only its own records, and the only one who may edit its own.
// The list carries no clinical values; values come from GET /:id alone.
// A specialist's login is checked in the database on every request (active, password changed),
// the same as the Clients panel and the portal.
const express = require("express");
const { requireAuth, requireRole, checkSpecialistLogin } = require("../middleware/auth");
const { formChoices } = require("../lib/treatmentForms");
const svc = require("../lib/treatmentFormService");

const router = express.Router();

const VIEW_ROLES = ["SUPER_ADMIN", "STAFF", "SPECIALIST"];
const viewers = [
  requireAuth,
  requireRole(...VIEW_ROLES),
  (req, res, next) => (req.user.role === "SPECIALIST" ? checkSpecialistLogin(req, res, next) : next()),
];

// Who is asking. specialistId comes from the AdminUser row, never from the token or the body.
const actorOf = (req) => ({
  role: req.user.role,
  adminUserId: req.user.sub,
  specialistId: req.specialistId || null,
});

// GET /api/treatment-forms/definitions — the 11 forms to choose from, and how to lay each out.
// Names and field labels only: no patient data, so every viewer gets the same answer.
router.get("/definitions", ...viewers, (req, res) => {
  res.json({ forms: formChoices() });
});

// GET /api/treatment-forms/definitions/:key — one form's fields, for filling it in.
router.get("/definitions/:key", ...viewers, (req, res) => {
  const { getForm } = require("../lib/treatmentForms");
  const form = getForm(req.params.key);
  if (!form) return res.status(404).json({ error: "We could not find that treatment form." });
  res.json(form);
});

// GET /api/treatment-forms?name=&treatment=&from=&to= — the Treatment Forms list.
// No clinical values here, by design.
router.get("/", ...viewers, async (req, res) => {
  const rows = await svc.listForms(actorOf(req), req.query || {});
  if (rows === null) return res.status(403).json({ error: "You cannot view treatment forms." });
  res.json({ forms: rows });
});

// GET /api/treatment-forms/booking/:bookingId — which forms are already saved on a booking.
router.get("/booking/:bookingId", ...viewers, async (req, res) => {
  res.json({ saved: await svc.savedTypesFor(req.params.bookingId, actorOf(req)) });
});

// GET /api/treatment-forms/:id — one saved record in full, for the print page.
router.get("/:id", ...viewers, async (req, res) => {
  const form = await svc.getById(req.params.id, actorOf(req));
  // A record the caller may not see is a 404, so its existence is not revealed.
  if (!form) return res.status(404).json({ error: "We could not find that treatment form." });
  res.json(form);
});

// POST /api/treatment-forms { bookingId, formType, data } — save a new record.
router.post("/", ...viewers, async (req, res) => {
  const { bookingId, formType, data } = req.body || {};
  if (typeof bookingId !== "string" || !bookingId) return res.status(400).json({ error: "We could not find that booking." });
  const r = await svc.saveForm(bookingId, formType, data, actorOf(req));
  if (r.error) return svc.failure(res, r);
  res.status(201).json({ id: r.form.id, formType: r.form.formType, savedAt: r.form.createdAt });
});

// PUT /api/treatment-forms/:id { data } — the specialist corrects their own record.
router.put("/:id", ...viewers, async (req, res) => {
  const r = await svc.updateForm(req.params.id, (req.body || {}).data, actorOf(req));
  if (r.error) return svc.failure(res, r);
  res.json({ id: r.form.id, updatedAt: r.form.updatedAt });
});

module.exports = router;
