// Emails after a reschedule: the customer, the assigned specialist and the staff.
// Never throws and never blocks the reschedule. Each recipient gets their own email
// (no CC/BCC), logged in EmailLog with type RESCHEDULED. sendEmail respects EMAIL_ENABLED.
const prisma = require("./prisma");
const { sendEmail } = require("./email");
const { bookingToEmailData, rescheduledEmail, rescheduledStaffEmail } = require("./emailTemplates");
const { nameWithInitial, dedupeRecipients } = require("./staffNotify");

const SITE = () => (process.env.ADMIN_SITE_URL || "https://auramedspaandwellness.com").replace(/\/+$/, "");
const BY = { CLIENT: "the client", STAFF: "our staff", SUPER_ADMIN: "our staff", SPECIALIST: "the specialist" };

// actor: { role, id }
async function notifyRescheduled(bookingId, oldDatetime, newDatetime, actor) {
  try {
    const booking = await prisma.booking.findUnique({
      where: { id: bookingId },
      include: {
        treatment: true,
        specialist: true,
        member: { select: { firstName: true, lastName: true, email: true } },
      },
    });
    if (!booking) return;
    const base = { type: "RESCHEDULED", bookingId: booking.id, sentById: actor.role === "CLIENT" ? null : actor.id };

    // 1. The customer.
    const data = bookingToEmailData(booking);
    const c = rescheduledEmail({ ...data, oldDatetime, newDatetime });
    await sendEmail({ ...base, to: data.to, toName: data.name, subject: c.subject, html: c.html });

    // 2. Staff (not the person who made the change) and the assigned specialist.
    const label = nameWithInitial(data.name);
    const admins = await prisma.adminUser.findMany({
      where: { role: { in: ["SUPER_ADMIN", "STAFF"] } }, select: { id: true, name: true, email: true },
    });
    const staff = admins.filter((a) => a.id !== actor.id);
    const recipients = [...staff];
    if (booking.specialist && actor.role !== "SPECIALIST") {
      recipients.push({ id: "specialist", name: booking.specialist.name, email: booking.specialist.email });
    }
    for (const r of dedupeRecipients(recipients)) {
      const m = rescheduledStaffEmail({
        recipientName: r.name, customerLabel: label, treatmentName: booking.treatment && booking.treatment.name,
        oldDatetime, newDatetime, byLabel: BY[actor.role] || "our team",
        scheduleUrl: `${SITE()}/admin/schedule.html`,
      });
      await sendEmail({ ...base, to: r.email, toName: r.name, subject: m.subject, html: m.html, skipReason: `${r.name || "A recipient"} has no email address on file.` });
    }
  } catch (err) {
    console.error("[email] RESCHEDULED failed to prepare:", err.message);
  }
}

module.exports = { notifyRescheduled };
