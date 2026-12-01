// Automatic appointment reminders: two weeks, one week, one day and three hours before the
// start time. The job in reminderJob.js calls tick() every few minutes.
//
// Rules, all decided by the pure dueOffsets() below so they can be tested without a database:
//   - Only CONFIRMED bookings. Cancelled, declined, pending and completed ones are skipped.
//   - Nothing is sent once the appointment has started.
//   - A reminder whose moment passed before the booking existed (or before it was confirmed) is
//     skipped for good, so a booking made two days ahead gets the one-day and three-hour
//     reminders only, not a burst of all four.
//   - One reminder per booking per offset, ever. BookingReminder has a unique index on
//     (bookingId, offset) and the row is written BEFORE the email is sent, so two ticks running
//     at once cannot both send: the second insert fails and that offset is left alone.
//
// Times in the email are always shown in America/Chicago (emailTemplates formats them).
const prisma = require("./prisma");
const { sendEmail } = require("./email");
const { bookingToEmailData, reminderEmail } = require("./emailTemplates");
const { describeError } = require("./safeLog");
const { MEMBER_QUEUE_FIELDS } = require("./clientFields");

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

// Longest offset first, so a booking that needs several at once gets them in a sensible order.
// `lead` is the wording the email uses; `subject` is its own subject line.
const OFFSETS = [
  { key: "TWO_WEEKS", ms: 14 * DAY_MS, lead: "in two weeks", subject: "Your appointment is in two weeks" },
  { key: "ONE_WEEK", ms: 7 * DAY_MS, lead: "in one week", subject: "Your appointment is in one week" },
  { key: "ONE_DAY", ms: 1 * DAY_MS, lead: "tomorrow", subject: "Your appointment is tomorrow" },
  { key: "THREE_HOURS", ms: 3 * HOUR_MS, lead: "in about three hours", subject: "Your appointment is in a few hours" },
];

const OFFSET_KEYS = OFFSETS.map((o) => o.key);
const LONGEST_MS = Math.max(...OFFSETS.map((o) => o.ms));
const offsetOf = (key) => OFFSETS.find((o) => o.key === key) || null;

// The instant a reminder becomes due: the appointment start, less the offset.
function dueAtFor(requestedDatetime, offsetMs) {
  return new Date(new Date(requestedDatetime).getTime() - offsetMs);
}

// From when is this booking allowed to send reminders? Not before it existed, and not before it
// was confirmed, because an unconfirmed booking is not an appointment yet.
function eligibleFrom(booking) {
  const created = new Date(booking.createdAt || 0).getTime();
  const confirmed = booking.confirmedAt ? new Date(booking.confirmedAt).getTime() : created;
  return new Date(Math.max(created, confirmed));
}

// Which offsets should go out for this booking right now?
// alreadySent: the offset keys already recorded against the booking.
// Pure: no database, no clock of its own.
function dueOffsets(booking, now = new Date(), alreadySent = []) {
  if (!booking || booking.status !== "CONFIRMED") return [];
  const start = new Date(booking.requestedDatetime).getTime();
  const t = new Date(now).getTime();
  if (!Number.isFinite(start) || start <= t) return []; // already started, or no usable time
  const from = eligibleFrom(booking).getTime();
  const sent = new Set(alreadySent);
  return OFFSETS.filter((o) => {
    if (sent.has(o.key)) return false; // already sent: never twice
    const due = start - o.ms;
    if (due > t) return false; // not due yet
    if (due < from) return false; // the moment passed before this booking was confirmed
    return true;
  }).map((o) => o.key);
}

// ---- the database side ----

// Writes the BookingReminder row first and only then sends, so the row is the claim.
// Returns the sendEmail result, or null when another tick had already claimed this offset.
async function claimAndSend(booking, offsetKey, now = new Date()) {
  const offset = offsetOf(offsetKey);
  if (!offset) return null;

  let claim;
  try {
    claim = await prisma.bookingReminder.create({
      data: {
        bookingId: booking.id,
        offset: offset.key,
        dueAt: dueAtFor(booking.requestedDatetime, offset.ms),
        sentAt: now,
        status: "PENDING",
      },
    });
  } catch (err) {
    // P2002 is the unique index on (bookingId, offset): someone else got there first.
    if (err && err.code === "P2002") return null;
    throw err;
  }

  const data = bookingToEmailData(booking);
  const { subject, html } = reminderEmail({ ...data, lead: offset.lead, subject: offset.subject });
  const result = await sendEmail({
    to: data.to, toName: data.name, subject, html,
    type: "REMINDER", bookingId: booking.id,
    skipReason: "This booking has no email address on file.",
  });

  // Record how it went. The claim stands either way: a failed reminder is not retried, so a
  // client can never get the same reminder twice. The Email Log holds the reason.
  try {
    await prisma.bookingReminder.update({ where: { id: claim.id }, data: { status: result.status } });
  } catch (err) {
    console.error("[reminders] could not record the outcome:", describeError(err));
  }
  return result;
}

// One pass. Looks at every confirmed booking starting between now and the longest offset ahead,
// and sends whatever is due. Never throws: the job must survive a bad row.
async function tick(now = new Date()) {
  const t = new Date(now);
  const summary = { considered: 0, sent: 0, failed: 0, skipped: 0, claimed: 0 };

  const bookings = await prisma.booking.findMany({
    where: {
      status: "CONFIRMED",
      requestedDatetime: { gt: t, lte: new Date(t.getTime() + LONGEST_MS) },
    },
    include: { treatment: true, specialist: true, member: { select: MEMBER_QUEUE_FIELDS } },
    orderBy: { requestedDatetime: "asc" },
  });

  for (const booking of bookings) {
    summary.considered++;
    try {
      const existing = await prisma.bookingReminder.findMany({
        where: { bookingId: booking.id },
        select: { offset: true },
      });
      const due = dueOffsets(booking, t, existing.map((r) => r.offset));
      for (const key of due) {
        const result = await claimAndSend(booking, key, t);
        if (!result) continue; // another tick claimed it
        summary.claimed++;
        if (result.status === "SENT") summary.sent++;
        else if (result.status === "FAILED") summary.failed++;
        else summary.skipped++;
      }
    } catch (err) {
      console.error("[reminders] booking could not be processed:", describeError(err));
    }
  }
  return summary;
}

module.exports = {
  OFFSETS, OFFSET_KEYS, LONGEST_MS, HOUR_MS, DAY_MS,
  offsetOf, dueAtFor, eligibleFrom, dueOffsets, claimAndSend, tick,
};
