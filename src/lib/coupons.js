// Percentage coupons. A code can be redeemed ONCE IN TOTAL, by anyone: after it is used it is spent.
// (If the client meant once per client, this becomes a redemptions table keyed by client and coupon. See CLAUDE.md.)
// While a client is on PayPal the coupon is reserved for them for RESERVE_MINUTES, so two people cannot both
// pay with it; the reservation lapses if they walk away, and is released at once if the payment fails.
// It applies to treatment prices at booking (and later shop orders), never to gift cards.
const prisma = require("./prisma");

const RESERVE_MINUTES = 60;
const CODE_RE = /^[A-Z0-9][A-Z0-9_-]{2,39}$/;

const normalizeCode = (v) => String(v == null ? "" : v).trim().toUpperCase();
const validCode = (code) => CODE_RE.test(code);
const validPercent = (n) => Number.isInteger(n) && n >= 1 && n <= 100;

// One message for every way a code can be unusable, so codes cannot be guessed from the answers.
const NOT_USABLE = "That code is not valid or has already been used.";

// Looks the code up without changing anything. -> { coupon } | { error }
async function peek(rawCode, now = new Date()) {
  const code = normalizeCode(rawCode);
  if (!validCode(code)) return { error: NOT_USABLE };
  const c = await prisma.coupon.findUnique({ where: { code } });
  if (!c || !c.isActive || c.redeemedAt) return { error: NOT_USABLE };
  if (c.reservedUntil && new Date(c.reservedUntil) > now) return { error: NOT_USABLE };
  return { coupon: c };
}

// Takes the coupon for one payment. Atomic: only one caller can win. -> { coupon } | { error }
async function reserve(rawCode, paymentId, now = new Date()) {
  const found = await peek(rawCode, now);
  if (found.error) return found;
  const until = new Date(now.getTime() + RESERVE_MINUTES * 60e3);
  const { count } = await prisma.coupon.updateMany({
    where: { id: found.coupon.id, isActive: true, redeemedAt: null, OR: [{ reservedUntil: null }, { reservedUntil: { lt: now } }] },
    data: { reservedByPaymentId: paymentId, reservedUntil: until },
  });
  if (!count) return { error: NOT_USABLE };
  return { coupon: found.coupon };
}

// The payment failed or was abandoned: free the code again (only if this payment still holds it).
async function release(couponId, paymentId) {
  if (!couponId) return;
  await prisma.coupon.updateMany({ where: { id: couponId, redeemedAt: null, reservedByPaymentId: paymentId }, data: { reservedByPaymentId: null, reservedUntil: null } });
}

// The deposit was paid and the request created: the code is spent, and we record who used it and where.
// tx is optional so this can run inside the booking's own transaction.
async function redeem(couponId, paymentId, { memberId, forType, forId }, tx = prisma) {
  if (!couponId) return false;
  const { count } = await tx.coupon.updateMany({
    where: { id: couponId, redeemedAt: null, reservedByPaymentId: paymentId },
    data: { redeemedAt: new Date(), redeemedById: memberId, redeemedForType: forType, redeemedForId: forId, reservedByPaymentId: null, reservedUntil: null },
  });
  return count > 0;
}

// What the admin screens and the checkout see. Never returns who used it to anyone but the admin list.
function adminView(c, usedByName = null) {
  const used = !!c.redeemedAt;
  return {
    id: c.id, code: c.code, percent: c.percent, isActive: c.isActive, createdAt: c.createdAt,
    status: used ? "USED" : c.isActive ? "ACTIVE" : "INACTIVE",
    redeemedAt: c.redeemedAt || null, usedBy: used ? usedByName : null, usedFor: used ? { type: c.redeemedForType, id: c.redeemedForId } : null,
  };
}

module.exports = { RESERVE_MINUTES, NOT_USABLE, normalizeCode, validCode, validPercent, peek, reserve, release, redeem, adminView };
