// Staff notification emails. Every function here swallows its own errors: a
// notification problem must never fail or slow down the booking flow itself.
// Each recipient gets an individual email (no CC/BCC), so addresses are never shared.

const prisma = require("./prisma");
const { sendEmail } = require("./email");
const { newRequestStaffEmail, bookingAssignedSpecialistEmail, newOrderStaffEmail } = require("./emailTemplates");

const SITE = () => (process.env.ADMIN_SITE_URL || "https://auramedspaandwellness.com").replace(/\/+$/, "");

// "Jane Doe" -> "Jane D."  ;  "Jane" -> "Jane"
function nameWithInitial(full) {
  const parts = String(full || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "A customer";
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`;
}

// One entry per distinct address (case-insensitive). People without an address are
// kept (once each, by id) so the caller can log them as SKIPPED.
function dedupeRecipients(list) {
  const seen = new Set();
  const out = [];
  for (const r of list) {
    const email = String(r.email || "").trim();
    const key = email ? `e:${email.toLowerCase()}` : `n:${r.id || r.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...r, email });
  }
  return out;
}

async function customerName(booking) {
  if (booking.guestName) return booking.guestName;
  if (booking.memberId) {
    const m = await prisma.member.findUnique({ where: { id: booking.memberId }, select: { firstName: true, lastName: true } });
    if (m) return `${m.firstName} ${m.lastName}`;
  }
  return "";
}

// Customer submitted a request: tell everyone who can see the Booking Queue.
async function notifyNewRequest(booking) {
  try {
    const [treatment, name, admins] = await Promise.all([
      prisma.treatment.findUnique({ where: { id: booking.treatmentId }, select: { name: true } }),
      customerName(booking),
      prisma.adminUser.findMany({ where: { role: { in: ["SUPER_ADMIN", "STAFF"] } }, select: { id: true, name: true, email: true } }),
    ]);
    const { subject, html } = newRequestStaffEmail({
      name,
      treatmentName: treatment && treatment.name,
      requestedDatetime: booking.requestedDatetime,
      adminUrl: `${SITE()}/admin/bookings.html`,
    });
    for (const r of dedupeRecipients(admins)) {
      await sendEmail({
        to: r.email, toName: r.name, subject, html, type: "NEW_REQUEST_STAFF", bookingId: booking.id,
        skipReason: `${r.name || "A staff login"} has no email address on their login.`,
      });
    }
  } catch (err) {
    console.error("[email] NEW_REQUEST_STAFF failed to prepare:", err.message);
  }
}

// A booking was really confirmed: tell the assigned specialist.
async function notifySpecialistAssigned(bookingId, sentById) {
  try {
    const booking = await prisma.booking.findUnique({
      where: { id: bookingId },
      include: {
        treatment: { select: { name: true } },
        specialist: { select: { name: true, email: true } },
        member: { select: { firstName: true, lastName: true } },
      },
    });
    if (!booking) return;
    const base = { type: "BOOKING_ASSIGNED_SPECIALIST", bookingId: booking.id, sentById };
    if (!booking.specialist) {
      await sendEmail({ ...base, to: "", subject: "A confirmed booking has been assigned to you", html: "", skipReason: "No specialist is assigned to this booking." });
      return;
    }
    const label = nameWithInitial(booking.guestName || (booking.member && `${booking.member.firstName} ${booking.member.lastName}`));
    const { subject, html } = bookingAssignedSpecialistEmail({
      specialistName: booking.specialist.name,
      customerLabel: label,
      treatmentName: booking.treatment && booking.treatment.name,
      requestedDatetime: booking.requestedDatetime,
      scheduleUrl: `${SITE()}/admin/schedule.html`,
    });
    const [r] = dedupeRecipients([{ id: "specialist", name: booking.specialist.name, email: booking.specialist.email }]);
    await sendEmail({
      ...base, to: r.email, toName: r.name, subject, html,
      skipReason: `${r.name} has no email address on their specialist profile.`,
    });
  } catch (err) {
    console.error("[email] BOOKING_ASSIGNED_SPECIALIST failed to prepare:", err.message);
  }
}

// A shop order was paid: tell the same people as for a new booking request. d: { clientName, fulfilment, regionName, items }. No amounts.
async function notifyNewOrder(d) {
  try {
    const admins = await prisma.adminUser.findMany({ where: { role: { in: ["SUPER_ADMIN", "STAFF"] } }, select: { id: true, name: true, email: true } });
    const { subject, html } = newOrderStaffEmail({ ...d, adminUrl: `${SITE()}/admin/orders.html` });
    for (const r of dedupeRecipients(admins)) {
      await sendEmail({ to: r.email, toName: r.name, subject, html, type: "NEW_ORDER_STAFF", skipReason: `${r.name || "A staff login"} has no email address on their login.` });
    }
  } catch (err) {
    console.error("[email] NEW_ORDER_STAFF failed to prepare:", err.message);
  }
}

module.exports = { notifyNewRequest, notifySpecialistAssigned, notifyNewOrder, nameWithInitial, dedupeRecipients };
