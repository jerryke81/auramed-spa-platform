// Two friendly emails to the client themself: a welcome when they register, and a "request received" when they
// submit a booking request. Both go to the client's own email only, are logged by sendEmail, respect EMAIL_ENABLED,
// and never throw: the caller does not await them, so registration and booking can never be slowed or failed by email.
const { sendEmail } = require("./email");
const { welcomeEmail, requestReceivedEmail } = require("./emailTemplates");
const { describeError } = require("./safeLog");

async function notifyWelcome(member) {
  try {
    const { subject, html } = welcomeEmail({ name: `${member.firstName} ${member.lastName}`.trim() });
    return await sendEmail({ to: member.email, toName: `${member.firstName} ${member.lastName}`.trim(), subject, html, type: "WELCOME" });
  } catch (err) {
    console.error("[email] WELCOME:", describeError(err));
    return { status: "FAILED" };
  }
}

// booking: the saved booking; client: { firstName, lastName, email }; treatmentName: string
async function notifyRequestReceived(booking, client, treatmentName) {
  try {
    const name = `${client.firstName} ${client.lastName}`.trim();
    const { subject, html } = requestReceivedEmail({ name, treatmentName, requestedDatetime: booking.requestedDatetime });
    return await sendEmail({ to: client.email, toName: name, subject, html, type: "REQUEST_RECEIVED", bookingId: booking.id });
  } catch (err) {
    console.error("[email] REQUEST_RECEIVED:", describeError(err));
    return { status: "FAILED" };
  }
}

module.exports = { notifyWelcome, notifyRequestReceived };
