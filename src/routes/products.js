const express = require("express");
const prisma = require("../lib/prisma");
const { requireAuth, requireRole } = require("../middleware/auth");
const { issueOf } = require("../lib/shopCheckout");

const router = express.Router();

const VALID_WEIGHT_UNITS = ["KG", "LITER", "GRAMS"]; // retired; kept so an older client sending them still works
// Optional measurement. The codes and their labels live in public/js/product-format.js: keep the two in step.
const VALID_UNITS = ["mg", "g", "kg", "t", "lb", "ml", "l"];
// Product.images is a short text column (191 characters) holding a JSON list, and Product.description is a
// TEXT column (65,535 bytes, roughly 10,000 words). These checks give a clear 400 instead of a database error.
const IMAGES_MAX = 191;
const DESCRIPTION_MAX_BYTES = 65000;

// Checks what the admin sent. partial = true for edits: only the fields that are sent are checked and
// changed, and anything else in the request is ignored. Returns { data } or { error }; messages never echo input.
function parseProduct(b, partial) {
  b = b || {};
  const data = {};
  const want = (key) => !(partial && b[key] === undefined);
  const blank = (v) => v === undefined || v === null || (typeof v === "string" && v.trim() === "");

  for (const [key, label] of [["name", "a name"], ["category", "a category"]]) {
    if (!want(key)) continue;
    const v = typeof b[key] === "string" ? b[key].trim() : "";
    if (!v) return { error: `Please add ${label}.` };
    if (v.length > 191) return { error: `The ${key} is too long (up to 191 characters).` };
    data[key] = v;
  }
  if (want("priceUsd")) {
    const raw = b.priceUsd;
    const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
    if (!Number.isFinite(n) || n < 0 || n > 1e9) return { error: "Please enter a valid price." };
    data.priceUsd = n;
  }
  // Optional measurement: a size number and a unit, shown as "50 ml". Both may be left blank,
  // and one without the other is refused so a product never shows a number with no unit.
  if (want("sizeValue")) {
    const raw = b.sizeValue;
    if (blank(raw)) data.sizeValue = null;
    else {
      const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw.trim()) : NaN;
      if (!Number.isFinite(n) || n <= 0 || n > 1e9) return { error: "Please enter the size as a number greater than zero, or leave it blank." };
      data.sizeValue = n;
    }
  }
  if (want("unit")) {
    if (blank(b.unit)) data.unit = null;
    else {
      const code = String(b.unit).trim().toLowerCase();
      if (!VALID_UNITS.includes(code)) return { error: `Please choose a unit: ${VALID_UNITS.join(", ")}.` };
      data.unit = code;
    }
  }
  // Both measurement fields are sent together by the admin form, so the pair can be checked here.
  // A size with no unit (or a unit with no size) would show as "50" or a bare unit, so it is refused.
  if ("sizeValue" in data && "unit" in data && (data.sizeValue === null) !== (data.unit === null)) {
    return { error: "Please give both a size and a unit, or leave both blank." };
  }

  // The old weight pair is retired but still accepted, so nothing breaks if it is sent.
  if (want("weightValue")) {
    const raw = b.weightValue;
    if (blank(raw)) data.weightValue = null;
    else {
      const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw.trim()) : NaN;
      if (!Number.isFinite(n) || n < 0 || n > 1e9) return { error: "Please enter a valid weight or volume." };
      data.weightValue = n;
    }
  }
  if (want("weightUnit")) {
    if (blank(b.weightUnit)) data.weightUnit = null;
    else if (!VALID_WEIGHT_UNITS.includes(b.weightUnit)) return { error: `Please choose a unit: ${VALID_WEIGHT_UNITS.join(", ")}.` };
    else data.weightUnit = b.weightUnit;
  }
  if (want("description")) {
    const v = typeof b.description === "string" ? b.description.trim() : "";
    if (!v) return { error: "Please add a description." };
    if (Buffer.byteLength(v, "utf8") > DESCRIPTION_MAX_BYTES) return { error: "The description is too long. The limit is about 10,000 words." };
    data.description = v;
  }
  if (want("images")) {
    const list = b.images == null ? [] : b.images;
    if (!Array.isArray(list) || list.some((x) => typeof x !== "string")) return { error: "The photo is not valid. Please upload it again." };
    const json = JSON.stringify(list);
    if (json.length > IMAGES_MAX) return { error: "The photo address is too long. Please upload the photo again." };
    data.images = json;
  }
  // Optional stock: a whole number of units left, or blank when stock is not counted. 0 shows as out of stock.
  if (want("stock")) {
    const raw = b.stock;
    if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "")) data.stock = null;
    else {
      const n = typeof raw === "number" ? raw : typeof raw === "string" && /^\d{1,7}$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
      if (!Number.isInteger(n) || n < 0 || n > 1000000) return { error: "Please enter the stock as a whole number, or leave it blank if you do not count it." };
      data.stock = n;
    }
  }
  return { data };
}

router.get("/", async (req, res) => {
  const products = await prisma.product.findMany();
  res.json(products);
});

// ---- Cart (logged-in clients only) ----
// There is no guest cart or guest checkout: the cart always belongs to the client's account (Order.memberId).
const asClient = [requireAuth, requireRole("CLIENT")];
const MAX_QTY = 99;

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

