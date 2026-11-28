// Booking actions shared by the admin, specialist and client routes:
// "Mark as Complete" and "reschedule once". Authorisation (who may call) is done
// by the routes; `scope` narrows which bookings the caller may touch at all
// (a specialist: { specialistId }, a client: { memberId }). A booking outside the
// scope is reported as NOT_FOUND so its existence is not revealed.
const prisma = require("./prisma");
const { clinicLocalToUtc } = require("./clinicTime");

const RESCHEDULE_LIMIT_MESSAGE = "This client has already rescheduled once and cannot reschedule again.";
const RESCHEDULABLE = ["PENDING", "CONFIRMED"];
const MAX_NOTES = 5000;

const MESSAGES = {
  NOT_FOUND: [404, "We could not find that booking."],
  RESCHEDULE_LIMIT: [409, RESCHEDULE_LIMIT_MESSAGE],
  NOT_RESCHEDULABLE: [409, "Only pending or confirmed appointments can be rescheduled."],
  ALREADY_PAST: [409, "This appointment has already passed, so it cannot be rescheduled."],
  BAD_TIME: [400, "Please choose a valid new date and time."],
  NONEXISTENT_TIME: [400, "That time does not exist on the date you chose, because the clocks move forward in Central Time. Please choose a different time."],
  NEW_IN_PAST: [400, "The new time must be in the future."],
  SAME_TIME: [400, "That is the same time as the current appointment. Please choose a different time."],
  SPECIALIST_BUSY: [409, "The assigned specialist already has an appointment at that time. Please choose a different time."],
  NOT_CONFIRMED: [409, "Only confirmed bookings can be marked complete."],
  NOT_STARTED: [409, "This session has not started yet, so it cannot be marked complete."],
  ALREADY_COMPLETE: [409, "This session is already marked complete."],
  NOTES_TOO_LONG: [400, `Notes can be up to ${MAX_NOTES} characters.`],
  CONFLICT: [409, "This booking was just changed by someone else. Please refresh and try again."],
};

// Sends the standard error response for a failed action. Returns true if it did.
function sendFailure(res, r) {
  if (!r || !r.error) return false;
  const [status, message] = MESSAGES[r.error] || [400, "That did not work."];
  res.status(status).json({ error: message, code: r.error });
  return true;
}

function durationMinutes(t) {
  if (!t) return 60;
  const v = Number(t.durationValue) || 60;
  if (t.durationUnit === "HOURS") return v * 60;
  if (t.durationUnit === "DAYS") return v * 1440;
  return v;
}

// ---- Mark as Complete ----

async function completeBooking(bookingId, actor, notes, scope = {}, now = new Date()) {
  const text = notes == null ? "" : String(notes).trim();
  if (text.length > MAX_NOTES) return { error: "NOTES_TOO_LONG" };
  const booking = await prisma.booking.findFirst({ where: { id: bookingId, ...scope } });
  if (!booking) return { error: "NOT_FOUND" };
  if (booking.status === "COMPLETED") return { error: "ALREADY_COMPLETE" };
  if (booking.status !== "CONFIRMED") return { error: "NOT_CONFIRMED" };
  if (new Date(booking.requestedDatetime).getTime() > now.getTime()) return { error: "NOT_STARTED" };
  const { count } = await prisma.booking.updateMany({
    where: { id: booking.id, status: "CONFIRMED" },
    data: { status: "COMPLETED", completedAt: now, completedById: actor.id, completionNotes: text || null },
  });
  if (!count) return { error: "CONFLICT" };
  return { booking: await prisma.booking.findUnique({ where: { id: booking.id } }) };
}

// ---- Reschedule once ----

// Does the specialist have another live booking that overlaps [start, start + duration)?
async function specialistBusy(specialistId, bookingId, start, minutes) {
  const windowMs = 2 * 86400e3;
  const others = await prisma.booking.findMany({
    where: {
      specialistId, status: { in: ["PENDING", "CONFIRMED"] }, id: { not: bookingId },
      requestedDatetime: { gte: new Date(start.getTime() - windowMs) },
    },
    include: { treatment: true },
  });
  const end = start.getTime() + minutes * 60000;
  return others.some((o) => {
    const s = new Date(o.requestedDatetime).getTime();
    if (s > start.getTime() + windowMs) return false;
    return s < end && start.getTime() < s + durationMinutes(o.treatment) * 60000;
  });
}

// actor: { role: SUPER_ADMIN | STAFF | SPECIALIST | CLIENT, id }
// Returns { booking, oldDatetime, newDatetime } or { error }.
async function rescheduleBooking(bookingId, { date, time }, actor, scope = {}, now = new Date()) {
  const booking = await prisma.booking.findFirst({ where: { id: bookingId, ...scope }, include: { treatment: true } });
  if (!booking) return { error: "NOT_FOUND" };
  if (booking.rescheduleCount >= 1) return { error: "RESCHEDULE_LIMIT" };
  if (!RESCHEDULABLE.includes(booking.status)) return { error: "NOT_RESCHEDULABLE" };
  const oldDatetime = new Date(booking.requestedDatetime);
  if (oldDatetime.getTime() <= now.getTime()) return { error: "ALREADY_PAST" };

  const r = clinicLocalToUtc(date, time); // the visitor's date and time mean Central Time
  if (r.error === "nonexistent") return { error: "NONEXISTENT_TIME" };
  if (r.error) return { error: "BAD_TIME" };
  const newDatetime = r.date;
  if (newDatetime.getTime() <= now.getTime()) return { error: "NEW_IN_PAST" };
  if (newDatetime.getTime() === oldDatetime.getTime()) return { error: "SAME_TIME" };

  if (booking.specialistId && await specialistBusy(booking.specialistId, booking.id, newDatetime, durationMinutes(booking.treatment))) {
    return { error: "SPECIALIST_BUSY" };
  }

  // Atomic: only one request can take the single reschedule, even if two arrive together.
  const { count } = await prisma.booking.updateMany({
    where: { id: booking.id, rescheduleCount: 0, status: { in: RESCHEDULABLE } },
    data: { requestedDatetime: newDatetime, originalDatetime: oldDatetime, rescheduleCount: 1, rescheduledAt: now },
  });
  if (!count) return { error: "RESCHEDULE_LIMIT" };
  await prisma.bookingRescheduleLog.create({
    data: { bookingId: booking.id, actorRole: actor.role, actorId: actor.id || null, oldDatetime, newDatetime },
  });
  return { booking: await prisma.booking.findUnique({ where: { id: booking.id } }), oldDatetime, newDatetime };
}

module.exports = {
  RESCHEDULE_LIMIT_MESSAGE, RESCHEDULABLE, MAX_NOTES, sendFailure, durationMinutes,
  completeBooking, rescheduleBooking,
};
