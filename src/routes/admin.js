const express = require("express");
const jwt = require("jsonwebtoken");
const prisma = require("../lib/prisma");
const { requireAuth, requireRole } = require("../middleware/auth");
const { sendEmail } = require("../lib/email");
const { passwordResetEmail } = require("../lib/emailTemplates");
const {
  RESET_TOKEN_TTL_MS, passwordProblem, hashPassword, checkPassword, newResetToken, hashToken,
} = require("../lib/passwords");

const router = express.Router();
const SITE = () => (process.env.ADMIN_SITE_URL || process.env.SITE_URL || "https://auramedspaandwellness.com").replace(/\/+$/, "");
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ANY_LOGIN = ["SUPER_ADMIN", "STAFF", "SPECIALIST"];

// POST /api/admin/login — Super Admin, Staff and Specialists all log in here; role comes back in the token
router.post("/login", async (req, res) => {
  const { email, password } = req.body || {};

  // Guard before the query: Prisma throws on an undefined `where` value, and an
  // async throw here is an unhandled rejection that takes the whole process
  // down — i.e. an unauthenticated POST with no body could kill the API.
  if (typeof email !== "string" || typeof password !== "string") {
    return res.status(400).json({ error: "email and password are required" });
  }

  const admin = await prisma.adminUser.findUnique({ where: { email } });
  if (!admin || !(await checkPassword(password, admin.passwordHash))) {
    return res.status(401).json({ error: "Invalid credentials" });
  }
  if (admin.isActive === false) {
    return res.status(403).json({ error: "This login has been disabled. Please contact the clinic." });
  }
  const token = jwt.sign(
    { sub: admin.id, role: admin.role },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN }
  );
  res.json({ token, role: admin.role, mustChangePassword: !!admin.mustChangePassword });
});

// POST /api/admin/forgot-password { email } — emails a single-use link that expires in an hour.
// The answer is identical whether or not the address belongs to a login.
router.post("/forgot-password", async (req, res) => {
  const email = req.body && typeof req.body.email === "string" ? req.body.email.trim() : "";
  res.json({ ok: true, message: "If that email belongs to a login, we have sent a link to reset the password. It works once and expires in 60 minutes." });
  // Respond first, work after, so response time never hints whether the address exists.
  try {
    if (!EMAIL_RE.test(email)) return;
    const user = await prisma.adminUser.findUnique({ where: { email } });
    if (!user || user.isActive === false) return;
    const recent = await prisma.passwordResetToken.findFirst({
      where: { adminUserId: user.id, createdAt: { gte: new Date(Date.now() - 60 * 1000) } },
    });
    if (recent) return; // at most one link a minute per login
    const { token, tokenHash } = newResetToken();
    await prisma.passwordResetToken.create({
      data: { adminUserId: user.id, tokenHash, expiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS) },
    });
    const mail = passwordResetEmail({
      name: user.name, minutes: RESET_TOKEN_TTL_MS / 60000,
      resetUrl: `${SITE()}/admin/reset-password.html?token=${token}`,
    });
    await sendEmail({ to: user.email, toName: user.name, subject: mail.subject, html: mail.html, type: "PASSWORD_RESET" });
  } catch (err) {
    console.error("[password reset] could not process a request:", err.message);
  }
});

// POST /api/admin/reset-password { token, password } — uses the emailed link, once.
router.post("/reset-password", async (req, res) => {
  const { token, password } = req.body || {};
  const bad = () => res.status(400).json({ error: "This reset link is not valid or has expired. Please ask for a new one." });
  if (typeof token !== "string" || !token) return bad();
  const problem = passwordProblem(password);
  if (problem) return res.status(400).json({ error: problem });

  const row = await prisma.passwordResetToken.findUnique({ where: { tokenHash: hashToken(token) } });
  const now = new Date();
  if (!row || row.usedAt || new Date(row.expiresAt) <= now) return bad();
  const user = await prisma.adminUser.findUnique({ where: { id: row.adminUserId } });
  if (!user || user.isActive === false) return bad();

  // Claim the token first: only one request can win, so a link works exactly once.
  const { count } = await prisma.passwordResetToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: now } });
  if (!count) return bad();
  await prisma.adminUser.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(password), mustChangePassword: false } });
  await prisma.passwordResetToken.updateMany({ where: { adminUserId: user.id, usedAt: null }, data: { usedAt: now } });
  res.json({ ok: true });
});

// POST /api/admin/change-password { currentPassword, newPassword } — any logged-in admin, staff or specialist.
router.post("/change-password", requireAuth, requireRole(...ANY_LOGIN), async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  const user = await prisma.adminUser.findUnique({ where: { id: req.user.sub } });
  if (!user || user.isActive === false) return res.status(403).json({ error: "This login is not active." });
  if (typeof currentPassword !== "string" || !(await checkPassword(currentPassword, user.passwordHash))) {
    return res.status(400).json({ error: "Your current password is not correct." });
  }
  const problem = passwordProblem(newPassword);
  if (problem) return res.status(400).json({ error: problem });
  if (newPassword === currentPassword) return res.status(400).json({ error: "Please choose a password different from your current one." });
  await prisma.adminUser.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(newPassword), mustChangePassword: false } });
  res.json({ ok: true });
});

