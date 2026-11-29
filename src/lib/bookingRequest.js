// Creating an appointment request, in two steps so the same code serves both paths:
//   prepareBookingRequest(clientId, body): validates everything and changes nothing.
//   createBookingRequest(prepared, opts):   picks a specialist, saves the booking (and any questionnaire answers),
//                                           then sends the staff and client emails and records the referral.
// POST /api/bookings uses both in a row. With payments on, a request is created only after its deposit is paid:
// the deposit code validates at checkout, keeps the request body, and calls createBookingRequest once PayPal confirms.
const prisma = require("./prisma");
const { clinicLocalToUtc } = require("./clinicTime");
const referrals = require("./referrals");
const questionnaire = require("./questionnaire");
const { pickSpecialist } = require("./autoAssign");
const { describeError } = require("./safeLog");
const { notifyNewRequest } = require("./staffNotify");
const { notifyRequestReceived } = require("./customerNotify");

// -> { error: { status, body } } | { prepared }
async function prepareBookingRequest(clientId, body) {
  const {
    treatmentId, requestedDatetime, requestedDate, requestedTime, notificationChannel, notes,
    referredBy, // optional { name, phone }: who referred this client (only until their first appointment)
  } = body || {};
  const fail = (status, b) => ({ error: { status, body: b } });

  // The visitor's date (YYYY-MM-DD) and time (HH:mm) mean Central Time (the clinic's
  // clock), whatever time zone the visitor is in. The old ISO timestamp is still
  // accepted for compatibility and is used as-is.
  let when;
  if (requestedDate || requestedTime) {
    const r = clinicLocalToUtc(requestedDate, requestedTime);
    if (r.error === "nonexistent") {
      return fail(400, { error: "That time does not exist on the date you chose, because the clocks move forward in Central Time. Please choose a different time." });
    }
    if (r.error) return fail(400, { error: "Please choose a valid preferred date and time." });
    when = r.date;
  } else {
    when = new Date(requestedDatetime);
    if (!requestedDatetime || Number.isNaN(when.getTime())) {
      return fail(400, { error: "Please choose a valid preferred date and time." });
    }
  }
  if (when.getTime() <= Date.now()) {
    return fail(400, { error: "That time has already passed. Please choose a date and time in the future." });
  }

  const client = await prisma.member.findUnique({
    where: { id: clientId },
    select: { id: true, firstName: true, lastName: true, email: true, mobile: true },
  });
  if (!client) return fail(401, { error: "Please log in again to book." });
  const treatment = typeof treatmentId === "string"
    ? await prisma.treatment.findUnique({ where: { id: treatmentId }, select: { id: true, name: true, costUsd: true } })
    : null;
  if (!treatment) return fail(400, { error: "Please choose a treatment." });

  // "Were you referred by someone?" (optional). Checked before anything is saved; recorded after the booking.
  const hasReferral = referredBy && typeof referredBy === "object" && (referredBy.name || referredBy.phone);
  let referral = null;
  if (hasReferral) {
    referral = referrals.parseReferredBy(referredBy);
    if (referral.error) return fail(400, { error: referral.error });
    if (await referrals.hasConfirmedBooking(client.id)) {
      return fail(400, { error: "A referral can only be added before your first appointment." });
    }
  }

  // Pre-treatment questionnaire (health data). If the treatment has a form, required answers and the
  // consent tick are validated here too, not only on the page. Nothing from it is logged or echoed.
  const form = await questionnaire.loadForm(treatmentId);
  let cleanAnswers = null;
  if (form && form.questions.length) {
    const checked = questionnaire.checkSubmission(form.questions, (body || {}).questionnaire);
    if (checked.error) return fail(400, { error: checked.error, code: "QUESTIONNAIRE", problems: checked.problems });
    cleanAnswers = checked.clean;
  }

  return { prepared: { client, treatment, treatmentId, when, notificationChannel, notes, referral, form, cleanAnswers } };
}

// opts.onCreated(tx, booking): runs inside the same transaction as the booking (the deposit path links its payment here,
// so a request can never exist twice for one payment). Returns { booking } or { error: { status, body } }.
async function createBookingRequest(p, opts = {}) {
  const { client, treatment, treatmentId, when, notificationChannel, notes, referral, form, cleanAnswers } = p;
  const guestName = `${client.firstName} ${client.lastName}`.trim();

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
          memberId: client.id, guestName, guestEmail: client.email, guestPhone: client.mobile,
          treatmentId, requestedDatetime: when, specialistId: autoSpecialistId,
          notificationChannel, notes,
        },
      });
      if (cleanAnswers) await questionnaire.createAnswers(tx, created.id, form, cleanAnswers);
      if (opts.onCreated) await opts.onCreated(tx, created);
      return created;
    });
  } catch (err) {
    console.error("[booking] could not save the request:", describeError(err));
    return { error: { status: 500, body: { error: "We could not save your request. Please try again." } } };
  }

  // Tell the Booking Queue team. Not awaited: the lead is already saved, and
  // email delays or failures must never slow or break the visitor's request.
  notifyNewRequest(booking).catch((err) => console.error("[email] NEW_REQUEST_STAFF:", err.message));

  // Tell the client we have their request (treatment and time only, no health information). Not awaited either.
  notifyRequestReceived(booking, client, treatment.name).catch((err) => console.error("[email] REQUEST_RECEIVED:", err.message));

  // Record who referred them, if they said and none is on file yet. Never blocks or fails the booking.
  if (referral) {
    try { await referrals.recordReferral(client.id, referral); }
    catch (err) { console.error("[referral] could not record:", describeError(err)); }
  }
  return { booking };
}

module.exports = { prepareBookingRequest, createBookingRequest };
