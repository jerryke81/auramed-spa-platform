const express = require("express");
const crypto = require("crypto");
const prisma = require("../lib/prisma");
const { requireAuth, requireRole } = require("../middleware/auth");
const { POINTS_PER_VISIT } = require("./loyalty");
const { MEMBER_QUEUE_FIELDS } = require("../lib/memberFields");
const { clinicLocalToUtc } = require("../lib/clinicTime");
const { completeBooking, rescheduleBooking, sendFailure } = require("../lib/bookingActions");
const { notifyRescheduled } = require("../lib/rescheduleNotify");
const { sendReviewRequest } = require("../lib/reviewRequest");
const { sendThankYou } = require("../lib/thankYou");
const referrals = require("../lib/referrals");
const questionnaire = require("../lib/questionnaire");
const { pickSpecialist } = require("../lib/autoAssign");
const { describeError } = require("../lib/safeLog");
const { prepareBookingRequest, createBookingRequest } = require("../lib/bookingRequest");
const { paymentsEnabled, usd } = require("../lib/paymentRules");
const { refundDepositOnDecline } = require("../lib/deposits");

const { sendEmail } = require("../lib/email");
const { notifyNewRequest, notifySpecialistAssigned } = require("../lib/staffNotify");
const { notifyRequestReceived } = require("../lib/customerNotify");
const {
  bookingToEmailData, confirmationEmail, declineEmail, reminderEmail,
} = require("../lib/emailTemplates");

const router = express.Router();

// Loads the booking (or uses one already loaded with its relations), builds the
// email from a template and sends it. Never throws: any problem is logged.
async function emailCustomer(bookingOrId, type, template, sentById) {
  try {
    const booking = typeof bookingOrId === "string"
      ? await prisma.booking.findUnique({
          where: { id: bookingOrId },
          include: { treatment: true, specialist: true, member: { select: MEMBER_QUEUE_FIELDS } },
        })
      : bookingOrId;
    if (!booking) return { status: "FAILED", error: "Booking not found" };
    const data = bookingToEmailData(booking);
    const { subject, html } = template(data);
    return await sendEmail({
      to: data.to, toName: data.name, subject, html, type, bookingId: booking.id, sentById,
    });
  } catch (err) {
    console.error("[email] could not prepare", type, "email:", err.message);
    return { status: "FAILED", error: err.message };
  }
}

// POST /api/bookings — a logged-in client submits a request (no specialist chosen yet).
// There is no guest booking: the booking always belongs to the client's account, and
// the contact details stored on it come from that account, never from the request body.
// With PAYMENTS_ENABLED on, a request is created only by a paid deposit (POST /api/payments/deposit/start),
// so this route refuses direct requests then. With it off, nothing changes.
router.post("/", requireAuth, requireRole("CLIENT"), async (req, res) => {
  if (paymentsEnabled()) {
    return res.status(402).json({ error: "To request an appointment, please pay the deposit on the booking page.", code: "DEPOSIT_REQUIRED" });
  }
  const prep = await prepareBookingRequest(req.user.sub, req.body);
  if (prep.error) return res.status(prep.error.status).json(prep.error.body);
  const made = await createBookingRequest(prep.prepared);
  if (made.error) return res.status(made.error.status).json(made.error.body);
  const booking = made.booking;

  // Whitelisted response: the client gets back only what they need.
  res.status(201).json({ id: booking.id, status: booking.status, requestedDatetime: booking.requestedDatetime });
});

// GET /api/bookings — Super Admin/Staff, all bookings regardless of status
router.get("/", requireAuth, requireRole("SUPER_ADMIN", "STAFF"), async (req, res) => {
  const bookings = await prisma.booking.findMany({
    include: { treatment: true, member: { select: MEMBER_QUEUE_FIELDS }, specialist: true },
    orderBy: { createdAt: "desc" },
  });
  const status = await questionnaire.formStatuses(bookings);
  res.json(bookings.map((b) => ({ ...b, formStatus: status.get(b.id) || null })));
});

// GET /api/bookings/pending — staff/admin queue
router.get("/pending", requireAuth, requireRole("SUPER_ADMIN", "STAFF"), async (req, res) => {
  const bookings = await prisma.booking.findMany({
    where: { status: "PENDING" },
    include: { treatment: true, member: { select: MEMBER_QUEUE_FIELDS } },
    orderBy: { createdAt: "asc" },
  });
  const status = await questionnaire.formStatuses(bookings);
  // noSpecialistAvailable: automatic assignment found nobody, so staff need to assign someone by hand.
  res.json(bookings.map((b) => ({ ...b, formStatus: status.get(b.id) || null, noSpecialistAvailable: !b.specialistId })));
});

