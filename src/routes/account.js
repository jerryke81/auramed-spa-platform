// Client accounts. Mounted at /api/account and, for old links, /api/members.
// Everyone who registers is a CLIENT. Membership (a paid package) is separate and
// is always derived from Membership rows, never stored as a flag on the client.
const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const prisma = require("../lib/prisma");
const { requireAuth, requireRole } = require("../middleware/auth");
const { selfView, membershipView, money } = require("../lib/clientFields");
const { summarize, TIERS, DURATIONS, MONTHLY_USD, isRetiredTier, successorOf } = require("../lib/membership");
const svc = require("../lib/membershipService");
const { getAdapter } = require("../lib/membershipPayment");
const { completeMembershipPayment } = require("../lib/membershipPay");
const cancellations = require("../lib/cancellations");
const { rescheduleBooking, sendFailure } = require("../lib/bookingActions");
const { notifyRescheduled } = require("../lib/rescheduleNotify");
const questionnaire = require("../lib/questionnaire");
const referrals = require("../lib/referrals");
const { describeError } = require("../lib/safeLog");
const { notifyWelcome } = require("../lib/customerNotify");

const router = express.Router();
const asClient = [requireAuth, requireRole("CLIENT")];
const MIN_PASSWORD_LENGTH = 8; // same minimum as registration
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
  if (typeof b.password !== "string" || b.password.length < MIN_PASSWORD_LENGTH) {
    return res.status(400).json({ error: `Please choose a password of at least ${MIN_PASSWORD_LENGTH} characters.` });
  }
  if (!str(b.firstName) || !str(b.lastName) || !str(b.mobile)) {
    return res.status(400).json({ error: "Please enter your first name, last name and mobile number." });
  }
  const dob = new Date(b.dob);
  if (Number.isNaN(dob.getTime())) return res.status(400).json({ error: "Please enter a valid date of birth." });

  // These columns are required by the database. Name what is missing instead of failing with a 500.
  const REQUIRED = [["gender", "gender"], ["nationality", "nationality"], ["physicalAddress", "address"],
    ["emergencyContactName", "emergency contact name"], ["emergencyContactRelationship", "emergency contact relationship"],
    ["emergencyContactPhone", "emergency contact phone"]];
  const missing = REQUIRED.filter(([k]) => !str(b[k])).map(([, label]) => label);
  if (missing.length) return res.status(400).json({ error: "Please complete these details: " + missing.join(", ") + "." });

  if (await prisma.member.findUnique({ where: { email } })) {
    return res.status(409).json({ error: "An account with this email already exists. Please log in instead." });
  }

  // "Were you referred by someone?" is optional, but if it is filled in it must be complete (checked before the account is made).
  const wantsReferral = b.referredBy && typeof b.referredBy === "object" && (b.referredBy.name || b.referredBy.phone);
  let referral = null;
  if (wantsReferral) {
    referral = referrals.parseReferredBy(b.referredBy);
    if (referral.error) return res.status(400).json({ error: referral.error });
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
  // Record the referral (matched to an existing client by phone number). Never blocks or fails registration.
  if (referral) {
    try { await referrals.recordReferral(member.id, referral); }
    catch (err) { console.error("[referral] could not record:", describeError(err)); }
  }
  // Welcome email. Not awaited: the account exists already, and email must never slow or fail registration.
  notifyWelcome(member).catch((err) => console.error("[email] WELCOME:", describeError(err)));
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
  // mustChangePassword is true for an account the clinic created (the client import). The
     // portal sends those clients to the change-password page before anything else.
  res.json({ token: issueToken(member.id), mustChangePassword: member.mustChangePassword === true });
});

