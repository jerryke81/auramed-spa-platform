// Deposits at booking, refunds, and the idempotent capture that turns a paid deposit into an appointment request.
//
// Flow (PAYMENTS_ENABLED on):  quote -> start (server validates the request, works out the amounts, keeps the request
// body as a draft on a PENDING Payment, creates the PayPal order) -> the client pays on PayPal -> PayPal returns the browser
// here and/or sends a webhook -> captureDeposit() captures, checks the amount, and ONLY THEN creates the booking.
// Both the return and the webhook may arrive, in any order and more than once: the first caller to flip the Payment to PAID
// wins, everyone else gets the same answer. Amounts come from the server's own tables, never from the browser.
const prisma = require("./prisma");
const paypal = require("./paypal");
const coupons = require("./coupons");
const { prepareBookingRequest, createBookingRequest } = require("./bookingRequest");
const { createNotice } = require("./notices");
const { describeError } = require("./safeLog");
const { paymentsEnabled, toCents, depositAmounts, usd, DEPOSIT_PERCENT } = require("./paymentRules");

const DRAFT_MINUTES = 60;   // how long the client has on PayPal before the request is dropped and the coupon freed
const LOCK_SECONDS = 120;   // while one caller is creating the booking, no one else tries

const site = (req) => (process.env.SITE_URL || process.env.CLIENT_ORIGIN || (req ? `${req.protocol}://${req.get("host")}` : "")).replace(/\/$/, "");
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

// Payments that were never paid are dropped after DRAFT_MINUTES: the health answers in the draft are not kept, and
// the coupon is freed. Done lazily whenever a client starts a new deposit.
async function expireStale(memberId, now = new Date()) {
  const stale = await prisma.payment.findMany({ where: { memberId, kind: "DEPOSIT", status: "PENDING", draftExpiresAt: { lt: now } } });
  for (const p of stale) {
    const { count } = await prisma.payment.updateMany({ where: { id: p.id, status: "PENDING" }, data: { status: "EXPIRED", draft: null, draftExpiresAt: null, note: "Not paid in time" } });
    if (count) await coupons.release(p.couponId, p.id);
  }
}

function draftOf(body) {
  const b = body || {};
  return JSON.stringify({
    treatmentId: b.treatmentId, requestedDate: b.requestedDate, requestedTime: b.requestedTime, requestedDatetime: b.requestedDatetime,
    notificationChannel: b.notificationChannel, notes: b.notes, referredBy: b.referredBy, questionnaire: b.questionnaire,
  });
}

// -> { error: {status, body} } | { mode: "PAYPAL", approvalUrl, amounts, paymentId } | { mode: "NO_DEPOSIT", booking, amounts }
async function startDeposit(memberId, body, req) {
  if (!paymentsEnabled()) return { error: { status: 404, body: { error: "Online payments are not switched on." } } };
  if (!paypal.configured()) return { error: { status: 503, body: { error: "We cannot take payments just now. Please try again later or call us." } } };
  await expireStale(memberId);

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

  const payment = await prisma.payment.create({
    data: {
      kind: "DEPOSIT", memberId, provider: "paypal", status: "PENDING", currency: "USD",
      amountCents: amounts.depositCents, amountUsd: Number(usd(amounts.depositCents)),
      priceCents: amounts.priceCents, discountCents: amounts.discountCents, couponId: coupon ? coupon.id : null,
      draft: draftOf(body), draftExpiresAt: new Date(Date.now() + DRAFT_MINUTES * 60e3),
    },
  });
  if (coupon) {
    const r = await coupons.reserve(coupon.code, payment.id);
    if (r.error) {
      await prisma.payment.update({ where: { id: payment.id }, data: { status: "FAILED", draft: null, draftExpiresAt: null, note: "Coupon was taken" } });
      return { error: { status: 400, body: { error: r.error, code: "COUPON" } } };
    }
  }
  try {
    const base = site(req);
    const order = await paypal.createOrder({
      amountCents: amounts.depositCents, customId: payment.id, requestId: `order-${payment.id}`,
      description: `AuraMed deposit, ${prep.prepared.treatment.name}`,
      returnUrl: `${base}/api/payments/deposit/return`, cancelUrl: `${base}/api/payments/deposit/cancel`,
    });
    await prisma.payment.update({ where: { id: payment.id }, data: { providerRef: order.id } });
    return { mode: "PAYPAL", approvalUrl: order.approvalUrl, amounts, paymentId: payment.id };
  } catch (err) {
    console.error("[payments] could not start a PayPal order:", describeError(err));
    await prisma.payment.update({ where: { id: payment.id }, data: { status: "FAILED", draft: null, draftExpiresAt: null, note: "PayPal could not start the order" } });
    if (coupon) await coupons.release(coupon.id, payment.id);
    return { error: { status: 502, body: { error: "We could not start the payment. Please try again in a moment." } } };
  }
}

