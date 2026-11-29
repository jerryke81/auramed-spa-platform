// Money and rules for online payments. Everything here is whole cents (integers): no floating point is used for
// amounts. Percentages round half up. The browser never supplies an amount; the server works every figure out here.

const DEPOSIT_PERCENT = 25;       // of the treatment price after any coupon
const CANCEL_FEE_PERCENT = 10;    // of the deposit, kept when a client cancels
const CANCEL_WINDOW_HOURS = 48;   // a client can ask to cancel only if the appointment is at least this far away

// The switch. OFF unless PAYMENTS_ENABLED is exactly "true": the site then behaves as it did before payments existed.
function paymentsEnabled() {
  return String(process.env.PAYMENTS_ENABLED || "").trim().toLowerCase() === "true";
}

// A price as a number, string or Decimal -> whole cents.
function toCents(value) {
  const n = Number(String(value == null ? 0 : value));
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

// pct percent of a number of cents, rounded half up, in integers only.
function percentOf(cents, pct) {
  return Math.floor((cents * pct + 50) / 100);
}

// priceCents: the treatment price. couponPercent: 0 when there is no coupon.
function depositAmounts(priceCents, couponPercent = 0) {
  const discountCents = couponPercent ? percentOf(priceCents, couponPercent) : 0;
  const discountedCents = Math.max(0, priceCents - discountCents);
  const depositCents = percentOf(discountedCents, DEPOSIT_PERCENT);
  return { priceCents, discountCents, discountedCents, depositCents, balanceCents: discountedCents - depositCents };
}

// What a client gets back for a cancellation: the deposit minus 10% of the deposit (the 10% rounds half up).
function cancellationRefund(depositCents) {
  const feeCents = percentOf(depositCents, CANCEL_FEE_PERCENT);
  return { depositCents, feeCents, refundCents: depositCents - feeCents };
}

// What was kept from a payment: the amount less anything refunded (older rows have no amountCents).
function netCents(p) {
  return (p.amountCents != null ? p.amountCents : toCents(p.amountUsd)) - (p.refundedCents || 0);
}

// 1234 -> "12.34" (the form PayPal wants)
function usd(cents) {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

// A client may ask to cancel a PENDING or CONFIRMED booking only while the appointment is at least 48 hours away.
// The 48 hours are elapsed time from now to the appointment start, so it is the same instant whatever the clock says.
function cancellationEligibility(booking, now = new Date()) {
  if (!booking || !["PENDING", "CONFIRMED"].includes(booking.status)) return { ok: false, reason: "STATUS" };
  const ms = new Date(booking.requestedDatetime).getTime() - now.getTime();
  if (ms < CANCEL_WINDOW_HOURS * 3600e3) return { ok: false, reason: "TOO_LATE" };
  return { ok: true };
}

module.exports = {
  DEPOSIT_PERCENT, CANCEL_FEE_PERCENT, CANCEL_WINDOW_HOURS,
  paymentsEnabled, toCents, percentOf, netCents, depositAmounts, cancellationRefund, usd, cancellationEligibility,
};
