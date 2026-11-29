const express = require("express");
const { requireAuth, requireRole } = require("../middleware/auth");
const cancellations = require("../lib/cancellations");

const router = express.Router();
router.use(requireAuth, requireRole("SUPER_ADMIN")); // Staff and specialists cannot see or decide these

// GET /api/cancellations?status=PENDING — each pending request shows the exact refund before it is confirmed.
router.get("/", async (req, res) => {
  res.json(await cancellations.listRequests(req.query.status === "PENDING" ? "PENDING" : "ALL"));
});

// POST /api/cancellations/:id/confirm — refunds the deposit less 10% through PayPal, then cancels the booking.
// If PayPal fails the answer says so and the booking stays as it was.
router.post("/:id/confirm", async (req, res) => {
  const r = await cancellations.confirmRequest(req.params.id, { id: req.user.sub, role: req.user.role });
  if (r.error) return res.status(r.error.status).json(r.error.body);
  res.json(r);
});

// POST /api/cancellations/:id/reject { note? } — the booking stays as it is.
router.post("/:id/reject", async (req, res) => {
  const r = await cancellations.rejectRequest(req.params.id, { id: req.user.sub, role: req.user.role }, (req.body || {}).note);
  if (r.error) return res.status(r.error.status).json(r.error.body);
  res.json(r);
});

module.exports = router;
