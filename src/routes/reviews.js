const express = require("express");
const prisma = require("../lib/prisma");
const { requireAuth, requireRole } = require("../middleware/auth");

const router = express.Router();

// The booking a review belongs to: the treatment and the date only, never the client's contact details or notes.
const treatmentOf = (r) => (r.booking && r.booking.treatment ? { name: r.booking.treatment.name } : null);

// GET /api/reviews/public — homepage/testimonials feed, only approved reviews
router.get("/public", async (req, res) => {
  const reviews = await prisma.review.findMany({
    where: { isPublished: true, rating: { not: null } },
    include: { booking: { include: { treatment: true } } },
    orderBy: { submittedAt: "desc" },
  });
  res.json(reviews.map((r) => ({ id: r.id, rating: r.rating, comment: r.comment, submittedAt: r.submittedAt, treatment: treatmentOf(r) })));
});

const isExpired = (r) => !!r.expiresAt && new Date(r.expiresAt).getTime() <= Date.now();
const EXPIRED = { error: "This review link has expired. Thank you for thinking of us, and we hope to see you again." };

// GET /api/reviews/by-token/:token — the client's own review link (emailed after a completed visit, or shared by staff).
// No auth: the unguessable token IS the access control here. Only what the form needs is returned.
router.get("/by-token/:token", async (req, res) => {
  const review = await prisma.review.findUnique({
    where: { token: req.params.token },
    include: { booking: { include: { treatment: true } } },
  });
  if (!review) return res.status(404).json({ error: "Review link not found or expired" });
  if (!review.submittedAt && isExpired(review)) return res.status(410).json(EXPIRED);
  res.json({ submittedAt: review.submittedAt || null, treatment: treatmentOf(review), requestedDatetime: review.booking ? review.booking.requestedDatetime : null });
});

// POST /api/reviews/by-token/:token — client submits their rating/comment. Works once, until the link expires.
router.post("/by-token/:token", async (req, res) => {
  const { rating, comment } = req.body || {};
  const ratingNum = parseInt(rating, 10);
  if (!ratingNum || ratingNum < 1 || ratingNum > 5) {
    return res.status(400).json({ error: "Rating must be between 1 and 5" });
  }
  const text = typeof comment === "string" ? comment.trim().slice(0, 2000) : null;

  const review = await prisma.review.findUnique({ where: { token: req.params.token } });
  if (!review) return res.status(404).json({ error: "Review link not found or expired" });
  if (review.submittedAt) return res.status(409).json({ error: "This review has already been submitted" });
  if (isExpired(review)) return res.status(410).json(EXPIRED);

  // Claim it atomically so two quick submissions cannot both count. A new review is never published here.
  const { count } = await prisma.review.updateMany({
    where: { token: req.params.token, submittedAt: null },
    data: { rating: ratingNum, comment: text || null, submittedAt: new Date() },
  });
  if (!count) return res.status(409).json({ error: "This review has already been submitted" });
  res.json({ ok: true });
});

// GET /api/reviews — admin moderation queue, all reviews regardless of status
router.get("/", requireAuth, requireRole("SUPER_ADMIN", "STAFF"), async (req, res) => {
  const reviews = await prisma.review.findMany({
    include: { booking: { include: { treatment: true } } },
    orderBy: { createdAt: "desc" },
  });
  res.json(reviews);
});

// PATCH /api/reviews/:id/publish — Super Admin approves/unpublishes a review
router.patch("/:id/publish", requireAuth, requireRole("SUPER_ADMIN"), async (req, res) => {
  const { isPublished } = req.body;
  const review = await prisma.review.update({
    where: { id: req.params.id },
    data: { isPublished: !!isPublished },
  });
  res.json(review);
});

module.exports = router;
