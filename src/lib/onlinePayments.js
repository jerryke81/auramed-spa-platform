// The shared machinery for anything paid through PayPal Checkout that is created only AFTER payment: booking deposits,
// gift cards and shop orders. Each kind registers a `finish(payment)` function; everything else is here once, so the
// tested guarantees (amount checked, captured once, created once, refunded safely) are the same for all of them.
//
//   startPayment():     makes a PENDING Payment holding the request as a draft, reserves a coupon, creates the PayPal order.
//   captureAndFinish(): captures, checks currency and amount, and ONLY THEN runs the kind's finish(). Safe to call any
//                       number of times, from the browser return and from webhooks; the first caller to flip the Payment
//                       to PAID is the only one that creates anything.
//   refundPayment():    refunds through PayPal with an idempotency key, so repeating an action never pays out twice.
const prisma = require("./prisma");
const paypal = require("./paypal");
const coupons = require("./coupons");
const { createNotice } = require("./notices");
const { describeError } = require("./safeLog");
const { paymentsEnabled, usd } = require("./paymentRules");

const DRAFT_MINUTES = 60;   // how long the client has on PayPal before the draft is dropped and the coupon freed
const LOCK_SECONDS = 120;   // while one caller is creating the thing, no one else tries
const ONLINE_KINDS = ["DEPOSIT", "GIFT_CARD", "ORDER"];
const WHAT = { DEPOSIT: "A deposit", GIFT_CARD: "A gift card payment", ORDER: "A shop order payment" };

const finishers = {}; // kind -> async (payment) => { state, ... } | { fail: reason }
function registerFinisher(kind, fn) { finishers[kind] = fn; }

const site = (req) => (process.env.SITE_URL || process.env.CLIENT_ORIGIN || (req ? `${req.protocol}://${req.get("host")}` : "")).replace(/\/$/, "");

// Payments that were never paid are dropped after DRAFT_MINUTES: whatever the client typed is not kept and the coupon
// is freed. Done lazily whenever a client starts another payment.
async function expireStale(memberId, now = new Date()) {
  const stale = await prisma.payment.findMany({ where: { memberId, kind: { in: ONLINE_KINDS }, status: "PENDING", draftExpiresAt: { lt: now } } });
  for (const p of stale) {
    const { count } = await prisma.payment.updateMany({ where: { id: p.id, status: "PENDING" }, data: { status: "EXPIRED", draft: null, draftExpiresAt: null, note: "Not paid in time" } });
    if (count) await coupons.release(p.couponId, p.id);
  }
}

// p: { kind, memberId, amountCents, description, draft (object), priceCents, discountCents, coupon (row or null),
//      returnPath, cancelPath, req }
// -> { payment, approvalUrl } | { error: { status, body } }
async function startPayment(p) {
  if (!paymentsEnabled()) return { error: { status: 404, body: { error: "Online payments are not switched on." } } };
  if (!paypal.configured()) return { error: { status: 503, body: { error: "We cannot take payments just now. Please try again later or call us." } } };
  await expireStale(p.memberId);
  const payment = await prisma.payment.create({
    data: {
      kind: p.kind, memberId: p.memberId, provider: "paypal", status: "PENDING", currency: "USD",
      amountCents: p.amountCents, amountUsd: Number(usd(p.amountCents)),
      priceCents: p.priceCents == null ? null : p.priceCents, discountCents: p.discountCents || 0, couponId: p.coupon ? p.coupon.id : null,
      draft: JSON.stringify(p.draft), draftExpiresAt: new Date(Date.now() + DRAFT_MINUTES * 60e3),
    },
  });
  if (p.coupon) {
    const r = await coupons.reserve(p.coupon.code, payment.id);
    if (r.error) {
      await prisma.payment.update({ where: { id: payment.id }, data: { status: "FAILED", draft: null, draftExpiresAt: null, note: "Coupon was taken" } });
      return { error: { status: 400, body: { error: r.error, code: "COUPON" } } };
    }
  }
  try {
    const base = site(p.req);
    const order = await paypal.createOrder({
      amountCents: p.amountCents, customId: payment.id, requestId: `order-${payment.id}`,
      description: p.description, returnUrl: `${base}${p.returnPath}`, cancelUrl: `${base}${p.cancelPath}`,
    });
    await prisma.payment.update({ where: { id: payment.id }, data: { providerRef: order.id } });
    return { payment, approvalUrl: order.approvalUrl };
  } catch (err) {
    console.error("[payments] could not start a PayPal order:", describeError(err));
    await prisma.payment.update({ where: { id: payment.id }, data: { status: "FAILED", draft: null, draftExpiresAt: null, note: "PayPal could not start the order" } });
    if (p.coupon) await coupons.release(p.coupon.id, payment.id);
    return { error: { status: 502, body: { error: "We could not start the payment. Please try again in a moment." } } };
  }
}

// ---------- refunds ----------

// Refunds `cents` of a captured payment. requestKey makes it idempotent. -> { ok: true, cents, already?, status } | { ok: false, error }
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

