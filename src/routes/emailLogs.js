const express = require("express");
const prisma = require("../lib/prisma");
const { requireAuth, requireRole } = require("../middleware/auth");

const router = express.Router();

const TYPES = [
  "CONFIRMATION", "DECLINE", "REMINDER", "TEST", "NEW_REQUEST_STAFF", "BOOKING_ASSIGNED_SPECIALIST",
  "PASSWORD_RESET", "RESCHEDULED", "REVIEW_REQUEST", "THANK_YOU", "CAMPAIGN", "CAMPAIGN_TEST", "WELCOME", "IMPORTED_WELCOME", "REQUEST_RECEIVED", "ENQUIRY_REPLY",
  "CANCELLATION_REQUEST", "CANCELLATION_CONFIRMED", "CANCELLATION_REJECTED", "MEMBERSHIP_PAID",
  "GIFT_CARD", "GIFT_CARD_RECEIPT", "ORDER_CONFIRMATION", "NEW_ORDER_STAFF",
];
const STATUSES = ["SENT", "FAILED", "SKIPPED"];

// GET /api/email-logs?bookingId=&type=&status=&page=&pageSize=
// Super Admin and Staff. Only the booking's id, time and treatment name and the
// sender's name are joined in; no Member row is ever included (see memberFields).
router.get("/", requireAuth, requireRole("SUPER_ADMIN", "STAFF"), async (req, res) => {
  const { bookingId, type, status } = req.query;
  if (type && !TYPES.includes(type)) return res.status(400).json({ error: `type must be one of ${TYPES.join(", ")}` });
  if (status && !STATUSES.includes(status)) return res.status(400).json({ error: `status must be one of ${STATUSES.join(", ")}` });

  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const pageSize = Math.min(100, Math.max(1, parseInt(req.query.pageSize, 10) || 25));

  const where = {};
  if (typeof bookingId === "string" && bookingId) where.bookingId = bookingId;
  if (type) where.type = type;
  if (status) where.status = status;

  const [total, items] = await Promise.all([
    prisma.emailLog.count({ where }),
    prisma.emailLog.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true, bookingId: true, toEmail: true, type: true, subject: true, status: true,
        providerMessageId: true, error: true, sentById: true, createdAt: true,
        sentBy: { select: { name: true } },
        booking: { select: { id: true, requestedDatetime: true, treatment: { select: { name: true } } } },
      },
    }),
  ]);

  res.json({ items, total, page, pageSize });
});

module.exports = router;
