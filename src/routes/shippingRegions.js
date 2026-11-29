const express = require("express");
const prisma = require("../lib/prisma");
const { requireAuth, requireRole } = require("../middleware/auth");
const { usd } = require("../lib/paymentRules");

const router = express.Router();

// Shipping regions: the Super Admin adds, edits and deactivates them; Staff can only view the table.
// Clients never use this route: checkout offers them the active ones (GET /api/shop/regions).
const view = (r) => ({ id: r.id, name: r.name, rateUsd: usd(r.rateCents), isActive: r.isActive, updatedAt: r.updatedAt || r.createdAt });

// A rate in dollars with up to two decimals (0 is allowed for free delivery). -> cents or null
function parseRate(v) {
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : "";
  const m = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(s);
  return m ? Number(m[1]) * 100 + Number((m[2] || "").padEnd(2, "0") || 0) : null;
}
function parseName(v) {
  const n = typeof v === "string" ? v.trim() : "";
  if (!n) return { error: "Please enter a region name." };
  if (n.length > 120) return { error: "The region name is too long (up to 120 characters)." };
  return { name: n };
}

// GET /api/shipping-regions — Super Admin and Staff (inactive ones included, marked as such).
router.get("/", requireAuth, requireRole("SUPER_ADMIN", "STAFF"), async (req, res) => {
  const rows = await prisma.shippingRegion.findMany({ orderBy: { name: "asc" } });
  res.json({ canEdit: req.user.role === "SUPER_ADMIN", regions: rows.sort((a, b) => a.name.localeCompare(b.name)).map(view) });
});

// POST /api/shipping-regions { name, rateUsd } — Super Admin only.
router.post("/", requireAuth, requireRole("SUPER_ADMIN"), async (req, res) => {
  const n = parseName((req.body || {}).name);
  if (n.error) return res.status(400).json({ error: n.error });
  const rateCents = parseRate((req.body || {}).rateUsd);
  if (rateCents == null) return res.status(400).json({ error: "Please enter the shipping rate in dollars, for example 7.50." });
  if (await prisma.shippingRegion.findUnique({ where: { name: n.name } })) return res.status(409).json({ error: "A region with that name already exists." });
  const r = await prisma.shippingRegion.create({ data: { name: n.name, rateCents, isActive: true, createdById: req.user.sub } });
  res.status(201).json(view(r));
});

// PATCH /api/shipping-regions/:id { name?, rateUsd?, isActive? } — Super Admin only. Orders already placed keep their own copy.
router.patch("/:id", requireAuth, requireRole("SUPER_ADMIN"), async (req, res) => {
  const r = await prisma.shippingRegion.findUnique({ where: { id: req.params.id } });
  if (!r) return res.status(404).json({ error: "We could not find that region." });
  const b = req.body || {};
  const data = {};
  if (b.name !== undefined) {
    const n = parseName(b.name);
    if (n.error) return res.status(400).json({ error: n.error });
    const other = await prisma.shippingRegion.findUnique({ where: { name: n.name } });
    if (other && other.id !== r.id) return res.status(409).json({ error: "A region with that name already exists." });
    data.name = n.name;
  }
  if (b.rateUsd !== undefined) {
    const cents = parseRate(b.rateUsd);
    if (cents == null) return res.status(400).json({ error: "Please enter the shipping rate in dollars, for example 7.50." });
    data.rateCents = cents;
  }
  if (b.isActive !== undefined) {
    if (typeof b.isActive !== "boolean") return res.status(400).json({ error: "isActive must be true or false." });
    data.isActive = b.isActive;
  }
  if (!Object.keys(data).length) return res.status(400).json({ error: "Nothing to change." });
  res.json(view(await prisma.shippingRegion.update({ where: { id: r.id }, data })));
});

module.exports = router;
