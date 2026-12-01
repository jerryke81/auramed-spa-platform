// Admin side of memberships: fees, the Members panel, and corrections.
const express = require("express");
const prisma = require("../lib/prisma");
const { requireAuth, requireRole } = require("../middleware/auth");
const { TIERS, DURATIONS, EXPIRED_RECENTLY_DAYS, MONTHLY_USD, RETIRED_TIERS, addDays, stateOf, parsePrice } = require("../lib/membership");
const { memberRow, pendingRow, auditView } = require("../lib/clientFields");
const svc = require("../lib/membershipService");

const router = express.Router();
const SUPER = requireRole("SUPER_ADMIN");
const VIEW = requireRole("SUPER_ADMIN", "STAFF");
const MEMBER_SELECT = { id: true, firstName: true, lastName: true, email: true, mobile: true };
const actorOf = (req) => ({ type: "ADMIN", id: req.user.sub });

// ---- Fees and privileges (Super Admin) ----

// GET /api/memberships/fees
router.get("/fees", requireAuth, SUPER, async (req, res) => {
  const [fees, tiers] = await Promise.all([prisma.membershipFee.findMany(), prisma.membershipTier.findMany()]);
  // Retired packages are listed separately, and only while someone is still on one, so the
  // Super Admin can see what an existing member was promised without being able to sell it.
  const held = await prisma.membership.findMany({ where: { tier: { in: RETIRED_TIERS } }, select: { tier: true } });
  const stillHeld = RETIRED_TIERS.filter((t) => held.some((h) => h.tier === t));
  res.json({
    tiers: TIERS, durations: DURATIONS, monthlyUsd: MONTHLY_USD,
    retiredTiers: stillHeld,
    fees: fees.map((f) => ({ tier: f.tier, months: f.months, priceUsd: Number(f.priceUsd).toFixed(2) })),
    privileges: Object.fromEntries(
      [...TIERS, ...stillHeld].map((t) => [t, (tiers.find((x) => x.tier === t) || {}).privileges || ""])
    ),
  });
});

// PUT /api/memberships/fees { fees: [{tier, months, priceUsd}], privileges: { PREMIUM, VIP } }
router.put("/fees", requireAuth, SUPER, async (req, res) => {
  const { fees = [], privileges = {} } = req.body || {};
  const ops = [];
  for (const f of fees) {
    const price = parsePrice(f.priceUsd);
    if (!TIERS.includes(f.tier) || !DURATIONS.includes(Number(f.months)) || price === null) {
      return res.status(400).json({ error: `Please check the price for ${f.tier} ${f.months} month(s): use a number like 25 or 25.50.` });
    }
    ops.push(prisma.membershipFee.upsert({
      where: { tier_months: { tier: f.tier, months: Number(f.months) } },
      update: { priceUsd: price },
      create: { tier: f.tier, months: Number(f.months), priceUsd: price },
    }));
  }
  for (const tier of [...TIERS, ...RETIRED_TIERS]) {
    if (privileges[tier] === undefined) continue;
    if (typeof privileges[tier] !== "string" || privileges[tier].length > 5000) {
      return res.status(400).json({ error: `The ${tier} privileges text must be under 5000 characters.` });
    }
    ops.push(prisma.membershipTier.upsert({
      where: { tier }, update: { privileges: privileges[tier] }, create: { tier, privileges: privileges[tier] },
    }));
  }
  await prisma.$transaction(ops);
  res.json({ ok: true });
});

// ---- Members panel ----

// GET /api/memberships/members — clients with an active package, plus expired recently.
// Staff get name, tier and dates only. Super Admin also gets contact details, price and pending requests.
router.get("/members", requireAuth, VIEW, async (req, res) => {
  const isSuper = req.user.role === "SUPER_ADMIN";
  const now = new Date();
  const cutoff = addDays(now, -EXPIRED_RECENTLY_DAYS);
  const rows = await prisma.membership.findMany({
    where: { status: "ACTIVE", expiresAt: { gt: cutoff } },
    include: { member: { select: MEMBER_SELECT } },
    orderBy: { expiresAt: "asc" },
  });
  const active = [];
  const expiredRecently = [];
  for (const m of rows) {
    const s = stateOf(m, now);
    if (s === "ACTIVE") active.push(memberRow(m.member, m, now, isSuper));
    else if (s === "EXPIRED") expiredRecently.push(memberRow(m.member, m, now, isSuper));
    // UPCOMING renewals are folded into the member's running row, not listed on their own.
  }
  const out = { active, expiredRecently, expiredRecentlyDays: EXPIRED_RECENTLY_DAYS };
  // Both roles see requests waiting for payment (Staff can mark them paid); Staff get no contact details.
  const pending = await prisma.membership.findMany({
    where: { status: "PENDING" }, include: { member: { select: MEMBER_SELECT } }, orderBy: { createdAt: "asc" },
  });
  out.pending = pending.map((m) => pendingRow(m.member, m, isSuper));
  res.json(out);
});

// ---- Corrections (Super Admin) ----

const FAIL = {
  NOT_FOUND: [404, "We could not find that membership."],
  NOT_PENDING: [409, "That membership is not waiting for payment."],
  NOT_ACTIVE: [409, "Only a paid membership can be extended."],
  ALREADY_CANCELLED: [409, "That membership is already cancelled."],
  TIER_CHANGE_WHILE_ACTIVE: [409, "This client is still an active member on another tier. Cancel or let it end first."],
};
function fail(res, r) {
  const [code, msg] = FAIL[r.error] || [400, "That did not work."];
  return res.status(code).json({ error: msg });
}

// POST /api/memberships/:id/activate — "Mark paid and activate" (Super Admin and Staff).
// Extend and cancel below stay Super Admin only.
router.post("/:id/activate", requireAuth, VIEW, async (req, res) => {
  const r = await svc.activate(req.params.id, actorOf(req), { note: (req.body && req.body.note) || undefined });
  if (r.error) return fail(res, r);
  res.json({ ok: true, startsAt: r.membership.startsAt, expiresAt: r.membership.expiresAt });
});

// POST /api/memberships/:id/extend { months | days, note } — negative numbers shorten.
router.post("/:id/extend", requireAuth, SUPER, async (req, res) => {
  const { months, days, note } = req.body || {};
  const m = Number.isInteger(months) && months !== 0 ? months : null;
  const d = Number.isInteger(days) && days !== 0 ? days : null;
  if ((!m && !d) || (m && d) || Math.abs(m || d) > 3650) {
    return res.status(400).json({ error: "Please give a whole number of months or days (not both)." });
  }
  if (!note || !String(note).trim()) return res.status(400).json({ error: "Please add a short note saying why." });
  const r = await svc.extend(req.params.id, { months: m, days: d }, actorOf(req), String(note).trim());
  if (r.error) return fail(res, r);
  res.json({ ok: true, expiresAt: r.membership.expiresAt });
});

// POST /api/memberships/:id/cancel { note }
router.post("/:id/cancel", requireAuth, SUPER, async (req, res) => {
  const note = req.body && req.body.note && String(req.body.note).trim();
  if (!note) return res.status(400).json({ error: "Please add a short note saying why." });
  const r = await svc.cancel(req.params.id, actorOf(req), note);
  if (r.error) return fail(res, r);
  res.json({ ok: true });
});

// GET /api/memberships/:id/audit — who changed what, newest first.
router.get("/:id/audit", requireAuth, SUPER, async (req, res) => {
  const audits = await prisma.membershipAudit.findMany({
    where: { membershipId: req.params.id }, orderBy: { createdAt: "desc" },
  });
  res.json(audits.map(auditView));
});

module.exports = router;