// The client closed the PayPal page without paying.
async function cancelDeposit(orderId) {
  const p = orderId ? await prisma.payment.findFirst({ where: { providerRef: orderId, kind: "DEPOSIT" } }) : null;
  if (!p || p.status !== "PENDING") return;
  const { count } = await prisma.payment.updateMany({ where: { id: p.id, status: "PENDING" }, data: { status: "EXPIRED", draft: null, draftExpiresAt: null, note: "Cancelled on PayPal" } });
  if (count) await coupons.release(p.couponId, p.id);
}

// ---------- refunds ----------

// Refunds `cents` of a captured payment through PayPal. requestKey makes it idempotent: repeating the same action
// never pays out twice (PayPal gets the same request id, and a stored refund with that key is returned as it was).
// -> { ok: true, cents, already?, status } | { ok: false, error }
async function refundPayment(payment, cents, { requestKey, reason, note, byId } = {}) {
  const prior = await prisma.paymentRefund.findUnique({ where: { requestKey } });
  if (prior) return { ok: true, already: true, cents: prior.amountCents, status: prior.status };
  const fresh = await prisma.payment.findUnique({ where: { id: payment.id } });
  const remaining = (fresh.amountCents || 0) - (fresh.refundedCents || 0);
  if (cents <= 0) return { ok: true, none: true, cents: 0 };
  if (cents > remaining) return { ok: false, error: "That is more than is left to refund on this payment." };
  if (!fresh.captureId) return { ok: false, error: "No PayPal capture is recorded for this payment, so it has to be refunded in PayPal." };

  let r;
  try {
    r = await paypal.refundCapture(fresh.captureId, cents, { requestId: requestKey, customId: requestKey, note });
  } catch (err) {
    console.error("[payments] refund call failed:", describeError(err));
    return { ok: false, error: "PayPal could not be reached to refund this payment." };
  }
  if (!r.ok) return { ok: false, error: r.error };

  try {
    await prisma.$transaction(async (tx) => {
      await tx.paymentRefund.create({ data: { paymentId: fresh.id, amountCents: cents, requestKey, paypalRefundId: r.refundId, status: r.status, reason: reason || "OTHER", createdById: byId || null } });
      await tx.payment.update({ where: { id: fresh.id }, data: { refundedCents: { increment: cents } } });
      const after = await tx.payment.findUnique({ where: { id: fresh.id } });
      await tx.payment.update({ where: { id: fresh.id }, data: { status: after.refundedCents >= after.amountCents ? "REFUNDED" : "PARTIALLY_REFUNDED" } });
    });
  } catch (err) {
    // The money has gone back but a repeat of this action may already have recorded it: treat that as done.
    if (!(await prisma.paymentRefund.findUnique({ where: { requestKey } }))) {
      console.error("[payments] refund was paid but not recorded:", describeError(err));
      await createNotice({ kind: "PAYMENT_ATTENTION", audience: "SUPER_ADMIN", title: "A refund was paid but not recorded", body: `PayPal refunded a payment (${requestKey}) but we could not save it. Please check the Payments page and PayPal.`, link: "/admin/payments.html" });
    }
  }
  return { ok: true, cents, status: r.status };
}

// The admin declined a request: the deposit goes back in full. Safe to repeat: declining again retries a failed refund.
// -> { status: "NONE" | "REFUNDED" | "FAILED", cents, error? }
async function refundDepositOnDecline(bookingId, byId) {
  const p = await prisma.payment.findFirst({ where: { bookingId, kind: "DEPOSIT" } });
  if (!p || !["PAID", "PARTIALLY_REFUNDED"].includes(p.status)) return { status: "NONE", cents: 0 };
  const remaining = (p.amountCents || 0) - (p.refundedCents || 0);
  if (remaining <= 0) return { status: "NONE", cents: 0 };
  const r = await refundPayment(p, remaining, { requestKey: `decline:${bookingId}`, reason: "DECLINED", note: "Your appointment request was declined, so your deposit is refunded.", byId });
  if (r.ok) return { status: "REFUNDED", cents: r.cents, already: !!r.already };
  await prisma.payment.update({ where: { id: p.id }, data: { note: `Refund after decline failed: ${r.error}`.slice(0, 500) } });
  await createNotice({ kind: "PAYMENT_ATTENTION", audience: "SUPER_ADMIN", title: "A deposit refund failed", body: `A request was declined but its deposit could not be refunded (${r.error}). Decline it again to retry, or refund it in PayPal.`, link: "/admin/payments.html" });
  return { status: "FAILED", cents: remaining, error: r.error };
}

// ---------- capture and finish ----------

