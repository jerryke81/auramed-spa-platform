const express = require("express");
const prisma = require("../lib/prisma");
const { requireAuth, requireRole } = require("../middleware/auth");
const coupons = require("../lib/coupons");

const router = express.Router();
router.use(requireAuth, requireRole("SUPER_ADMIN")); // Super Admin only: create, edit, deactivate, list

async function viewOf(c) {
  let usedBy = null;
  if (c.redeemedById) {
    const m = await prisma.member.findUnique({ where: { id: c.redeemedById }, select: { firstName: true, lastName: true } });
    usedBy = m ? `${m.firstName} ${m.lastName}`.trim() : "A client (since removed)";
  }
  return coupons.adminView(c, usedBy);
}

// GET /api/coupons
router.get("/", async (req, res) => {
  const rows = await prisma.coupon.findMany({ orderBy: { createdAt: "desc" } });
  res.json(await Promise.all(rows.map(viewOf)));
});

// POST /api/coupons { code, percent }
router.post("/", async (req, res) => {
  const code = coupons.normalizeCode((req.body || {}).code);
  const percent = Number((req.body || {}).percent);
  if (!coupons.validCode(code)) return res.status(400).json({ error: "Please use 3 to 40 letters, numbers, hyphens or underscores for the code." });
  if (!coupons.validPercent(percent)) return res.status(400).json({ error: "Please enter a whole-number percentage from 1 to 100." });
  if (await prisma.coupon.findUnique({ where: { code } })) return res.status(409).json({ error: "That code already exists." });
  const c = await prisma.coupon.create({ data: { code, percent, isActive: true, createdById: req.user.sub } });
  res.status(201).json(await viewOf(c));
});

// PATCH /api/coupons/:id { code?, percent?, isActive? } — the code and percentage can change only until the coupon is used.
router.patch("/:id", async (req, res) => {
  const c = await prisma.coupon.findUnique({ where: { id: req.params.id } });
  if (!c) return res.status(404).json({ error: "We could not find that coupon." });
  const b = req.body || {};
  const data = {};
  if (b.code !== undefined || b.percent !== undefined) {
    if (c.redeemedAt) return res.status(409).json({ error: "This coupon has been used, so its code and percentage can no longer change." });
    if (b.code !== undefined) {
      const code = coupons.normalizeCode(b.code);
      if (!coupons.validCode(code)) return res.status(400).json({ error: "Please use 3 to 40 letters, numbers, hyphens or underscores for the code." });
      const other = await prisma.coupon.findUnique({ where: { code } });
      if (other && other.id !== c.id) return res.status(409).json({ error: "That code already exists." });
      data.code = code;
    }
    if (b.percent !== undefined) {
      const percent = Number(b.percent);
      if (!coupons.validPercent(percent)) return res.status(400).json({ error: "Please enter a whole-number percentage from 1 to 100." });
      data.percent = percent;
    }
  }
  if (b.isActive !== undefined) {
    if (typeof b.isActive !== "boolean") return res.status(400).json({ error: "isActive must be true or false." });
    data.isActive = b.isActive;
  }
  if (!Object.keys(data).length) return res.status(400).json({ error: "Nothing to change." });
  res.json(await viewOf(await prisma.coupon.update({ where: { id: c.id }, data })));
});

module.exports = router;