// Money is added up in whole cents, never as floating point dollars.
function cartView(order) {
  const items = (order ? order.items : []).map((i) => {
    const cents = i.product ? Math.round(Number(i.product.priceUsd) * 100) * i.quantity : 0;
    const problem = issueOf(i); // REMOVED, OUT_OF_STOCK or LOW_STOCK, with a clear message (or null)
    return {
      id: i.id, quantity: i.quantity, lineUsd: cents / 100, _cents: cents,
      product: i.product ? { id: i.product.id, name: i.product.name, priceUsd: i.product.priceUsd, images: i.product.images } : null,
      issue: problem ? problem.issue : null, message: problem ? problem.message : null, available: problem && problem.available != null ? problem.available : null,
    };
  });
  const subtotal = items.reduce((s, i) => s + i._cents, 0);
  return {
    items: items.map(({ _cents, ...rest }) => rest), // eslint-disable-line no-unused-vars
    count: items.reduce((s, i) => s + i.quantity, 0),
    subtotalUsd: subtotal / 100,
  };
}

async function loadCartWithItems(orderId) {
  return prisma.order.findUnique({ where: { id: orderId }, include: { items: { include: { product: true } } } });
}

// GET /api/products/cart — the logged-in client's cart.
// Must be registered before GET /:id, or "cart" is matched as a product id
// (same reason /admin/all sits above /:id in treatments.js).
router.get("/cart", ...asClient, async (req, res) => {
  const found = await findOrAdoptCart(req.user.sub, req.cookies && req.cookies.cartToken);
  res.json(cartView(found ? await loadCartWithItems(found.id) : null));
});

// POST /api/products/cart/add { productId, quantity } — adding something already in the cart adds to its quantity.
router.post("/cart/add", ...asClient, async (req, res) => {
  const { productId } = req.body || {};
  const quantity = Number.isInteger(req.body && req.body.quantity) && req.body.quantity > 0 ? req.body.quantity : 1;
  const product = typeof productId === "string"
    ? await prisma.product.findUnique({ where: { id: productId }, select: { id: true, name: true, stock: true } })
    : null;
  if (!product) return res.status(400).json({ error: "We could not find that product." });
  if (product.stock != null && product.stock <= 0) return res.status(409).json({ error: `We are sorry, ${product.name} is out of stock.`, code: "OUT_OF_STOCK" });

  let order = await findOrAdoptCart(req.user.sub, req.cookies && req.cookies.cartToken);
  if (!order) order = await prisma.order.create({ data: { memberId: req.user.sub, status: "pending" } });
  const line = await prisma.orderItem.findFirst({ where: { orderId: order.id, productId } });
  if (line) {
    await prisma.orderItem.update({ where: { id: line.id }, data: { quantity: Math.min(MAX_QTY, line.quantity + quantity) } });
  } else {
    await prisma.orderItem.create({ data: { orderId: order.id, productId, quantity: Math.min(MAX_QTY, quantity) } });
  }
  res.status(201).json(cartView(await loadCartWithItems(order.id)));
});

// PATCH /api/products/cart/items/:itemId { quantity } — change a line's quantity (1 to 99).
router.patch("/cart/items/:itemId", ...asClient, async (req, res) => {
  const q = req.body && req.body.quantity;
  if (!Number.isInteger(q) || q < 1 || q > MAX_QTY) return res.status(400).json({ error: `Please choose a quantity from 1 to ${MAX_QTY}.` });
  const order = await findOrAdoptCart(req.user.sub, req.cookies && req.cookies.cartToken);
  const line = order ? await prisma.orderItem.findFirst({ where: { id: req.params.itemId, orderId: order.id } }) : null;
  if (!line) return res.status(404).json({ error: "That item is not in your cart." }); // another client's line is a 404 too
  await prisma.orderItem.update({ where: { id: line.id }, data: { quantity: q } });
  res.json(cartView(await loadCartWithItems(order.id)));
});

// DELETE /api/products/cart/items/:itemId — remove a line from the cart.
router.delete("/cart/items/:itemId", ...asClient, async (req, res) => {
  const order = await findOrAdoptCart(req.user.sub, req.cookies && req.cookies.cartToken);
  const line = order ? await prisma.orderItem.findFirst({ where: { id: req.params.itemId, orderId: order.id } }) : null;
  if (!line) return res.status(404).json({ error: "That item is not in your cart." });
  await prisma.orderItem.delete({ where: { id: line.id } });
  res.json(cartView(await loadCartWithItems(order.id)));
});

router.get("/:id", async (req, res) => {
  const product = await prisma.product.findUnique({ where: { id: req.params.id } });
  if (!product) return res.status(404).json({ error: "Not found" });
  res.json(product);
});

router.post("/", requireAuth, requireRole("SUPER_ADMIN"), async (req, res) => {
  const r = parseProduct(req.body, false);
  if (r.error) return res.status(400).json({ error: r.error });
  const product = await prisma.product.create({ data: r.data });
  res.status(201).json(product);
});

// PUT /api/products/:id — only the fields that are sent are checked and changed; anything else is ignored.
// A missing product is a 404 (see errorHandler), a bad value is a 400 with a clear message.
router.put("/:id", requireAuth, requireRole("SUPER_ADMIN"), async (req, res) => {
  const r = parseProduct(req.body, true);
  if (r.error) return res.status(400).json({ error: r.error });
  if (!Object.keys(r.data).length) return res.status(400).json({ error: "There was nothing to change." });
  const product = await prisma.product.update({ where: { id: req.params.id }, data: r.data });
  res.json(product);
});

router.delete("/:id", requireAuth, requireRole("SUPER_ADMIN"), async (req, res) => {
  await prisma.product.delete({ where: { id: req.params.id } });
  res.status(204).send();
});

module.exports = router;
module.exports.parseProduct = parseProduct;
module.exports.VALID_UNITS = VALID_UNITS;