async function loadSelf(memberId) {
  const member = await prisma.member.findUnique({
    where: { id: memberId },
    select: { id: true, firstName: true, lastName: true, email: true, mobile: true, loyaltyPoints: true, mustChangePassword: true },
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
  const status = await questionnaire.formStatuses(bookings); // COMPLETED | PENDING | null, no answers
  const view = selfView(member, memberships, bookings.map((b) => ({ ...b, formStatus: status.get(b.id) || null })));
  // Only whether a referral is on file and whether one can still be added (before the first appointment): never who.
  const recorded = !!(await prisma.clientReferral.findUnique({ where: { refereeId: memberId } }));
  view.referral = { recorded, canAdd: !recorded && !(await referrals.hasConfirmedBooking(memberId)) };
  // Whether each appointment can be cancelled online (only with payments on): the 48-hour rule and the refund shown.
  for (const b of view.bookings) b.cancel = await cancellations.clientCancelInfo({ id: b.id, status: b.status, requestedDatetime: b.requestedDatetime });
  return view;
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
  try {
    await prisma.member.update({ where: { id: req.user.sub }, data });
  } catch (err) {
    // Two people saving the same new address at once: the database's unique rule decides.
    if (err && err.code === "P2002") return res.status(409).json({ error: "That email address is already used by another account." });
    throw err;
  }
  res.json(await loadSelf(req.user.sub));
});

// POST /api/account/password { currentPassword, newPassword } — the signed-in client changes their own password.
// The current password is required. The minimum length is the one registration uses (8).
// Wrong current password is a 400, not a 401: the pages treat 401 as "your session has ended".
// Other sessions are not revoked (tokens are stateless).
router.post("/password", ...asClient, async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (typeof currentPassword !== "string" || !currentPassword) {
    return res.status(400).json({ error: "Please enter your current password." });
  }
  if (typeof newPassword !== "string" || newPassword.length < MIN_PASSWORD_LENGTH) {
    return res.status(400).json({ error: `Please choose a new password of at least ${MIN_PASSWORD_LENGTH} characters.` });
  }
  const member = await prisma.member.findUnique({ where: { id: req.user.sub } });
  if (!member) return res.status(404).json({ error: "We could not find your account." });
  if (!(await bcrypt.compare(currentPassword, member.passwordHash))) {
    return res.status(400).json({ error: "Your current password is not correct." });
  }
  // Clearing mustChangePassword in the same write is what lets an imported client out of the
  // change-password page.
  await prisma.member.update({
    where: { id: member.id },
    data: { passwordHash: await bcrypt.hash(newPassword, 10), mustChangePassword: false },
  });
  res.json({ ok: true });
});

// ---- Pre-treatment questionnaire (health data: the client sees and edits only their own) ----

// GET /api/account/forms/:treatmentId — the questions to show on the booking page.
router.get("/forms/:treatmentId", ...asClient, async (req, res) => {
  const form = await questionnaire.loadForm(req.params.treatmentId);
  if (!form) return res.status(404).json({ error: "We could not find that treatment." });
  if (!form.questions.length) return res.json({ questions: [] });
  res.json({
    intro: form.intro, questions: form.questions,
    privacyNote: await questionnaire.getPrivacyNote(), consentText: questionnaire.CONSENT_TEXT,
  });
});

const EDITABLE = ["PENDING", "CONFIRMED"]; // until the appointment is marked complete (or it is declined or cancelled)

// GET /api/account/bookings/:id/questionnaire — the form with this client's answers, if any.
router.get("/bookings/:id/questionnaire", ...asClient, async (req, res) => {
  const b = await prisma.booking.findFirst({ where: { id: req.params.id, memberId: req.user.sub }, include: { treatment: true } });
  if (!b) return res.status(404).json({ error: "We could not find that appointment." });
  const row = await prisma.bookingQuestionnaire.findUnique({ where: { bookingId: b.id } });
  const base = {
    bookingId: b.id, treatment: b.treatment ? b.treatment.name : null, requestedDatetime: b.requestedDatetime,
    canEdit: EDITABLE.includes(b.status), privacyNote: await questionnaire.getPrivacyNote(), consentText: questionnaire.CONSENT_TEXT,
  };
  if (row) return res.json({ ...base, status: "COMPLETED", ...questionnaire.answersView(row) });
  const form = await questionnaire.loadForm(b.treatmentId);
  if (!form || !form.questions.length) return res.json({ ...base, status: "NONE", form: null, answers: {} });
  res.json({ ...base, status: "PENDING", form, answers: {} });
});

