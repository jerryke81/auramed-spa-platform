const express = require("express");
const prisma = require("../lib/prisma");
const { requireAuth, requireRole } = require("../middleware/auth");
const paypal = require("../lib/paypal");
const deposits = require("../lib/deposits");
const { handleEvent } = require("../lib/paypalWebhook");
const { paymentsEnabled, usd, DEPOSIT_PERCENT } = require("../lib/paymentRules");
const { describeError } = require("../lib/safeLog");

const router = express.Router();

// GET /api/payments/config — public. Whether deposits are on, so the booking page knows what to show.
router.get("/config", (req, res) => {
  res.json({ enabled: paymentsEnabled() && paypal.configured(), depositPercent: DEPOSIT_PERCENT });
});

// POST /api/payments/quote { treatmentId, couponCode } — a logged-in client sees the amounts before paying.
// The figures are worked out here from the treatment price and the coupon; nothing from the browser is trusted.
router.post("/quote", requireAuth, requireRole("CLIENT"), async (req, res) => {
  if (!paymentsEnabled()) return res.status(404).json({ error: "Online payments are not switched on." });
  const q = await deposits.quote((req.body || {}).treatmentId, (req.body || {}).couponCode);
  if (q.error) return res.status(q.error.status).json(q.error.body);
  res.json({
    treatment: { id: q.treatment.id, name: q.treatment.name },
    coupon: q.coupon ? { code: q.coupon.code, percent: q.coupon.percent } : null,
    ...deposits.amountView(q.amounts),
  });
});

// POST /api/payments/deposit/start — the booking form's data (and an optional couponCode). Validates it, works out the
// deposit, and returns the PayPal address to send the client to. Nothing is booked until the deposit is paid.
router.post("/deposit/start", requireAuth, requireRole("CLIENT"), async (req, res) => {
  const r = await deposits.startDeposit(req.user.sub, req.body, req);
  if (r.error) return res.status(r.error.status).json(r.error.body);
  if (r.mode === "NO_DEPOSIT") {
    return res.status(201).json({ mode: "NO_DEPOSIT", id: r.booking.id, status: r.booking.status, requestedDatetime: r.booking.requestedDatetime, ...deposits.amountView(r.amounts) });
  }
  res.status(201).json({ mode: "PAYPAL", approvalUrl: r.approvalUrl, ...deposits.amountView(r.amounts) });
});

// GET /api/payments/deposit/return?token=<PayPal order id> — PayPal sends the browser here after the client approves.
// Captures (once, however many times this is opened), checks the amount, and creates the request.
router.get("/deposit/return", async (req, res) => {
  const token = typeof req.query.token === "string" ? req.query.token : "";
  let out;
  try { out = await deposits.captureDeposit(token); }
  catch (err) { console.error("[payments] return failed:", describeError(err)); out = { state: "ERROR" }; }
  if (out.state === "PAID") return res.redirect("/account/dashboard.html?deposit=paid");
  if (out.state === "PAID_PENDING") return res.redirect("/account/dashboard.html?deposit=processing");
  if (out.state === "REFUNDED") return res.redirect("/appointment.html?deposit=refunded");
  res.redirect("/appointment.html?deposit=failed");
});

// GET /api/payments/deposit/cancel?token= — the client closed PayPal without paying.
router.get("/deposit/cancel", async (req, res) => {
  try { await deposits.cancelDeposit(typeof req.query.token === "string" ? req.query.token : ""); }
  catch (err) { console.error("[payments] cancel failed:", describeError(err)); }
  res.redirect("/appointment.html?deposit=cancelled");
});

// POST /api/payments/paypal/webhook — PayPal's own notifications. Only events PayPal confirms as genuine are acted on,
// and an event that was already handled is acknowledged and skipped.
router.post("/paypal/webhook", async (req, res) => {
  const event = req.body || {};
  if (!(await paypal.verifyWebhook(req.headers, event))) return res.status(400).json({ error: "Not verified" });
  if (!event.id) return res.status(400).json({ error: "No event id" });
  if (await prisma.paymentEvent.findUnique({ where: { eventId: String(event.id) } })) return res.json({ ok: true, duplicate: true });
  let outcome;
  try { outcome = await handleEvent(event); }
  catch (err) { console.error("[payments] webhook handling failed:", describeError(err)); return res.status(500).json({ error: "Could not process" }); }
  try { await prisma.paymentEvent.create({ data: { eventId: String(event.id), type: String(event.event_type || "").slice(0, 64) } }); } catch (e) { /* a parallel delivery already recorded it */ }
  res.json({ ok: true, outcome });
});

// POST /api/payments/create — creates a pending Payment record for a booking or order (manual entry, as before)
router.post("/create", requireAuth, requireRole("SUPER_ADMIN", "STAFF"), async (req, res) => {
  const { bookingId, orderId, amountUsd } = req.body;
  const payment = await prisma.payment.create({
    data: { bookingId, orderId, amountUsd, provider: "paypal" },
  });
  res.status(201).json(payment);
});

// POST /api/payments/:id/capture — marks a manually created payment as paid (as before)
router.post("/:id/capture", requireAuth, requireRole("SUPER_ADMIN", "STAFF"), async (req, res) => {
  const { providerRef } = req.body;
  const existing = await prisma.payment.findUnique({ where: { id: req.params.id }, select: { kind: true } });
  if (existing && existing.kind) return res.status(409).json({ error: "This is an online PayPal payment. It is marked paid automatically when PayPal confirms it." });
  const payment = await prisma.payment.update({
    where: { id: req.params.id },
    data: { status: "PAID", providerRef },
  });
  res.json(payment);
});

const KIND_LABEL = { DEPOSIT: "Deposit", MEMBERSHIP: "Membership", GIFT_CARD: "Gift card", ORDER: "Shop order" };

// GET /api/payments — Super Admin: every payment, built field by field (the stored booking request is never returned).
router.get("/", requireAuth, requireRole("SUPER_ADMIN"), async (req, res) => {
  const rows = await prisma.payment.findMany({ orderBy: { createdAt: "desc" }, take: 500 });
  const ids = [...new Set(rows.map((p) => p.memberId).filter(Boolean))];
  const members = ids.length ? await prisma.member.findMany({ where: { id: { in: ids } }, select: { id: true, firstName: true, lastName: true } }) : [];
  const nameOf = new Map(members.map((m) => [m.id, `${m.firstName} ${m.lastName}`.trim()]));
  res.json(rows.map((p) => {
    const cents = p.amountCents != null ? p.amountCents : Math.round((Number(p.amountUsd) || 0) * 100);
    return {
      id: p.id,
      type: KIND_LABEL[p.kind] || (p.bookingId ? "Booking" : p.orderId ? "Order" : "Manual"),
      client: p.memberId ? nameOf.get(p.memberId) || null : null,
      bookingId: p.bookingId || null, orderId: p.orderId || null, membershipId: p.membershipId || null,
      requestCreated: p.kind === "DEPOSIT" ? !!p.bookingId : p.kind === "ORDER" ? !!p.orderId : null,
      amountUsd: usd(cents), refundedUsd: usd(p.refundedCents || 0),
      discountUsd: p.discountCents ? usd(p.discountCents) : null,
      status: p.status, provider: p.provider, providerRef: p.providerRef || null, captureId: p.captureId || null,
      note: p.note || null, createdAt: p.createdAt, capturedAt: p.capturedAt || null,
    };
  }));
});

module.exports = router;
