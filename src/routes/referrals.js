// Referrals admin (Super Admin and Staff). Referrals are recorded by name and phone when a client registers
// (or on the booking page before their first appointment) and matched to an existing client by phone number.
// See src/lib/referrals.js for the rules. The reward itself (10% off) is still applied by hand, then marked redeemed.
const express = require("express");
const prisma = require("../lib/prisma");
const { requireAuth, requireRole } = require("../middleware/auth");
const ref = require("../lib/referrals");

const router = express.Router();
const STAFF_VIEW = [requireAuth, requireRole("SUPER_ADMIN", "STAFF")];

const fullName = (m) => (m ? `${m.firstName} ${m.lastName}`.trim() : null);
const MEMBER_SELECT = { id: true, firstName: true, lastName: true, mobile: true };

const FAIL = {
  NOT_FOUND: [404, "We could not find that referral."],
  LOCKED: [409, "This referral has already earned its reward, so it can no longer be changed."],
  SELF: [400, "A client cannot refer themselves."],
  NO_CLIENT: [404, "We could not find that client."],
  INVALID: [400, "Please check the name and phone number."],
};
function fail(res, r) {
  const [code, msg] = FAIL[r.error] || [400, "That did not work."];
  return res.status(code).json({ error: r.message || msg });
}

// What staff see. A referral whose referrer is gone counts as unmatched.
function view(r, byId) {
  const referrer = r.referrerId ? byId.get(r.referrerId) : null;
  const referee = byId.get(r.refereeId);
  return {
    id: r.id,
    status: referrer ? r.status : "UNMATCHED",
    note: referrer ? null : r.note || "No client has this phone number.",
    typedName: r.referrerName, typedPhone: r.referrerPhone,
    referee: referee ? { id: referee.id, name: fullName(referee), phone: referee.mobile } : null,
    referrer: referrer ? { id: referrer.id, name: fullName(referrer), phone: referrer.mobile } : null,
    createdAt: r.createdAt, earnedAt: r.earnedAt || null, redeemedAt: r.redeemedAt || null,
  };
}

// GET /api/referrals — unmatched ones are flagged so staff can fix them.
router.get("/", ...STAFF_VIEW, async (req, res) => {
  const rows = await prisma.clientReferral.findMany({ orderBy: { createdAt: "desc" } });
  const ids = [...new Set(rows.flatMap((r) => [r.refereeId, r.referrerId]).filter(Boolean))];
  const members = await prisma.member.findMany({ where: { id: { in: ids } }, select: MEMBER_SELECT });
  const byId = new Map(members.map((m) => [m.id, m]));
  res.json(rows.map((r) => view(r, byId)));
});

// PATCH /api/referrals/:id/match { referrerId } — staff choose the right client.
router.patch("/:id/match", ...STAFF_VIEW, async (req, res) => {
  const id = req.body && req.body.referrerId;
  if (typeof id !== "string" || !id) return res.status(400).json({ error: "Please choose a client." });
  const r = await ref.setReferrer(req.params.id, id, req.user.sub);
  if (r.error) return fail(res, r);
  res.json({ ok: true, status: r.referral.status });
});

// PATCH /api/referrals/:id/details { name, phone } — staff correct what was typed; the system matches again.
router.patch("/:id/details", ...STAFF_VIEW, async (req, res) => {
  const r = await ref.correctDetails(req.params.id, req.body);
  if (r.error) return fail(res, r);
  res.json({ ok: true, status: r.referral.status });
});

// PATCH /api/referrals/:id/redeem — staff mark the reward as applied by hand.
router.patch("/:id/redeem", ...STAFF_VIEW, async (req, res) => {
  const { count } = await prisma.clientReferral.updateMany({
    where: { id: req.params.id, status: "EARNED" }, data: { status: "REDEEMED", redeemedAt: new Date() },
  });
  if (!count) {
    const exists = await prisma.clientReferral.findUnique({ where: { id: req.params.id } });
    return res.status(exists ? 409 : 404).json({ error: exists ? "Only an earned reward can be marked as redeemed." : FAIL.NOT_FOUND[1] });
  }
  res.json({ ok: true });
});

module.exports = router;
