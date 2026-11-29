// Payment adapter for membership purchases.
//   - PayPal is used only when PAYMENTS_ENABLED is on AND the PayPal credentials are set.
//   - Otherwise the MANUAL adapter is used: the purchase stays PENDING and the
//     team activates it after payment (admin > Members > "Mark paid and activate").
// Both return plain objects, so routes never branch on provider details.
// Capturing and activating happens in lib/membershipPay.js (shared with the PayPal webhook).
const paypalApi = require("./paypal");
const { paymentsEnabled, toCents } = require("./paymentRules");

function paypalConfigured() {
  return paymentsEnabled() && paypalApi.configured();
}

const manual = {
  name: "MANUAL",
  // -> { method, ref: null, approvalUrl: null }
  async createCheckout() {
    return { method: "MANUAL", ref: null, approvalUrl: null };
  },
};

const paypal = {
  name: "PAYPAL",
  // m: { id, tier, months, priceUsd (string "25.00") }; urls: { returnUrl, cancelUrl }
  async createCheckout(m, urls) {
    const order = await paypalApi.createOrder({
      amountCents: toCents(m.priceUsd), customId: m.id, requestId: `order-m-${m.id}`,
      description: `AuraMed ${m.tier} membership, ${m.months} month${m.months === 1 ? "" : "s"}`,
      returnUrl: urls.returnUrl, cancelUrl: urls.cancelUrl,
    });
    return { method: "PAYPAL", ref: order.id, approvalUrl: order.approvalUrl };
  },
};

function getAdapter() {
  return paypalConfigured() ? paypal : manual;
}

module.exports = { getAdapter, paypalConfigured, manual, paypal };