// PATCH /api/bookings/:id/assign — staff assigns a specialist, flags conflicts (doesn't block)
router.patch("/:id/assign", requireAuth, requireRole("SUPER_ADMIN", "STAFF"), async (req, res) => {
  const { specialistId } = req.body;
  const booking = await prisma.booking.findUnique({ where: { id: req.params.id } });
  if (!booking) return res.status(404).json({ error: "Not found" });
  if (booking.status === "COMPLETED") return res.status(409).json({ error: "This session is already complete, so its specialist cannot be changed." });

  const overlapping = await prisma.booking.findMany({
    where: {
      specialistId,
      status: { in: ["PENDING", "CONFIRMED"] },
      requestedDatetime: booking.requestedDatetime,
      NOT: { id: booking.id },
    },
  });

  const updated = await prisma.booking.update({
    where: { id: req.params.id },
    data: { specialistId },
  });
  res.json({ booking: updated, conflictWarning: overlapping.length > 0 });
});

// PATCH /api/bookings/:id/confirm — staff confirms, choosing pay-now or pay-later
router.patch("/:id/confirm", requireAuth, requireRole("SUPER_ADMIN", "STAFF"), async (req, res) => {
  const { paymentOption } = req.body; // "PAY_NOW" | "PAY_LATER"
  // Atomic and idempotent: only the request that flips the booking to
  // CONFIRMED runs the side effects below (referral, review link, points).
  // First try the real PENDING -> CONFIRMED change (the only one that emails
  // the customer), then any other non-confirmed state, as before.
  const data = { status: "CONFIRMED", paymentOption, confirmedAt: new Date() };
  const fromPending = await prisma.booking.updateMany({
    where: { id: req.params.id, status: "PENDING" },
    data,
  });
  let count = fromPending.count;
  if (count === 0) {
    ({ count } = await prisma.booking.updateMany({
      where: { id: req.params.id, status: { notIn: ["CONFIRMED", "COMPLETED"] } },
      data,
    }));
  }
  const booking = await prisma.booking.findUnique({ where: { id: req.params.id } });
  if (!booking) return res.status(404).json({ error: "Not found" });
  if (count === 0) return res.json(booking); // already confirmed or completed (never goes back), nothing to redo

  // Customer email, only for a real PENDING -> CONFIRMED change. sendEmail
  // never throws and logs its own outcome, so the booking flow is unaffected.
  if (fromPending.count > 0) {
    await emailCustomer(booking.id, "CONFIRMATION", confirmationEmail, req.user.sub);
    await notifySpecialistAssigned(booking.id, req.user.sub);
  }

  // If this is the referred client's first confirmed appointment, their referrer has earned the reward.
  try { await referrals.earnOnConfirm(booking); }
  catch (err) { console.error("[referral] could not update:", describeError(err)); }

  // Generate a review link, ready for staff to share whenever they follow up
  await prisma.review.create({
    data: { bookingId: booking.id, token: crypto.randomBytes(20).toString("hex") },
  });

  // Award loyalty points if this booking belongs to a registered member.
  // Guest bookings are silently skipped — Members only, per the client's
  // decision for this feature.
  if (booking.memberId) {
    const treatment = await prisma.treatment.findUnique({ where: { id: booking.treatmentId } });
    await prisma.loyaltyTransaction.create({
      data: {
        memberId: booking.memberId,
        points: POINTS_PER_VISIT,
        reason: `Visit: ${treatment ? treatment.name : "treatment"}`,
      },
    });
    await prisma.member.update({
      where: { id: booking.memberId },
      data: { loyaltyPoints: { increment: POINTS_PER_VISIT } },
    });
  }

  res.json(booking);
});

