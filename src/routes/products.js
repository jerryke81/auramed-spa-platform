const express = require("express");
const prisma = require("../lib/prisma");
const { requireAuth, requireRole } = require("../middleware/auth");

const router = express.Router();

const VALID_WEIGHT_UNITS = ["KG", "LITER", "GRAMS"];

router.get("/", async (req, res) => {
  const products = await prisma.product.findMany();
  res.json(products);
});

// Cart endpoints need a logged-in client. There is no guest cart or guest checkout:
// the cart always belongs to the client's account (Order.memberId).
const asClient = [requireAuth, requireRole("CLIENT")];

// The client's open cart. If they still carry an old guest cookie cart, it is
// adopted into their account once, so nothing they added before logging in is lost.
async function findOrAdoptCart(memberId, cartToken) {
  let order = await prisma.order.findFirst({ where: { memberId, status: "pending" } });
  if (!order && cartToken) {
    const guest = await prisma.order.findFirst({ where: { cartToken, status: "pending" } });
    if (guest) {
      const { count } = await prisma.order.updateMany({
        where: { id: guest.id, status: "pending", memberId: guest.memberId },
        data: { memberId },
      });
      if (count) order = await prisma.order.findUnique({ where: { id: guest.id } });
    }
  }
  return order;
}

function cartView(order) {
  return {
    items: (order ? order.items : []).map((i) => ({
      id: i.id, quantity: i.quantity,
      product: i.product ? { id: i.product.id, name: i.product.name, priceUsd: i.product.priceUsd, images: i.product.images } : null,
    })),
  };
}

// GET /api/products/cart — the logged-in client's cart.
// Must be registered before GET /:id, or "cart" is matched as a product id
// (same reason /admin/all sits above /:id in treatments.js).
router.get("/cart", ...asClient, async (req, res) => {
  const found = await findOrAdoptCart(req.user.sub, req.cookies && req.cookies.cartToken);
  const order = found
    ? await prisma.order.findUnique({ where: { id: found.id }, include: { items: { include: { product: true } } } })
    : null;
  res.json(cartView(order));
});

router.get("/:id", async (req, res) => {
  const product = await prisma.product.findUnique({ where: { id: req.params.id } });
  if (!product) return res.status(404).json({ error: "Not found" });
  res.json(product);
});

router.post("/", requireAuth, requireRole("SUPER_ADMIN"), async (req, res) => {
  const { name, images, category, weightValue, weightUnit, description, priceUsd } = req.body;
  if (!VALID_WEIGHT_UNITS.includes(weightUnit)) {
    return res.status(400).json({ error: `weightUnit must be one of ${VALID_WEIGHT_UNITS.join(", ")}` });
  }
  const product = await prisma.product.create({
    data: { name, images: JSON.stringify(images), category, weightValue, weightUnit, description, priceUsd },
  });
  res.status(201).json(product);
});

router.put("/:id", requireAuth, requireRole("SUPER_ADMIN"), async (req, res) => {
  const { images, ...rest } = req.body;
  const product = await prisma.product.update({
    where: { id: req.params.id },
    data: { ...rest, ...(images ? { images: JSON.stringify(images) } : {}) },
  });
  res.json(product);
});

router.delete("/:id", requireAuth, requireRole("SUPER_ADMIN"), async (req, res) => {
  await prisma.product.delete({ where: { id: req.params.id } });
  res.status(204).send();
});

// --- Cart (logged-in clients only) ---

// POST /api/products/cart/add
router.post("/cart/add", ...asClient, async (req, res) => {
  const { productId } = req.body || {};
  const quantity = Number.isInteger(req.body && req.body.quantity) && req.body.quantity > 0 ? req.body.quantity : 1;
  const product = typeof productId === "string"
    ? await prisma.product.findUnique({ where: { id: productId }, select: { id: true } })
    : null;
  if (!product) return res.status(400).json({ error: "We could not find that product." });

  let order = await findOrAdoptCart(req.user.sub, req.cookies && req.cookies.cartToken);
  if (!order) {
    order = await prisma.order.create({ data: { memberId: req.user.sub, status: "pending" } });
  }
  const item = await prisma.orderItem.create({ data: { orderId: order.id, productId, quantity } });
  res.status(201).json({ id: item.id, productId: item.productId, quantity: item.quantity });
});

module.exports = router;
