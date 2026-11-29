// Deposits at booking. The generic payment machinery (start, capture once, refund, fail-and-refund) is in
// onlinePayments.js and is shared with gift cards and shop orders; this file holds what is specific to a deposit.
//
// Flow (PAYMENTS_ENABLED on): quote -> start (server validates the request, works out the amounts, keeps the request body
// as a draft on a PENDING Payment, creates the PayPal order) -> the client pays on PayPal -> PayPal returns the browser here
// and/or sends a webhook -> captureDeposit() captures, checks the amount, and ONLY THEN creates the booking.
// Amounts come from the server's own tables, never from the browser.
const prisma = require("./prisma");
const coupons = require("./coupons");
const op = require("./onlinePayments");
const { prepareBookingRequest, createBookingRequest } = require("./bookingRequest");
const { createNotice } = require("./notices");
const { paymentsEnabled, toCents, depositAmounts, usd, DEPOSIT_PERCENT } = require("./paymentRules");
const paypal = require("./paypal");

const amountView = (a) => ({
  priceUsd: usd(a.priceCents), discountUsd: usd(a.discountCents), depositUsd: usd(a.depositCents), balanceUsd: usd(a.balanceCents),
  depositPercent: DEPOSIT_PERCENT,
});

// What a client may see: figures for their own booking, never anything about costs or margins.
async function quote(treatmentId, couponCode) {
  const treatment = typeof treatmentId === "string" ? await prisma.treatment.findUnique({ where: { id: treatmentId }, select: { id: true, name: true, costUsd: true } }) : null;
  if (!treatment) return { error: { status: 400, body: { error: "Please choose a treatment." } } };
  let percent = 0, coupon = null;
  if (couponCode && String(couponCode).trim()) {
    const found = await coupons.peek(couponCode);
    if (found.error) return { error: { status: 400, body: { error: found.error, code: "COUPON" } } };
    coupon = found.coupon; percent = coupon.percent;
  }
  const amounts = depositAmounts(toCents(treatment.costUsd), percent);
  return { treatment, coupon, amounts };
}

function draftOf(body) {
  const b = body || {};
  return {
    treatmentId: b.treatmentId, requestedDate: b.requestedDate, requestedTime: b.requestedTime, requestedDatetime: b.requestedDatetime,
    notificationChannel: b.notificationChannel, notes: b.notes, referredBy: b.referredBy, questionnaire: b.questionnaire,
  };
}

// -> { error: {status, body} } | { mode: "PAYPAL", approvalUrl, amounts, paymentId } | { mode: "NO_DEPOSIT", booking, amounts }
async function startDeposit(memberId, body, req) {
  if (!paymentsEnabled()) return { error: { status: 404, body: { error: "Online payments are not switched on." } } };
  if (!paypal.configured()) return { error: { status: 503, body: { error: "We cannot take payments just now. Please try again later or call us." } } };

  const prep = await prepareBookingRequest(memberId, body);
  if (prep.error) return prep;
  const q = await quote(body && body.treatmentId, body && body.couponCode);
  if (q.error) return q;
  const { amounts, coupon } = q;

  // A deposit of nothing (a free treatment, or a 100% coupon) has nothing to pay: the request is created straight away.
  if (amounts.depositCents <= 0) {
    const holder = `nodeposit:${memberId}:${Date.now()}`;
    if (coupon) {
      const r = await coupons.reserve(coupon.code, holder);
      if (r.error) return { error: { status: 400, body: { error: r.error, code: "COUPON" } } };
    }
    const made = await createBookingRequest(prep.prepared, {
      onCreated: (tx, booking) => (coupon ? coupons.redeem(coupon.id, holder, { memberId, forType: "BOOKING", forId: booking.id }, tx) : null),
    });
    if (made.error) { if (coupon) await coupons.release(coupon.id, holder); return made; }
    return { mode: "NO_DEPOSIT", booking: made.booking, amounts };
  }

  const started = await op.startPayment({
    kind: "DEPOSIT", memberId, amountCents: amounts.depositCents, description: `AuraMed deposit, ${prep.prepared.treatment.name}`,
    draft: draftOf(body), priceCents: amounts.priceCents, discountCents: amounts.discountCents, coupon,
    returnPath: "/api/payments/deposit/return", cancelPath: "/api/payments/deposit/cancel", req,
  });
  if (started.error) return started;
  return { mode: "PAYPAL", approvalUrl: started.approvalUrl, amounts, paymentId: started.payment.id };
}

// The paid deposit becomes an appointment request, once. (Called by captureAndFinish with the lock held.)
async function finishPaid(p) {
  let body;
  try { body = JSON.parse(p.draft); } catch (e) { return { fail: "its details were lost" }; }
  const prep = await prepareBookingRequest(p.memberId, body);
  if (prep.error) return { fail: prep.error.body.error || "the request is no longer valid" };
  const made = await createBookingRequest(prep.prepared, {
    onCreated: async (tx, booking) => {
      await tx.payment.update({ where: { id: p.id }, data: { bookingId: booking.id, draft: null, draftExpiresAt: null } });
      if (p.couponId) await coupons.redeem(p.couponId, p.id, { memberId: p.memberId, forType: "BOOKING", forId: booking.id }, tx);
    },
  });
  if (made.error) {
    // Most likely a temporary database problem. Keep the payment and the draft: a repeat of the return or webhook retries it.
    await createNotice({ kind: "PAYMENT_ATTENTION", audience: "SUPER_ADMIN", title: "A deposit was paid but the request is not saved yet", body: "We will keep trying when PayPal confirms again. If it does not appear in the Booking Queue, please check the Payments page.", link: "/admin/payments.html" });
    return { state: "PAID_PENDING" };
  }
  return { state: "PAID", bookingId: made.booking.id };
}
op.registerFinisher("DEPOSIT", finishPaid);

const captureDeposit = (orderId) => op.captureAndFinish(orderId, "DEPOSIT");

// The admin declined a request: the deposit goes back in full. Safe to repeat: declining again retries a failed refund.
// -> { status: "NONE" | "REFUNDED" | "FAILED", cents, error? }
async function refundDepositOnDecline(bookingId, byId) {
  const p = await prisma.payment.findFirst({ where: { bookingId, kind: "DEPOSIT" } });
  if (!p || !["PAID", "PARTIALLY_REFUNDED"].includes(p.status)) return { status: "NONE", cents: 0 };
  const remaining = (p.amountCents || 0) - (p.refundedCents || 0);
  if (remaining <= 0) return { status: "NONE", cents: 0 };
  const r = await op.refundPayment(p, remaining, { requestKey: `decline:${bookingId}`, reason: "DECLINED", note: "Your appointment request was declined, so your deposit is refunded.", byId });
  if (r.ok) return { status: "REFUNDED", cents: r.cents, already: !!r.already };
  await prisma.payment.update({ where: { id: p.id }, data: { note: `Refund after decline failed: ${r.error}`.slice(0, 500) } });
  await createNotice({ kind: "PAYMENT_ATTENTION", audience: "SUPER_ADMIN", title: "A deposit refund failed", body: `A request was declined but its deposit could not be refunded (${r.error}). Decline it again to retry, or refund it in PayPal.`, link: "/admin/payments.html" });
  return { status: "FAILED", cents: remaining, error: r.error };
}

module.exports = {
  amountView, quote, startDeposit, captureDeposit, refundDepositOnDecline,
  cancelDeposit: op.cancelPayment, failDeposit: op.failPayment, expireStale: op.expireStale,
  refundPayment: op.refundPayment, DRAFT_MINUTES: op.DRAFT_MINUTES,
};
