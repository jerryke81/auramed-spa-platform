// The thank-you note, sent when staff or the specialist marks a booking complete at checkout.
// One per booking: shouldSendThankYou() checks the Email Log before anything is sent.
// Sent through sendEmail (type THANK_YOU), so EMAIL_ENABLED is respected and every attempt is
// logged. It never throws: marking a session complete must never fail or wait because of email.
const prisma = require("./prisma");
const { sendEmail } = require("./email");
const { bookingToEmailData, thankYouEmail } = require("./emailTemplates");
const { describeError } = require("./safeLog");
const { MEMBER_QUEUE_FIELDS } = require("./clientFields");

// Pure: should a thank-you go out for this booking?
// logs: the booking's Email Log rows (type and status is all this needs).
// A booking that already had one SENT never gets another. A FAILED or SKIPPED attempt does not
// block a later one, so a send that failed while email was off can still go out afterwards.
function shouldSendThankYou(booking, logs = []) {
  if (!booking || booking.status !== "COMPLETED") return { send: false, reason: "not-complete" };
  const already = (logs || []).some((l) => l && l.type === "THANK_YOU" && l.status === "SENT");
  if (already) return { send: false, reason: "already-sent" };
  return { send: true, reason: null };
}

async function sendThankYou(bookingId, sentById) {
  try {
    const booking = await prisma.booking.findUnique({
      where: { id: bookingId },
      include: { treatment: true, specialist: true, member: { select: MEMBER_QUEUE_FIELDS } },
    });
    const logs = await prisma.emailLog.findMany({
      where: { bookingId, type: "THANK_YOU" },
      select: { type: true, status: true },
    });
    const decision = shouldSendThankYou(booking, logs);
    if (!decision.send) return { status: "SKIPPED", reason: decision.reason };

    const data = bookingToEmailData(booking);
    const { subject, html } = thankYouEmail({ name: data.name, treatmentName: data.treatmentName });
    return await sendEmail({
      to: data.to, toName: data.name, subject, html,
      type: "THANK_YOU", bookingId, sentById,
      skipReason: "This booking has no email address on file.",
    });
  } catch (err) {
    console.error("[email] THANK_YOU could not be prepared:", describeError(err));
    return { status: "FAILED", error: "could not prepare" };
  }
}

module.exports = { sendThankYou, shouldSendThankYou };