// PATCH /api/bookings/:id/decline — staff declines. If a deposit was paid it is refunded in full (see lib/deposits.js);
// declining again retries a refund that failed. The refund amount is shown to the Super Admin only.
router.patch("/:id/decline", requireAuth, requireRole("SUPER_ADMIN", "STAFF"), async (req, res) => {
  // Atomic: only the request that really flips PENDING -> DECLINED emails the customer.
  const { count } = await prisma.booking.updateMany({
    where: { id: req.params.id, status: "PENDING" },
    data: { status: "DECLINED" },
  });
  if (count === 0) {
    // Not pending (or missing). Keep the old behaviour of setting DECLINED, but send no email.
    const existing = await prisma.booking.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: "Not found" });
    if (existing.status === "COMPLETED") return res.status(409).json({ error: "This session is already complete and cannot be declined." });
    if (existing.status !== "DECLINED") {
      await prisma.booking.update({ where: { id: existing.id }, data: { status: "DECLINED" } });
    }
  }
  const refund = await refundDepositOnDecline(req.params.id, req.user.sub);
  if (count > 0) {
    const refundUsd = refund.status === "REFUNDED" && !refund.already ? usd(refund.cents) : null;
    await emailCustomer(req.params.id, "DECLINE", (d) => declineEmail({ ...d, refundUsd }), req.user.sub);
  }
  const booking = await prisma.booking.findUnique({ where: { id: req.params.id } });
  const isSuper = req.user.role === "SUPER_ADMIN";
  res.json({
    ...booking,
    refund: {
      status: refund.status, // NONE | REFUNDED | FAILED
      ...(isSuper && refund.status !== "NONE" ? { amountUsd: usd(refund.cents) } : {}),
      ...(refund.status === "FAILED" ? { message: isSuper ? `The request was declined but the deposit refund failed: ${refund.error} Decline it again to retry, or refund it in PayPal.` : "The request was declined, but the deposit refund did not go through. The Super Admin has been told." } : {}),
    },
  });
});

// POST /api/bookings/:id/complete { notes } — Super Admin or Staff mark a confirmed booking complete
// once its start time (Central) has passed. A completed booking never goes back to confirmed.
router.post("/:id/complete", requireAuth, requireRole("SUPER_ADMIN", "STAFF"), async (req, res) => {
  const r = await completeBooking(req.params.id, { role: req.user.role, id: req.user.sub }, req.body && req.body.notes);
  if (sendFailure(res, r)) return;
  // Thank the client, then ask for feedback. Neither is awaited: completing is saved, and an
  // email problem must never undo or slow it. The thank-you goes out once per booking.
  sendThankYou(req.params.id, req.user.sub).catch(() => {});
  sendReviewRequest(req.params.id, req.user.sub).catch(() => {});
  res.json({ ok: true, completedAt: r.booking.completedAt });
});

// POST /api/bookings/:id/reschedule { date: "YYYY-MM-DD", time: "HH:mm" } — Central Time. Once only.
router.post("/:id/reschedule", requireAuth, requireRole("SUPER_ADMIN", "STAFF"), async (req, res) => {
  const actor = { role: req.user.role, id: req.user.sub };
  const r = await rescheduleBooking(req.params.id, req.body || {}, actor);
  if (sendFailure(res, r)) return;
  // Not awaited: the reschedule is saved, and email problems must never undo or slow it.
  notifyRescheduled(req.params.id, r.oldDatetime, r.newDatetime, actor).catch(() => {});
  res.json({ ok: true, requestedDatetime: r.newDatetime });
});

// How long a reminder blocks another one (unless staff force it).
const REMINDER_COOLDOWN_MS = 12 * 60 * 60 * 1000;

// POST /api/bookings/:id/remind — staff sends a reminder for a confirmed, upcoming booking
router.post("/:id/remind", requireAuth, requireRole("SUPER_ADMIN", "STAFF"), async (req, res) => {
  const booking = await prisma.booking.findUnique({
    where: { id: req.params.id },
    include: { treatment: true, specialist: true, member: { select: MEMBER_QUEUE_FIELDS } },
  });
  if (!booking) return res.status(404).json({ error: "Booking not found" });
  if (booking.status !== "CONFIRMED") {
    return res.status(400).json({ error: "Reminders can only be sent for confirmed bookings." });
  }
  if (booking.requestedDatetime.getTime() <= Date.now()) {
    return res.status(400).json({ error: "This appointment is in the past, so no reminder was sent." });
  }

  const force = !!(req.body && req.body.force === true);
  if (!force) {
    const recent = await prisma.emailLog.findFirst({
      where: {
        bookingId: booking.id,
        type: "REMINDER",
        status: "SENT",
        createdAt: { gte: new Date(Date.now() - REMINDER_COOLDOWN_MS) },
      },
      orderBy: { createdAt: "desc" },
      include: { sentBy: { select: { name: true } } },
    });
    if (recent) {
      return res.status(409).json({
        error: "A reminder was already sent recently.",
        sentAt: recent.createdAt,
        sentBy: recent.sentBy ? recent.sentBy.name : null,
      });
    }
  }

  const result = await emailCustomer(booking, "REMINDER", reminderEmail, req.user.sub);
  if (result.status === "FAILED") {
    return res.status(502).json({ error: "The reminder could not be sent. See the Email Log for details.", status: "FAILED" });
  }
  res.json({
    status: result.status,
    message: result.status === "SKIPPED"
      ? "Email is switched off, so nothing was sent."
      : "Reminder sent.",
  });
});

module.exports = router;