// PUT /api/account/bookings/:id/questionnaire { answers, consent } — fill in or update, until marked complete.
// Answers are checked against the questions as they were first answered (the snapshot).
router.put("/bookings/:id/questionnaire", ...asClient, async (req, res) => {
  const b = await prisma.booking.findFirst({ where: { id: req.params.id, memberId: req.user.sub } });
  if (!b) return res.status(404).json({ error: "We could not find that appointment." });
  if (b.status === "COMPLETED") return res.status(409).json({ error: "This appointment is already complete, so the answers can no longer be changed." });
  if (!EDITABLE.includes(b.status)) return res.status(409).json({ error: "This appointment is no longer active, so the answers cannot be changed." });
  const row = await prisma.bookingQuestionnaire.findUnique({ where: { bookingId: b.id } });
  const form = row ? questionnaire.parseSnapshot(row) : await questionnaire.loadForm(b.treatmentId);
  if (!form || !form.questions.length) return res.status(400).json({ error: "This treatment has no questionnaire." });
  const checked = questionnaire.checkSubmission(form.questions, req.body);
  if (checked.error) return res.status(400).json({ error: checked.error, code: "QUESTIONNAIRE", problems: checked.problems });
  const now = new Date();
  try {
    if (row) {
      await prisma.bookingQuestionnaire.update({
        where: { bookingId: b.id },
        data: { answers: JSON.stringify(checked.clean), lastUpdatedAt: now, consentAt: now, consentText: questionnaire.CONSENT_TEXT },
      });
    } else {
      await questionnaire.createAnswers(prisma, b.id, form, checked.clean, now);
    }
  } catch (err) {
    console.error("[questionnaire] could not save:", describeError(err));
    return res.status(500).json({ error: "We could not save your answers. Please try again." });
  }
  res.json({ ok: true, status: "COMPLETED" });
});

// POST /api/account/bookings/:id/cancel-request — the client ASKS to cancel (payments on, appointment at least 48 hours away).
// Nothing is cancelled: the Super Admin is told and decides. Another client's booking is reported as not found.
router.post("/bookings/:id/cancel-request", ...asClient, async (req, res) => {
  const r = await cancellations.requestCancellation(req.user.sub, req.params.id);
  if (r.error) return res.status(r.error.status).json(r.error.body);
  res.status(201).json({ ok: true, refundUsd: r.refundUsd });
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
  const privilegesOf = (tier) => (tiers.find((t) => t.tier === tier) || {}).privileges || "";
  const plans = TIERS.map((tier) => ({
    tier,
    onSale: true,
    monthlyUsd: MONTHLY_USD[tier] ? Number(MONTHLY_USD[tier]) : null,
    privileges: privilegesOf(tier),
    prices: DURATIONS.map((months) => {
      const f = fees.find((x) => x.tier === tier && x.months === months);
      return { months, priceUsd: f ? money(f.priceUsd) : null };
    }),
  }));
  const sum = summarize(memberships);
  // A client still on a retired package gets it listed too, with no prices, so the page can
  // show what they were promised. It cannot be bought: there are no buttons without prices,
  // and createPurchase refuses a tier that is not on sale.
  if (isRetiredTier(sum.tier)) {
    plans.push({ tier: sum.tier, onSale: false, monthlyUsd: null, privileges: privilegesOf(sum.tier), prices: [] });
  }
  res.json({
    plans,
    membership: membershipView(sum),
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
    const until = new Date(r.activeUntil).toISOString().slice(0, 10);
    if (isRetiredTier(r.activeTier)) {
      const next = successorOf(r.activeTier);
      return res.status(409).json({
        error: `You are a ${r.activeTier} member until ${until}. That package is no longer sold, so your membership runs to the end of its term. You can choose one of our packages${next ? `, such as ${next},` : ""} once it ends.`,
      });
    }
    return res.status(409).json({ error: `You are a ${r.activeTier} member until ${until}. You can renew your current package now, or choose another one when it ends.` });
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
// browser here after approval. We capture, check the amount, record the payment and activate (all in
// completeMembershipPayment, which the PayPal webhook uses too, so repeating it is safe).
router.get("/membership/paypal/return", async (req, res) => {
  const ref = typeof req.query.token === "string" ? req.query.token : "";
  const out = ref ? await completeMembershipPayment(ref) : { state: "UNKNOWN" };
  res.redirect(`/account/membership.html?paid=${out.state === "ACTIVE" ? 1 : 0}`);
});

module.exports = router;
