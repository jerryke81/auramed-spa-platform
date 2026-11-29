// PayPal webhooks. The route verifies each event with PayPal itself before anything here runs, and every handler is
// safe to repeat (PayPal retries, and the browser return may already have done the same work).
// Events to subscribe to: CHECKOUT.ORDER.APPROVED, PAYMENT.CAPTURE.COMPLETED, PAYMENT.CAPTURE.DENIED,
// PAYMENT.CAPTURE.REFUNDED.
const prisma = require("./prisma");
const op = require("./onlinePayments");
const { captureDeposit } = require("./deposits");
const { captureGiftCard } = require("./giftCards");
const { captureShopOrder } = require("./shopCheckout");
const { completeMembershipPayment } = require("./membershipPay");
const { toCents } = require("./paymentRules");

const OURS = /^(cancel|decline|autofail):/; // refunds this system made carry its own key as custom_id

// The PayPal order id an event is about.
function orderIdOf(event) {
  const r = event.resource || {};
  if (event.event_type === "CHECKOUT.ORDER.APPROVED") return r.id || null;
  const rel = r.supplementary_data && r.supplementary_data.related_ids;
  return (rel && rel.order_id) || null;
}

// Pays for whatever the order was for: a deposit (creates the request) or a membership (activates it).
async function completeOrder(orderId) {
  if (!orderId) return "no-order";
  const kind = await op.kindOfOrder(orderId);
  if (kind === "DEPOSIT") return (await captureDeposit(orderId)).state;
  if (kind === "GIFT_CARD") return (await captureGiftCard(orderId)).state;
  if (kind === "ORDER") return (await captureShopOrder(orderId)).state;
  return (await completeMembershipPayment(orderId)).state;
}

// A refund someone made in the PayPal dashboard: bring the Payments page in line with PayPal.
async function recordDashboardRefund(resource) {
  if (OURS.test(String(resource.custom_id || ""))) return "ours";
  const up = (resource.links || []).find((l) => l.rel === "up");
  const m = up && /\/captures\/([^/?#]+)/.exec(up.href || "");
  const payment = m ? await prisma.payment.findFirst({ where: { captureId: m[1] } }) : null;
  if (!payment || !resource.id) return "unknown";
  if (await prisma.paymentRefund.findFirst({ where: { paypalRefundId: resource.id } })) return "known";
  const cents = toCents(resource.amount && resource.amount.value);
  if (cents <= 0) return "empty";
  await prisma.$transaction(async (tx) => {
    await tx.paymentRefund.create({ data: { paymentId: payment.id, amountCents: cents, requestKey: `paypal:${resource.id}`, paypalRefundId: resource.id, status: "COMPLETED", reason: "PAYPAL_DASHBOARD" } });
    await tx.payment.update({ where: { id: payment.id }, data: { refundedCents: { increment: cents } } });
    const after = await tx.payment.findUnique({ where: { id: payment.id } });
    await tx.payment.update({ where: { id: payment.id }, data: { status: after.refundedCents >= after.amountCents ? "REFUNDED" : "PARTIALLY_REFUNDED" } });
  });
  return "recorded";
}

async function handleEvent(event) {
  switch (event.event_type) {
    case "CHECKOUT.ORDER.APPROVED":
    case "PAYMENT.CAPTURE.COMPLETED":
      return completeOrder(orderIdOf(event));
    case "PAYMENT.CAPTURE.DENIED":
      await op.failPayment(orderIdOf(event), "PayPal denied the payment");
      return "denied";
    case "PAYMENT.CAPTURE.REFUNDED":
      return recordDashboardRefund(event.resource || {});
    default:
      return "ignored";
  }
}

module.exports = { handleEvent, orderIdOf };
