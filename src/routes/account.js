// Client accounts. Mounted at /api/account and, for old links, /api/members.
// Everyone who registers is a CLIENT. Membership (a paid package) is separate and
// is always derived from Membership rows, never stored as a flag on the client.
const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const prisma = require("../lib/prisma");
const { requireAuth, requireRole } = require("../middleware/auth");
const { selfView, membershipView, money } = require("../lib/clientFields");
const { summarize, TIERS, DURATIONS } = require("../lib/membership");
const svc = require("../lib/membershipService");
const { getAdapter, paypal } = require("../lib/membershipPayment");
const { rescheduleBooking, sendFailure } = require("../lib/bookingActions");
const { notifyRescheduled } = require("../lib/rescheduleNotify");

const router = express.Router();
const asClient = [requireAuth, requireRole("CLIENT")];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function issueToken(memberId) {
  return jwt.sign({ sub: memberId, role: "CLIENT" }, process.env.JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES_IN });
}
const str = (v) => (typeof v === "string" ? v.trim() : "");

// POST /api/account/register — the multi-step form submits here as one payload.
// Returns a login token so the client can carry straight on with what they were doing.
router.post("/register", async (req, res) => {
  const b = req.body || {};
  const email = str(b.email).toLowerCase();
  if (!b.agreedToTerms) return res.status(400).json({ error: "Please agree to the terms to create your account." });
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: "Please enter a valid email address." });
  if (typeof b.password !== "string" || b.password.length < 8) {
    return res.status(400).json({ error: "Please choose a password of at least 8 characters." });
  }
  if (!str(b.firstName) || !str(b.lastName) || !str(b.mobile)) {
    return res.status(400).json({ error: "Please enter your first name, last name and mobile number." });
  }
  const dob = new Date(b.dob);
  if (Number.isNaN(dob.getTime())) return res.status(400).json({ error: "Please enter a valid date of birth." });

  if (await prisma.member.findUnique({ where: { email } })) {
    return res.status(409).json({ error: "An account with this email already exists. Please log in instead." });
  }

  const passwordHash = await bcrypt.hash(b.password, 10);
  const member = await prisma.member.create({
    data: {
      firstName: str(b.firstName), middleName: str(b.middleName) || null, lastName: str(b.lastName),
      gender: b.gender, dob, nationality: b.nationality, profilePhotoUrl: b.profilePhotoUrl || null,
      mobile: str(b.mobile), email, physicalAddress: b.physicalAddress, passwordHash,
      healthConditions: JSON.stringify(b.healthConditions || []),
      interestedServices: JSON.stringify(b.interestedServices || []),
      emergencyContactName: b.emergencyContactName,
      emergencyContactRelationship: b.emergencyContactRelationship,
      emergencyContactPhone: b.emergencyContactPhone,
      marketingOptIn: !!b.marketingOptIn, agreedToTerms: !!b.agreedToTerms,
    },
  });
  res.status(201).json({ id: member.id, email: member.email, token: issueToken(member.id) });
});

// POST /api/account/login
router.post("/login", async (req, res) => {
  const { email, password } = req.body || {};
  if (typeof email !== "string" || typeof password !== "string") {
    return res.status(400).json({ error: "Please enter your email and password." });
  }
  const member = await prisma.member.findUnique({ where: { email: email.trim().toLowerCase() } });
  if (!member || !(await bcrypt.compare(password, member.passwordHash))) {
    return res.status(401).json({ error: "That email and password do not match." });
  }
  res.json({ token: issueToken(member.id) });
});

async function loadSelf(memberId) {
  const member = await prisma.member.findUnique({
    where: { id: memberId },
    select: { id: true, firstName: true, lastName: true, email: true, mobile: true, loyaltyPoints: true },
  });
  if (!member) return null;
  const [memberships, bookings] = await Promise.all([
    prisma.membership.findMany({ where: { memberId } }),
    prisma.booking.findMany({
      where: { memberId },
      include: { treatment: true, specialist: true },
      orderBy: { requestedDatetime: "desc" },
    }),
  ]);
  return selfView(member, memberships, bookings);
}

// GET /api/account/me — profile, membership status and bookings, whitelisted.
router.get("/me", ...asClient, async (req, res) => {
  const me = await loadSelf(req.user.sub);
  if (!me) return res.status(404).json({ error: "We could not find your account." });
  res.json(me);
});

// PATCH /api/account/profile — name, email and phone only.
router.patch("/profile", ...asClient, async (req, res) => {
  const b = req.body || {};
  const data = {};
  if (b.firstName !== undefined) { data.firstName = str(b.firstName); if (!data.firstName) return res.status(400).json({ error: "Please enter your first name." }); }
  if (b.lastName !== undefined) { data.lastName = str(b.lastName); if (!data.lastName) return res.status(400).json({ error: "Please enter your last name." }); }
  if (b.mobile !== undefined) { data.mobile = str(b.mobile); if (!data.mobile) return res.status(400).json({ error: "Please enter your phone number." }); }
  if (b.email !== undefined) {
    data.email = str(b.email).toLowerCase();
    if (!EMAIL_RE.test(data.email)) return res.status(400).json({ error: "Please enter a valid email address." });
    const other = await prisma.member.findUnique({ where: { email: data.email } });
    if (other && other.id !== req.user.sub) return res.status(409).json({ error: "That email address is already used by another account." });
  }
  if (!Object.keys(data).length) return res.status(400).json({ error: "There was nothing to update." });
  await prisma.member.update({ where: { id: req.user.sub }, data });
  res.json(await loadSelf(req.user.sub));
});

