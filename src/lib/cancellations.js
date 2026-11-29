// Cancellation requests. A client can ASK to cancel (only while the appointment is at least 48 hours away); nothing is
// cancelled until the Super Admin confirms. On confirm the booking is cancelled and the client is refunded the deposit
// less 10% of the deposit, through PayPal. If PayPal fails, the Super Admin is told and the booking stays as it was.
const prisma = require("./prisma");
const { sendEmail } = require("./email");
const { refundPayment } = require("./deposits");
const { createNotice, emailAdmins, SITE } = require("./notices");
const { cancellationConfirmedEmail, cancellationRejectedEmail, cancellationRequestAdminEmail } = require("./emailTemplates");
const { paymentsEnabled, cancellationRefund, cancellationEligibility, usd, CANCEL_FEE_PERCENT, CANCEL_WINDOW_HOURS } = require("./paymentRules");
const { describeError } = require("./safeLog");

const OPEN = ["PENDING", "CONFIRMED"]; // booking statuses that can still be cancelled

async function depositFor(bookingId) {
  const p = await prisma.payment.findFirst({ where: { bookingId, kind: "DEPOSIT" } });
  if (!p || !["PAID", "PARTIALLY_REFUNDED"].includes(p.status)) return { payment: null, basisCents: 0, remainingCents: 0 };
  return { payment: p, basisCents: p.amountCents || 0, remainingCents: (p.amountCents || 0) - (p.refundedCents || 0) };
}

// The refund figure for a booking's deposit: deposit minus 10% of the deposit, never more than is left to refund.
function refundFigures(d) {
  const c = cancellationRefund(d.basisCents);
  const refundCents = Math.min(c.refundCents, Math.max(0, d.remainingCents));
  return { depositCents: d.basisCents, feeCents: c.feeCents, refundCents };
}

// What a client sees for each of their own bookings. A booking with a pending request cannot be asked about again.
async function clientCancelInfo(booking, now = new Date()) {
  if (!paymentsEnabled()) return { available: false };
  const open = await prisma.cancellationRequest.findFirst({ where: { bookingId: booking.id, status: "PENDING" } });
  if (open) return { available: true, canRequest: false, requested: true };
  const e = cancellationEligibility(booking, now);
  if (!e.ok) return { available: true, canRequest: false, requested: false, reason: e.reason };
  const f = refundFigures(await depositFor(booking.id));
  return { available: true, canRequest: true, requested: false, refundUsd: f.depositCents ? usd(f.refundCents) : null, feeUsd: f.depositCents ? usd(f.feeCents) : null, feePercent: CANCEL_FEE_PERCENT };
}

// -> { error: { status, body } } | { ok: true, refundUsd }
async function requestCancellation(memberId, bookingId, now = new Date()) {
  if (!paymentsEnabled()) return { error: { status: 404, body: { error: "Cancelling online is not available." } } };
  const booking = await prisma.booking.findFirst({ where: { id: bookingId, memberId }, include: { treatment: true, member: { select: { firstName: true, lastName: true } } } });
  if (!booking) return { error: { status: 404, body: { error: "We could not find that appointment." } } };
  const e = cancellationEligibility(booking, now);
  if (!e.ok) {
    return { error: { status: 409, body: e.reason === "TOO_LATE"
      ? { error: `Appointments less than ${CANCEL_WINDOW_HOURS} hours away cannot be cancelled online. You can still reschedule it once, or call us and we will gladly help.`, code: "TOO_LATE" }
      : { error: "This appointment can no longer be cancelled.", code: "STATUS" } } };
  }
  const d = await depositFor(booking.id);
  const f = refundFigures(d);
  let created;
  try {
    created = await prisma.cancellationRequest.create({ data: { bookingId: booking.id, memberId, depositCents: f.depositCents, openKey: booking.id } });
  } catch (err) {
    if (err && err.code !== "P2002") throw err; // only a duplicate means 'already asked'
    return { error: { status: 409, body: { error: "You have already asked us to cancel this appointment. We will be in touch soon." } } };
  }
  const name = `${booking.member.firstName} ${booking.member.lastName}`.trim();
  await createNotice({
    kind: "CANCELLATION_REQUEST", audience: "SUPER_ADMIN", title: "Cancellation request",
    body: `${name} has asked to cancel ${booking.treatment ? booking.treatment.name : "an appointment"}. Nothing is cancelled until you confirm.`, link: "/admin/cancellations.html",
  });
  emailAdmins({
    roles: ["SUPER_ADMIN"], type: "CANCELLATION_REQUEST", bookingId: booking.id,
    ...cancellationRequestAdminEmail({ name, treatmentName: booking.treatment && booking.treatment.name, requestedDatetime: booking.requestedDatetime, refundUsd: f.depositCents ? usd(f.refundCents) : null, adminUrl: `${SITE()}/admin/cancellations.html` }),
  }).catch(() => {});
  return { ok: true, requestId: created.id, refundUsd: f.depositCents ? usd(f.refundCents) : null };
}