// The request could not be created from a deposit that is already paid, so the money goes back in full.
async function failAndRefund(p, why) {
  const remaining = (p.amountCents || 0) - (p.refundedCents || 0);
  const r = await refundPayment(p, remaining, { requestKey: `autofail:${p.id}`, reason: "REQUEST_FAILED", note: "We could not create your appointment request, so your deposit is refunded." });
  await prisma.payment.update({ where: { id: p.id }, data: { draft: null, draftExpiresAt: null, note: `Request not created (${why}). ${r.ok ? "Refunded in full." : "Refund failed: " + r.error}`.slice(0, 500) } });
  await coupons.release(p.couponId, p.id);
  await createNotice({ kind: "PAYMENT_ATTENTION", audience: "SUPER_ADMIN", title: r.ok ? "A deposit was refunded: the request could not be created" : "A paid deposit has no request and the refund failed", body: r.ok ? `A deposit was paid but the request could not be created (${why}). It has been refunded in full.` : `A deposit was paid but the request could not be created (${why}), and the refund failed (${r.error}). Please refund it in PayPal.`, link: "/admin/payments.html" });
  return r.ok ? { state: "REFUNDED" } : { state: "REFUND_FAILED" };
}

// A payment that is PAID with no booking yet: create the booking, once. The caller must hold the lock.
async function finishPaid(p) {
  let body;
  try { body = JSON.parse(p.draft); } catch (e) { return failAndRefund(p, "its details were lost"); }
  const prep = await prepareBookingRequest(p.memberId, body);
  if (prep.error) return failAndRefund(p, prep.error.body.error || "the request is no longer valid");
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

// Captures the deposit for this PayPal order (if that has not happened yet) and creates the request. Safe to call any
// number of times, from the browser return and from the webhook. -> { state, bookingId?, error? }
async function captureDeposit(orderId) {
  const p = orderId ? await prisma.payment.findFirst({ where: { providerRef: String(orderId), kind: "DEPOSIT" } }) : null;
  if (!p) return { state: "UNKNOWN" };
  const now = new Date();

  if (p.status === "PAID") {
    if (p.bookingId) return { state: "PAID", bookingId: p.bookingId };
    // Paid but no request yet: retry, if nobody else is working on it right now.
    if (!p.draft) return { state: "PAID_PENDING" };
    const { count } = await prisma.payment.updateMany({
      where: { id: p.id, status: "PAID", bookingId: null, OR: [{ draftExpiresAt: null }, { draftExpiresAt: { lt: now } }] },
      data: { draftExpiresAt: new Date(now.getTime() + LOCK_SECONDS * 1e3) },
    });
    if (!count) return { state: "PAID_PENDING" };
    return finishPaid(p);
  }
  if (p.status !== "PENDING") return { state: p.status };

  let cap;
  try {
    cap = await paypal.captureOrder(p.providerRef, `capture-${p.id}`);
  } catch (err) {
    console.error("[payments] capture failed:", describeError(err));
    return { state: "NOT_PAID", error: "PayPal could not be reached." };
  }
  if (!cap.completed) return { state: "NOT_PAID", error: cap.error };

  const c = cap.capture;
  const right = c.currency === "USD" && c.amountCents === p.amountCents && (!c.customId || c.customId === p.id);
  if (!right) {
    // Money was taken but not the amount we asked for. Nothing is created; a person has to look.
    await prisma.payment.updateMany({ where: { id: p.id, status: "PENDING" }, data: { status: "REVIEW", captureId: c.id, capturedAt: now, note: "PayPal captured a different amount than expected." } });
    await createNotice({ kind: "PAYMENT_ATTENTION", audience: "SUPER_ADMIN", title: "A payment needs checking", body: "PayPal captured an amount that does not match a deposit. No request was created. Please check the Payments page and PayPal.", link: "/admin/payments.html" });
    return { state: "REVIEW" };
  }

  // The winner of this update is the only one that goes on to create the request.
  const { count } = await prisma.payment.updateMany({
    where: { id: p.id, status: "PENDING" },
    data: { status: "PAID", captureId: c.id, capturedAt: now, draftExpiresAt: new Date(now.getTime() + LOCK_SECONDS * 1e3) },
  });
  if (!count) return captureDeposit(orderId); // someone else just did it: read their result
  return finishPaid({ ...p, status: "PAID", captureId: c.id });
}

// PayPal says the capture was denied or declined: the deposit failed.
async function failDeposit(orderId, why) {
  const p = orderId ? await prisma.payment.findFirst({ where: { providerRef: String(orderId), kind: "DEPOSIT" } }) : null;
  if (!p || p.status !== "PENDING") return;
  const { count } = await prisma.payment.updateMany({ where: { id: p.id, status: "PENDING" }, data: { status: "FAILED", draft: null, draftExpiresAt: null, note: String(why || "Payment declined").slice(0, 200) } });
  if (count) await coupons.release(p.couponId, p.id);
}

module.exports = {
  amountView, quote, startDeposit, cancelDeposit, captureDeposit, failDeposit, expireStale,
  refundPayment, refundDepositOnDecline, DRAFT_MINUTES,
};
