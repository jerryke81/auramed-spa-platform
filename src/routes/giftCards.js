const express = require("express");
const prisma = require("../lib/prisma");
const { requireAuth, requireRole } = require("../middleware/auth");
const gc = require("../lib/giftCards");
const op = require("../lib/onlinePayments");
const { describeError } = require("../lib/safeLog");

const router = express.Router();
const BOTH = [requireAuth, requireRole("SUPER_ADMIN", "STAFF")];

// GET /api/gift-cards/catalog — public: the eight cards on offer.
router.get("/catalog", (req, res) => {
  res.json({ cards: gc.catalog() });
});

// POST /api/gift-cards/purchase { amountUsd, recipientName, recipientEmail, recipientPhone } — a logged-in client buys ONE card.
// The amount must be one of the eight; the server sets the price. Returns the PayPal address to pay at.
router.post("/purchase", requireAuth, requireRole("CLIENT"), async (req, res) => {
  const r = await gc.startPurchase(req.user.sub, req.body, req);
  if (r.error) return res.status(r.error.status).json(r.error.body);
  res.status(201).json({ approvalUrl: r.approvalUrl, amountUsd: r.amountUsd });
});

// GET /api/gift-cards/return?token=<PayPal order id> — PayPal sends the browser here. Captures (once) and creates the card.
router.get("/return", async (req, res) => {
  let out;
  try { out = await gc.captureGiftCard(typeof req.query.token === "string" ? req.query.token : ""); }
  catch (err) { console.error("[gift card] return failed:", describeError(err)); out = { state: "ERROR" }; }
  if (out.state === "PAID" || out.state === "PAID_PENDING") return res.redirect("/gift-cards.html?purchase=paid");
  if (out.state === "REFUNDED") return res.redirect("/gift-cards.html?purchase=refunded");
  res.redirect("/gift-cards.html?purchase=failed");
});

// GET /api/gift-cards/cancel?token= — the client closed PayPal without paying.
router.get("/cancel", async (req, res) => {
  try { await op.cancelPayment(typeof req.query.token === "string" ? req.query.token : ""); }
  catch (err) { console.error("[gift card] cancel failed:", describeError(err)); }
  res.redirect("/gift-cards.html?purchase=cancelled");
});

// GET /api/gift-cards?q= — Super Admin and Staff: every card, newest first, searchable by code.
router.get("/", ...BOTH, async (req, res) => {
  res.json(await gc.listCards(req.query.q));
});

// GET /api/gift-cards/:id — one card with its redemptions.
router.get("/:id", ...BOTH, async (req, res) => {
  const card = await prisma.giftCard.findUnique({ where: { id: req.params.id } });
  if (!card) return res.status(404).json({ error: "We could not find that gift card." });
  const buyer = await prisma.member.findUnique({ where: { id: card.buyerId }, select: { firstName: true, lastName: true } });
  const rows = await prisma.giftCardRedemption.findMany({ where: { giftCardId: card.id }, orderBy: { createdAt: "desc" } });
  const admins = rows.length ? await prisma.adminUser.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.byAdminId).filter(Boolean))] } }, select: { id: true, name: true } }) : [];
  const nameOf = new Map(admins.map((a) => [a.id, a.name]));
  res.json({
    ...gc.adminView(card, buyer ? `${buyer.firstName} ${buyer.lastName}`.trim() : null),
    redemptions: rows.map((r) => ({ id: r.id, amountUsd: (r.amountCents / 100).toFixed(2), by: nameOf.get(r.byAdminId) || null, at: new Date(r.createdAt).toISOString() })),
  });
});

// POST /api/gift-cards/:id/redeem { amountUsd } — the spa records the amount used. Refused if more than the balance.
router.post("/:id/redeem", ...BOTH, async (req, res) => {
  const r = await gc.redeem(req.params.id, (req.body || {}).amountUsd, req.user.sub);
  if (r.error) return res.status(r.error.status).json(r.error.body);
  res.json(gc.adminView(r.card));
});

// POST /api/gift-cards/:id/resend — Super Admin only: email the recipient their gift card again. The outcome is shown.
router.post("/:id/resend", requireAuth, requireRole("SUPER_ADMIN"), async (req, res) => {
  const card = await prisma.giftCard.findUnique({ where: { id: req.params.id }, select: { id: true } });
  if (!card) return res.status(404).json({ error: "We could not find that gift card." });
  const out = await gc.sendRecipientEmail(card.id, req.user.sub);
  res.json({ email: out });
});

module.exports = router;