// The Super Admin's list, each pending request with the exact refund shown before they confirm.
async function listRequests(status) {
  const where = status === "PENDING" ? { status: "PENDING" } : {};
  const rows = await prisma.cancellationRequest.findMany({ where, orderBy: { requestedAt: "desc" }, take: 200 });
  const items = [];
  for (const r of rows) {
    const booking = await prisma.booking.findUnique({ where: { id: r.bookingId }, include: { treatment: true, member: { select: { firstName: true, lastName: true, email: true } } } });
    const decidedBy = r.decidedById ? await prisma.adminUser.findUnique({ where: { id: r.decidedById }, select: { name: true } }) : null;
    let f;
    if (r.status === "PENDING") f = refundFigures(await depositFor(r.bookingId));
    else { const fee = cancellationRefund(r.depositCents); f = { depositCents: r.depositCents, feeCents: fee.feeCents, refundCents: r.refundCents }; }
    items.push({
      id: r.id, status: r.status, requestedAt: new Date(r.requestedAt).toISOString(),
      decidedAt: r.decidedAt ? new Date(r.decidedAt).toISOString() : null, decidedBy: decidedBy ? decidedBy.name : null,
      lastError: r.lastError || null, decisionNote: r.decisionNote || null,
      client: booking && booking.member ? { name: `${booking.member.firstName} ${booking.member.lastName}`.trim(), email: booking.member.email } : null,
      booking: booking ? { id: booking.id, status: booking.status, treatment: booking.treatment ? booking.treatment.name : null, requestedDatetime: new Date(booking.requestedDatetime).toISOString() } : null,
      depositUsd: usd(f.depositCents), feeUsd: usd(f.feeCents), refundUsd: usd(f.refundCents), feePercent: CANCEL_FEE_PERCENT, hasDeposit: f.depositCents > 0,
    });
  }
  return items;
}

async function emailClient(booking, type, tpl) {
  try {
    const m = booking.member;
    const { subject, html } = tpl;
    await sendEmail({ to: m.email, toName: `${m.firstName} ${m.lastName}`.trim(), subject, html, type, bookingId: booking.id });
  } catch (err) {
    console.error(`[email] ${type}:`, describeError(err));
  }
}

// -> { error: { status, body } } | { ok: true, refundUsd }
async function confirmRequest(id, admin) {
  const r = await prisma.cancellationRequest.findUnique({ where: { id } });
  if (!r) return { error: { status: 404, body: { error: "We could not find that request." } } };
  if (r.status !== "PENDING") return { error: { status: 409, body: { error: "This request has already been decided." } } };
  const booking = await prisma.booking.findUnique({ where: { id: r.bookingId }, include: { treatment: true, member: { select: { firstName: true, lastName: true, email: true } } } });
  if (!booking) return { error: { status: 404, body: { error: "We could not find the appointment." } } };
  if (!OPEN.includes(booking.status)) return { error: { status: 409, body: { error: `This appointment is already ${booking.status.toLowerCase()}, so it cannot be cancelled.` } } };

  const d = await depositFor(booking.id);
  const f = refundFigures(d);
  if (f.refundCents > 0) {
    const out = await refundPayment(d.payment, f.refundCents, {
      requestKey: `cancel:${r.id}`, reason: "CANCELLATION", byId: admin.id,
      note: `Refund for your cancelled appointment: your deposit less ${CANCEL_FEE_PERCENT}%.`,
    });
    if (!out.ok) {
      // Shown to the admin, and the booking stays exactly as it was.
      await prisma.cancellationRequest.update({ where: { id: r.id }, data: { lastError: String(out.error).slice(0, 500) } });
      return { error: { status: 502, body: { error: `PayPal could not refund this deposit: ${out.error} The appointment has NOT been cancelled. You can try again.`, code: "REFUND_FAILED" } } };
    }
  }

  let decided = false;
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.cancellationRequest.updateMany({
      where: { id: r.id, status: "PENDING" },
      data: { status: "CONFIRMED", openKey: null, refundCents: f.refundCents, decidedById: admin.id, decidedAt: new Date(), lastError: null },
    });
    if (!count) return;
    decided = true;
    await tx.booking.updateMany({ where: { id: booking.id, status: { in: OPEN } }, data: { status: "CANCELLED" } });
  });
  if (!decided) return { error: { status: 409, body: { error: "This request has already been decided." } } };

  emailClient(booking, "CANCELLATION_CONFIRMED", cancellationConfirmedEmail({
    name: `${booking.member.firstName} ${booking.member.lastName}`.trim(), treatmentName: booking.treatment && booking.treatment.name,
    requestedDatetime: booking.requestedDatetime, refundUsd: f.refundCents > 0 ? usd(f.refundCents) : null, feeUsd: usd(f.feeCents), feePercent: CANCEL_FEE_PERCENT,
  })).catch(() => {});
  return { ok: true, refundUsd: usd(f.refundCents), feeUsd: usd(f.feeCents) };
}

async function rejectRequest(id, admin, note) {
  const r = await prisma.cancellationRequest.findUnique({ where: { id } });
  if (!r) return { error: { status: 404, body: { error: "We could not find that request." } } };
  const { count } = await prisma.cancellationRequest.updateMany({
    where: { id, status: "PENDING" },
    data: { status: "REJECTED", openKey: null, decidedById: admin.id, decidedAt: new Date(), decisionNote: note ? String(note).slice(0, 1000) : null },
  });
  if (!count) return { error: { status: 409, body: { error: "This request has already been decided." } } };
  const booking = await prisma.booking.findUnique({ where: { id: r.bookingId }, include: { treatment: true, member: { select: { firstName: true, lastName: true, email: true } } } });
  if (booking) {
    emailClient(booking, "CANCELLATION_REJECTED", cancellationRejectedEmail({
      name: `${booking.member.firstName} ${booking.member.lastName}`.trim(), treatmentName: booking.treatment && booking.treatment.name, requestedDatetime: booking.requestedDatetime,
    })).catch(() => {});
  }
  return { ok: true };
}

module.exports = { clientCancelInfo, requestCancellation, listRequests, confirmRequest, rejectRequest, refundFigures, depositFor };
