// Admin "Clients" panel: everyone who has registered.
//   Super Admin: the full list, and delete (no edit endpoint, by the client's original spec).
//   Staff and Specialists: read-only, limited fields only (name, email, phone, client or member, member tier).
// Specialists' booking data stays scoped to their own bookings elsewhere (src/routes/specialistPortal.js).
const express = require("express");
const prisma = require("../lib/prisma");
const { requireAuth, requireRole, checkSpecialistLogin } = require("../middleware/auth");
const { clientAdminRow, clientLimitedRow } = require("../lib/clientFields");

const router = express.Router();

// Who may view clients. A specialist's login is also checked in the database (active, password changed).
const CLIENT_VIEW_ROLES = ["SUPER_ADMIN", "STAFF", "SPECIALIST"];
const viewers = [
  requireAuth,
  requireRole(...CLIENT_VIEW_ROLES),
  (req, res, next) => (req.user.role === "SPECIALIST" ? checkSpecialistLogin(req, res, next) : next()),
];

router.get("/", ...viewers, async (req, res) => {
  const isSuper = req.user.role === "SUPER_ADMIN";
  const members = await prisma.member.findMany({
    select: { id: true, firstName: true, lastName: true, email: true, mobile: true, createdAt: true, emailUnsubscribedAt: true },
    orderBy: isSuper ? { createdAt: "desc" } : undefined,
  });
  const memberships = await prisma.membership.findMany({ where: { status: { in: ["PENDING", "ACTIVE"] } } });
  const byClient = new Map();
  for (const m of memberships) {
    if (!byClient.has(m.memberId)) byClient.set(m.memberId, []);
    byClient.get(m.memberId).push(m);
  }
  if (isSuper) return res.json(members.map((c) => clientAdminRow(c, byClient.get(c.id) || [])));
  res.json(members
    .map((c) => clientLimitedRow(c, byClient.get(c.id) || []))
    .sort((x, y) => x.name.localeCompare(y.name)));
});

router.delete("/:id", requireAuth, requireRole("SUPER_ADMIN"), async (req, res) => {
  const id = req.params.id;
  const [bookings, orders, memberships] = await Promise.all([
    prisma.booking.count({ where: { memberId: id } }),
    prisma.order.count({ where: { memberId: id } }),
    prisma.membership.count({ where: { memberId: id } }),
  ]);
  if (bookings || orders || memberships) {
    return res.status(409).json({
      error: "This client has bookings, orders or a membership on record, so they cannot be deleted without losing that history.",
    });
  }
  try {
    await prisma.member.delete({ where: { id } });
  } catch (err) {
    // Loyalty ledger rows (or anything else still pointing at the client) also block deletion.
    if (err && (err.code === "P2003" || err.code === "P2025")) {
      return res.status(409).json({ error: "This client still has records linked to them, so they cannot be deleted." });
    }
    throw err;
  }
  res.status(204).send();
});

module.exports = router;
module.exports.CLIENT_VIEW_ROLES = CLIENT_VIEW_ROLES;
