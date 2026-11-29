const express = require("express");
const { requireAuth, requireRole } = require("../middleware/auth");
const checkout = require("../lib/shopCheckout");
const op = require("../lib/onlinePayments");
const { paymentsEnabled } = require("../lib/paymentRules");
const paypal = require("../lib/paypal");
const { describeError } = require("../lib/safeLog");

const router = express.Router();
const asClient = [requireAuth, requireRole("CLIENT")];

// GET /api/shop/config — public: whether online checkout is on (the cart page shows it or the old note).
router.get("/config", (req, res) => {
  res.json({ checkout: paymentsEnabled() && paypal.configured() });
});

// GET /api/shop/regions — logged-in clients: the delivery regions they can choose, ONLY the active ones.
router.get("/regions", ...asClient, async (req, res) => {
  res.json({ regions: await checkout.activeRegions() });
});

// POST /api/shop/checkout/quote { fulfilment, regionId, couponCode } — the totals, worked out here. Nothing is saved or charged.
router.post("/checkout/quote", ...asClient, async (req, res) => {
  const r = await checkout.quote(req.user.sub, req.body);
  if (r.error) return res.status(r.error.status).json(r.error.body);
  res.json(r);
});

// POST /api/shop/checkout/start { fulfilment, regionId, address: { street, town, phone }, couponCode } — validates the cart,
// works out the totals and returns the PayPal address. The order exists only once the payment is captured.
router.post("/checkout/start", ...asClient, async (req, res) => {
  const r = await checkout.startCheckout(req.user.sub, req.body, req);
  if (r.error) return res.status(r.error.status).json(r.error.body);
  const { mode, approvalUrl, orderId, ...totals } = r;
  res.status(201).json(mode === "PAYPAL" ? { mode, approvalUrl, ...totals } : { mode, orderId, ...totals });
});

// GET /api/shop/checkout/return?token= — PayPal sends the browser here. Captures once, then places the order.
router.get("/checkout/return", async (req, res) => {
  let out;
  try { out = await checkout.captureShopOrder(typeof req.query.token === "string" ? req.query.token : ""); }
  catch (err) { console.error("[order] return failed:", describeError(err)); out = { state: "ERROR" }; }
  if (out.state === "PAID" || out.state === "PAID_PENDING") return res.redirect("/cart.html?order=paid");
  if (out.state === "REFUNDED") return res.redirect("/cart.html?order=refunded");
  res.redirect("/cart.html?order=failed");
});

// GET /api/shop/checkout/cancel?token= — the client closed PayPal without paying; the cart is untouched.
router.get("/checkout/cancel", async (req, res) => {
  try { await op.cancelPayment(typeof req.query.token === "string" ? req.query.token : ""); }
  catch (err) { console.error("[order] cancel failed:", describeError(err)); }
  res.redirect("/cart.html?order=cancelled");
});

module.exports = router;