// POST /api/account/bookings/:id/reschedule { date, time } — the client moves their own appointment, once.
// Another client's booking is reported as not found.
router.post("/bookings/:id/reschedule", ...asClient, async (req, res) => {
  const actor = { role: "CLIENT", id: req.user.sub };
  const r = await rescheduleBooking(req.params.id, req.body || {}, actor, { memberId: req.user.sub });
  if (sendFailure(res, r)) return;
  notifyRescheduled(req.params.id, r.oldDatetime, r.newDatetime, actor).catch(() => {});
  res.json({ ok: true, requestedDatetime: r.newDatetime });
});

// GET /api/account/membership/plans — prices and privileges, for logged-in clients only.
router.get("/membership/plans", ...asClient, async (req, res) => {
  const [fees, tiers, memberships] = await Promise.all([
    prisma.membershipFee.findMany(),
    prisma.membershipTier.findMany(),
    prisma.membership.findMany({ where: { memberId: req.user.sub } }),
  ]);
  const plans = TIERS.map((tier) => ({
    tier,
    privileges: (tiers.find((t) => t.tier === tier) || {}).privileges || "",
    prices: DURATIONS.map((months) => {
      const f = fees.find((x) => x.tier === tier && x.months === months);
      return { months, priceUsd: f ? money(f.priceUsd) : null };
    }),
  }));
  res.json({
    plans,
    membership: membershipView(summarize(memberships)),
    paymentMode: getAdapter().name, // MANUAL | PAYPAL
  });
});

// POST /api/account/membership/purchase { tier, months }
router.post("/membership/purchase", ...asClient, async (req, res) => {
  const { tier, months } = req.body || {};
  const r = await svc.createPurchase(req.user.sub, tier, months);
  if (r.error === "BAD_PACKAGE") return res.status(400).json({ error: "Please choose a package and a length of membership." });
  if (r.error === "NO_PRICE") return res.status(400).json({ error: "That package is not available right now. Please contact us." });
  if (r.error === "TIER_CHANGE_WHILE_ACTIVE") {
    return res.status(409).json({ error: `You are a ${r.activeTier} member until ${new Date(r.activeUntil).toISOString().slice(0, 10)}. You can renew your current package now, or choose another one when it ends.` });
  }
  const m = r.membership;
  const adapter = getAdapter();
  const base = (process.env.SITE_URL || process.env.CLIENT_ORIGIN || `${req.protocol}://${req.get("host")}`).replace(/\/$/, "");

  if (adapter.name === "PAYPAL") {
    try {
      const co = await adapter.createCheckout(
        { id: m.id, tier: m.tier, months: m.months, priceUsd: Number(m.priceUsd).toFixed(2) },
        { returnUrl: `${base}/api/account/membership/paypal/return`, cancelUrl: `${base}/account/membership.html?cancelled=1` }
      );
      await prisma.membership.update({ where: { id: m.id }, data: { paymentMethod: "PAYPAL", paymentRef: co.ref } });
      return res.status(201).json({ mode: "PAYPAL", approvalUrl: co.approvalUrl, membershipId: m.id });
    } catch (err) {
      console.error("[membership] PayPal could not start:", err.message);
      // Fall through: the request stays pending and the team can still activate it by hand.
    }
  }
  res.status(201).json({
    mode: "MANUAL",
    membershipId: m.id,
    message: "We have your membership request. Our team will activate your membership once your payment is received, and we will be in touch about how to pay.",
  });
});

// GET /api/account/membership/paypal/return?token=<PayPal order id> — PayPal sends the
// browser here after approval. We capture, check the amount, then activate.
router.get("/membership/paypal/return", async (req, res) => {
  const ref = typeof req.query.token === "string" ? req.query.token : "";
  const m = ref ? await prisma.membership.findUnique({ where: { paymentRef: ref } }) : null;
  if (!m) return res.redirect("/account/membership.html?paid=0");
  if (m.status === "ACTIVE") return res.redirect("/account/membership.html?paid=1");
  if (m.status !== "PENDING") return res.redirect("/account/membership.html?paid=0");
  let paid = false;
  try {
    paid = (await paypal.capture(ref, Number(m.priceUsd).toFixed(2))).paid;
  } catch (err) {
    console.error("[membership] PayPal capture failed:", err.message);
  }
  if (!paid) return res.redirect("/account/membership.html?paid=0");
  await svc.activate(m.id, { type: "SYSTEM", id: null }, { action: "PAID_ONLINE", note: "PayPal order " + ref });
  res.redirect("/account/membership.html?paid=1");
});

module.exports = router;
