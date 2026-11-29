const express = require("express");
const prisma = require("../lib/prisma");
const { requireAuth, requireRole } = require("../middleware/auth");
const { orderView, STATUSES } = require("../lib/shopCheckout");

const router = express.Router();
router.use(requireAuth, requireRole("SUPER_ADMIN", "STAFF"));

const isSuper = (req) => req.user.role === "SUPER_ADMIN";

async function build(o, req) {
  const [items, member] = await Promise.all([
    prisma.orderItem.findMany({ where: { orderId: o.id } }),
    prisma.member.findUnique({ where: { id: o.memberId }, select: { firstName: true, lastName: true, email: true, mobile: true } }),
  ]);
  return orderView(o, items, member, isSuper(req));
}

// GET /api/orders?status= — placed orders only (an open cart is not an order), newest first.
router.get("/", async (req, res) => {
  const where = { status: { not: "pending" } };
  const want = typeof req.query.status === "string" ? req.query.status : "";
  if (["NEW", "READY_FOR_PICKUP", "SHIPPED", "COMPLETED"].includes(want)) where.status = want;
  const rows = await prisma.order.findMany({ where, orderBy: { placedAt: "desc" }, take: 500 });
  res.json(await Promise.all(rows.map((o) => build(o, req))));
});

// GET /api/orders/:id
router.get("/:id", async (req, res) => {
  const o = await prisma.order.findUnique({ where: { id: req.params.id } });
  if (!o || o.status === "pending") return res.status(404).json({ error: "We could not find that order." });
  res.json(await build(o, req));
});

// PATCH /api/orders/:id/status { status } — New, Ready for pickup (pickup orders), Shipped (delivery orders), Completed.
router.patch("/:id/status", async (req, res) => {
  const o = await prisma.order.findUnique({ where: { id: req.params.id } });
  if (!o || o.status === "pending") return res.status(404).json({ error: "We could not find that order." });
  const status = (req.body || {}).status;
  const allowed = STATUSES[o.fulfilment] || [];
  if (!allowed.includes(status)) {
    return res.status(400).json({ error: `A ${o.fulfilment === "DELIVERY" ? "delivery" : "pickup"} order can be New, ${o.fulfilment === "DELIVERY" ? "Shipped" : "Ready for pickup"} or Completed.` });
  }
  const updated = await prisma.order.update({ where: { id: o.id }, data: { status, statusUpdatedAt: new Date(), statusUpdatedById: req.user.sub } });
  res.json(await build(updated, req));
});

module.exports = router;
