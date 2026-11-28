const express = require("express");
const crypto = require("crypto");
const prisma = require("../lib/prisma");
const { requireAuth, requireRole } = require("../middleware/auth");
const { generateCode } = require("./referrals");
const { POINTS_PER_VISIT } = require("./loyalty");
const { MEMBER_QUEUE_FIELDS } = require("../lib/memberFields");
const { clinicLocalToUtc } = require("../lib/clinicTime");
const { completeBooking, rescheduleBooking, sendFailure } = require("../lib/bookingActions");
const { notifyRescheduled } = require("../lib/rescheduleNotify");
const questionnaire = require("../lib/questionnaire");
const { pickSpecialist } = require("../lib/autoAssign");
const { describeError } = require("../lib/safeLog");

const { sendEmail } = require("../lib/email");
const { notifyNewRequest, notifySpecialistAssigned } = require("../lib/staffNotify");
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
router.post("/", requireAuth, requireRole("CLIENT"), async (req, res) => {
  const {
    treatmentId, requestedDatetime, requestedDate, requestedTime, notificationChannel, notes,
    referredByCode, // optional code entered at booking time
  } = req.body;

  // The visitor's date (YYYY-MM-DD) and time (HH:mm) mean Central Time (the clinic's
  // clock), whatever time zone the visitor is in. The old ISO timestamp is still
  // accepted for compatibility and is used as-is.
  let when;
  if (requestedDate || requestedTime) {
    const r = clinicLocalToUtc(requestedDate, requestedTime);
    if (r.error === "nonexistent") {
      return res.status(400).json({ error: "That time does not exist on the date you chose, because the clocks move forward in Central Time. Please choose a different time." });
    }
    if (r.error) return res.status(400).json({ error: "Please choose a valid preferred date and time." });
    when = r.date;
  } else {
    when = new Date(requestedDatetime);
    if (!requestedDatetime || Number.isNaN(when.getTime())) {
      return res.status(400).json({ error: "Please choose a valid preferred date and time." });
    }
  }
  if (when.getTime() <= Date.now()) {
    return res.status(400).json({ error: "That time has already passed. Please choose a date and time in the future." });
  }

  const client = await prisma.member.findUnique({
    where: { id: req.user.sub },
    select: { id: true, firstName: true, lastName: true, email: true, mobile: true },
  });
  if (!client) return res.status(401).json({ error: "Please log in again to book." });
  const treatment = typeof treatmentId === "string"
    ? await prisma.treatment.findUnique({ where: { id: treatmentId }, select: { id: true } })
    : null;
  if (!treatment) return res.status(400).json({ error: "Please choose a treatment." });
  const guestName = `${client.firstName} ${client.lastName}`.trim();
  const guestEmail = client.email;
  const guestPhone = client.mobile;

  // Pre-treatment questionnaire (health data). If the treatment has a form, required answers and the
  // consent tick are validated here too, not only on the page. Nothing from it is logged or echoed.
  const form = await questionnaire.loadForm(treatmentId);
  let cleanAnswers = null;
  if (form && form.questions.length) {
    const checked = questionnaire.checkSubmission(form.questions, req.body.questionnaire);
    if (checked.error) return res.status(400).json({ error: checked.error, code: "QUESTIONNAIRE", problems: checked.problems });
    cleanAnswers = checked.clean;
  }

  // Pick the specialist automatically (linked to the treatment, on duty, free, fair rotation). If nobody
  // fits, or anything goes wrong, the booking stays unassigned and PENDING for staff, as before.
  // The booking is never confirmed here: confirming stays manual.
  let autoSpecialistId = null;
  try {
    autoSpecialistId = (await pickSpecialist({ treatmentId, memberId: client.id, start: when })).specialistId;
  } catch (err) {
    console.error("[auto-assign] could not pick a specialist:", describeError(err));
  }

  let booking;
  try {
    booking = await prisma.$transaction(async (tx) => {
      const created = await tx.booking.create({
        data: {
          memberId: client.id, guestName, guestEmail, guestPhone,
          treatmentId, requestedDatetime: when, specialistId: autoSpecialistId,
          notificationChannel, notes,
          referredByCode: referredByCode || null,
        },
      });
      if (cleanAnswers) await questionnaire.createAnswers(tx, created.id, form, cleanAnswers);
      return created;
    });
  } catch (err) {
    console.error("[booking] could not save the request:", describeError(err));
    return res.status(500).json({ error: "We could not save your request. Please try again." });
  }

  // Tell the Booking Queue team. Not awaited: the lead is already saved, and
  // email delays or failures must never slow or break the visitor's request.
  notifyNewRequest(booking).catch((err) => console.error("[email] NEW_REQUEST_STAFF:", err.message));

  // If a referral code was entered, link this booking to it as a pending
  // reward for whoever owns that code. Invalid/missing codes are silently
  // ignored here (not a hard error) so a typo doesn't block booking.
  if (referredByCode) {
    const code = await prisma.referralCode.findUnique({
      where: { code: referredByCode.toUpperCase() },
    });
    if (code) {
      await prisma.referral.create({
        data: { referralCodeId: code.id, refereeBookingId: booking.id },
      });
    }
  }

  // Every booker becomes a potential referrer themselves. Give them a code
  // if they (by email) don't already have one. Capture whichever code
  // applies (existing or newly created) so the response can show it to them.
  let myReferralCode = null;
  const contactEmail = guestEmail || null;
  if (contactEmail) {
    const existing = await prisma.referralCode.findFirst({ where: { ownerEmail: contactEmail } });
    if (existing) {
      myReferralCode = existing.code;
    } else {
      const created = await prisma.referralCode.create({
        data: {
          code: generateCode(guestName),
          ownerName: guestName || "Guest",
          ownerEmail: contactEmail,
          ownerPhone: guestPhone || null,
        },
      });
      myReferralCode = created.code;
    }
  }

  // Whitelisted response: the client gets back only what they need.
  res.status(201).json({ id: booking.id, status: booking.status, requestedDatetime: booking.requestedDatetime, myReferralCode });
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

  // If this booking used a referral code, the referrer just earned their reward
  const referral = await prisma.referral.findUnique({ where: { refereeBookingId: booking.id } });
  if (referral && referral.rewardStatus === "PENDING") {
    await prisma.referral.update({
      where: { id: referral.id },
      data: { rewardStatus: "EARNED" },
    });
  }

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

// PATCH /api/bookings/:id/decline — staff declines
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
  } else {
    await emailCustomer(req.params.id, "DECLINE", declineEmail, req.user.sub);
  }
  const booking = await prisma.booking.findUnique({ where: { id: req.params.id } });
  res.json(booking);
});

// POST /api/bookings/:id/complete { notes } — Super Admin or Staff mark a confirmed booking complete
// once its start time (Central) has passed. A completed booking never goes back to confirmed.
router.post("/:id/complete", requireAuth, requireRole("SUPER_ADMIN", "STAFF"), async (req, res) => {
  const r = await completeBooking(req.params.id, { role: req.user.role, id: req.user.sub }, req.body && req.body.notes);
  if (sendFailure(res, r)) return;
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