// Something was paid for but could not be created: the money goes back in full and the Super Admin is told.
async function failAndRefund(p, why) {
  const what = WHAT[p.kind] || "A payment";
  const remaining = (p.amountCents || 0) - (p.refundedCents || 0);
  const r = await refundPayment(p, remaining, { requestKey: `autofail:${p.id}`, reason: "REQUEST_FAILED", note: "We could not complete your purchase, so you are refunded in full." });
  await prisma.payment.update({ where: { id: p.id }, data: { draft: null, draftExpiresAt: null, note: `Not completed (${why}). ${r.ok ? "Refunded in full." : "Refund failed: " + r.error}`.slice(0, 500) } });
  await coupons.release(p.couponId, p.id);
  await createNotice({
    kind: "PAYMENT_ATTENTION", audience: "SUPER_ADMIN",
    title: r.ok ? `${what} was refunded: it could not be completed` : `${what} was paid but not completed, and the refund failed`,
    body: r.ok ? `${what} was paid but could not be completed (${why}). It has been refunded in full.` : `${what} was paid but could not be completed (${why}), and the refund failed (${r.error}). Please refund it in PayPal.`,
    link: "/admin/payments.html",
  });
  return r.ok ? { state: "REFUNDED" } : { state: "REFUND_FAILED" };
}

// ---------- capture and finish ----------

// Captures the payment for this PayPal order (if that has not happened yet) and runs the kind's finish().
// -> { state, ... } where state is PAID, PAID_PENDING, REFUNDED, REFUND_FAILED, NOT_PAID, REVIEW, UNKNOWN or the payment's own status.
async function captureAndFinish(orderId, kind) {
  const finish = finishers[kind];
  const p = orderId && finish ? await prisma.payment.findFirst({ where: { providerRef: String(orderId), kind } }) : null;
  if (!p) return { state: "UNKNOWN" };
  const now = new Date();
  const run = async (payment) => {
    const r = await finish(payment);
    return r && r.fail ? failAndRefund(payment, r.fail) : r;
  };

  if (p.status === "PAID") {
    // The draft is cleared in the same transaction that creates the thing, so no draft means it is done.
    if (p.bookingId || p.orderId || !p.draft) return { state: "PAID", bookingId: p.bookingId || undefined, orderId: p.orderId || undefined };
    // Paid but nothing created yet: retry, if nobody else is working on it right now.
    const { count } = await prisma.payment.updateMany({
      where: { id: p.id, status: "PAID", OR: [{ draftExpiresAt: null }, { draftExpiresAt: { lt: now } }] },
      data: { draftExpiresAt: new Date(now.getTime() + LOCK_SECONDS * 1e3) },
    });
    if (!count) return { state: "PAID_PENDING" };
    return run(p);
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
    await createNotice({ kind: "PAYMENT_ATTENTION", audience: "SUPER_ADMIN", title: "A payment needs checking", body: "PayPal captured an amount that does not match an order. Nothing was created. Please check the Payments page and PayPal.", link: "/admin/payments.html" });
    return { state: "REVIEW" };
  }

  // The winner of this update is the only one that goes on to create anything.
  const { count } = await prisma.payment.updateMany({
    where: { id: p.id, status: "PENDING" },
    data: { status: "PAID", captureId: c.id, capturedAt: now, draftExpiresAt: new Date(now.getTime() + LOCK_SECONDS * 1e3) },
  });
  if (!count) return captureAndFinish(orderId, kind); // someone else just did it: read their result
  return run({ ...p, status: "PAID", captureId: c.id });
}

// The client closed PayPal without paying.
async function cancelPayment(orderId) {
  const p = orderId ? await prisma.payment.findFirst({ where: { providerRef: String(orderId), kind: { in: ONLINE_KINDS } } }) : null;
  if (!p || p.status !== "PENDING") return;
  const { count } = await prisma.payment.updateMany({ where: { id: p.id, status: "PENDING" }, data: { status: "EXPIRED", draft: null, draftExpiresAt: null, note: "Cancelled on PayPal" } });
  if (count) await coupons.release(p.couponId, p.id);
}

// PayPal says the capture was denied or declined.
async function failPayment(orderId, why) {
  const p = orderId ? await prisma.payment.findFirst({ where: { providerRef: String(orderId), kind: { in: ONLINE_KINDS } } }) : null;
  if (!p || p.status !== "PENDING") return;
  const { count } = await prisma.payment.updateMany({ where: { id: p.id, status: "PENDING" }, data: { status: "FAILED", draft: null, draftExpiresAt: null, note: String(why || "Payment declined").slice(0, 200) } });
  if (count) await coupons.release(p.couponId, p.id);
}

// Which kind of thing a PayPal order belongs to (for the webhook).
async function kindOfOrder(orderId) {
  const p = orderId ? await prisma.payment.findFirst({ where: { providerRef: String(orderId), kind: { in: ONLINE_KINDS } } }) : null;
  return p ? p.kind : null;
}

module.exports = {
  DRAFT_MINUTES, LOCK_SECONDS, ONLINE_KINDS, registerFinisher, site, expireStale, startPayment,
  refundPayment, failAndRefund, captureAndFinish, cancelPayment, failPayment, kindOfOrder,
};