// GET /api/admin/staff-accounts — Super Admin only, lists AdminUser rows
// with role STAFF, joined with their Staff profile if linked.
router.get("/staff-accounts", requireAuth, requireRole("SUPER_ADMIN"), async (req, res) => {
  const accounts = await prisma.adminUser.findMany({
    where: { role: "STAFF" },
    select: { id: true, name: true, email: true, staffId: true, createdAt: true },
    orderBy: { createdAt: "desc" },
  });
  res.json(accounts);
});

// POST /api/admin/staff-accounts — Super Admin only. Creates login
// credentials (role STAFF) for someone already in the Staff table.
router.post("/staff-accounts", requireAuth, requireRole("SUPER_ADMIN"), async (req, res) => {
  const { staffId, email, password } = req.body;

  if (!email || !password || password.length < 8) {
    return res.status(400).json({ error: "Email and an 8+ character password are required" });
  }

  const existing = await prisma.adminUser.findUnique({ where: { email } });
  if (existing) return res.status(400).json({ error: "An account with this email already exists" });

  let staffName = "Staff";
  if (staffId) {
    const staff = await prisma.staff.findUnique({ where: { id: staffId } });
    if (!staff) return res.status(404).json({ error: "Staff record not found" });
    staffName = staff.name;
  }

  const account = await prisma.adminUser.create({
    data: { name: staffName, email, passwordHash: await hashPassword(password), role: "STAFF", staffId: staffId || null },
  });
  res.status(201).json({ id: account.id, email: account.email });
});

// PATCH /api/admin/staff-accounts/:id/reset-password — Super Admin only
router.patch("/staff-accounts/:id/reset-password", requireAuth, requireRole("SUPER_ADMIN"), async (req, res) => {
  const { password } = req.body;
  if (!password || password.length < 8) {
    return res.status(400).json({ error: "Password must be at least 8 characters" });
  }
  await prisma.adminUser.update({ where: { id: req.params.id }, data: { passwordHash: await hashPassword(password) } });
  res.json({ ok: true });
});

// ---- Specialist logins (Super Admin only) ----
// A specialist's login email is their Specialist.email. Passwords are chosen here,
// hashed, never returned or logged; the specialist must change it at first login.

async function loginFor(specialistId) {
  return prisma.adminUser.findFirst({ where: { specialistId, role: "SPECIALIST" } });
}

// POST /api/admin/specialist-logins { specialistId, password }
router.post("/specialist-logins", requireAuth, requireRole("SUPER_ADMIN"), async (req, res) => {
  const { specialistId, password } = req.body || {};
  const specialist = typeof specialistId === "string" ? await prisma.specialist.findUnique({ where: { id: specialistId } }) : null;
  if (!specialist) return res.status(404).json({ error: "We could not find that specialist." });
  const email = String(specialist.email || "").trim();
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: "Please add an email address to this specialist first. It becomes their login." });
  const problem = passwordProblem(password);
  if (problem) return res.status(400).json({ error: problem });
  if (await loginFor(specialist.id)) return res.status(409).json({ error: "This specialist already has a login." });
  if (await prisma.adminUser.findUnique({ where: { email } })) {
    return res.status(409).json({ error: "Another login already uses this email address." });
  }
  const account = await prisma.adminUser.create({
    data: {
      name: specialist.name, email, passwordHash: await hashPassword(password),
      role: "SPECIALIST", specialistId: specialist.id, isActive: true, mustChangePassword: true,
    },
  });
  res.status(201).json({ id: account.id, email: account.email, mustChangePassword: true });
});

// PATCH /api/admin/specialist-logins/:specialistId/reset-password { password }
router.patch("/specialist-logins/:specialistId/reset-password", requireAuth, requireRole("SUPER_ADMIN"), async (req, res) => {
  const login = await loginFor(req.params.specialistId);
  if (!login) return res.status(404).json({ error: "This specialist has no login yet." });
  const problem = passwordProblem(req.body && req.body.password);
  if (problem) return res.status(400).json({ error: problem });
  await prisma.adminUser.update({
    where: { id: login.id }, data: { passwordHash: await hashPassword(req.body.password), mustChangePassword: true },
  });
  res.json({ ok: true });
});

// PATCH /api/admin/specialist-logins/:specialistId/disable and /enable
for (const [action, active] of [["disable", false], ["enable", true]]) {
  router.patch(`/specialist-logins/:specialistId/${action}`, requireAuth, requireRole("SUPER_ADMIN"), async (req, res) => {
    const login = await loginFor(req.params.specialistId);
    if (!login) return res.status(404).json({ error: "This specialist has no login yet." });
    await prisma.adminUser.update({ where: { id: login.id }, data: { isActive: active } });
    res.json({ ok: true, isActive: active });
  });
}

module.exports = router;
