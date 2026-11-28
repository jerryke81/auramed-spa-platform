// Inactive-client email campaign.
//   Admin (Super Admin only): the one campaign email, preview, test, the on/off switch, send now, reset history.
//   Public: the unsubscribe link in every campaign email (a page confirms, a POST does it; the POST also serves the
//   mail app's one-click "List-Unsubscribe" button). See src/lib/campaign.js for the rules.
const express = require("express");
const prisma = require("../lib/prisma");
const { requireAuth, requireRole } = require("../middleware/auth");
const { sendEmail } = require("../lib/email");
const campaign = require("../lib/campaign");

const router = express.Router();
const SUPER = [requireAuth, requireRole("SUPER_ADMIN")];

// ---------- admin ----------

// GET /api/campaign — the campaign, its switch, the audience size, today's count and the recent runs.
router.get("/", ...SUPER, async (req, res) => {
  res.json(await campaign.status());
});

// PUT /api/campaign { subject, body, signature, dailyLimit } — only the fields sent change.
router.put("/", ...SUPER, async (req, res) => {
  const r = campaign.parseContent(req.body, true);
  if (r.error) return res.status(400).json({ error: r.error });
  if (!Object.keys(r.data).length) return res.status(400).json({ error: "There was nothing to change." });
  await campaign.getConfig();
  await prisma.emailCampaign.update({ where: { id: "main" }, data: { ...r.data, updatedById: req.user.sub } });
  res.json(await campaign.status());
});

// PATCH /api/campaign/enabled { enabled } — the weekly automatic send. Starts OFF; it cannot be switched on without content.
router.patch("/enabled", ...SUPER, async (req, res) => {
  const on = !!(req.body && req.body.enabled === true);
  const cfg = await campaign.getConfig();
  if (on && (!cfg.subject || !cfg.body)) return res.status(400).json({ error: "Please write the subject and the email text before switching the weekly send on." });
  await prisma.emailCampaign.update({ where: { id: "main" }, data: { enabled: on, updatedById: req.user.sub } });
  res.json({ enabled: on });
});

// POST /api/campaign/preview { subject?, body?, signature? } — how it will look (unsaved edits are previewed too).
router.post("/preview", ...SUPER, async (req, res) => {
  const r = campaign.parseContent(req.body, true);
  if (r.error) return res.status(400).json({ error: r.error });
  const cfg = await campaign.getConfig();
  const mail = campaign.renderEmail(cfg, `${campaign.SITE()}/unsubscribe.html?t=preview`, r.data);
  res.json({ subject: mail.subject, html: mail.html });
});

// POST /api/campaign/test-send { subject?, body?, signature? } — a copy to the signed-in admin's own address.
router.post("/test-send", ...SUPER, async (req, res) => {
  const r = campaign.parseContent(req.body, true);
  if (r.error) return res.status(400).json({ error: r.error });
  const cfg = await campaign.getConfig();
  const data = { ...cfg, ...r.data };
  if (!data.subject || !data.body) return res.status(400).json({ error: "Please write the subject and the email text first." });
  const me = await prisma.adminUser.findUnique({ where: { id: req.user.sub } });
  if (!me || !me.email) return res.status(400).json({ error: "Your login has no email address to send the test to." });
  const mail = campaign.renderEmail(cfg, `${campaign.SITE()}/unsubscribe.html?t=preview`, r.data);
  const result = await sendEmail({ to: me.email, toName: me.name, subject: `Test: ${mail.subject}`, html: mail.html, type: "CAMPAIGN_TEST", sentById: me.id });
  if (result.status === "FAILED") return res.status(502).json({ error: "The test could not be sent. See the Email Log for details.", status: "FAILED" });
  res.json({ status: result.status, message: result.status === "SKIPPED" ? "Email is switched off, so nothing was sent." : "A test was sent to your address." });
});

// POST /api/campaign/send-now — sends to everyone who is due, up to today's limit, in the background.
router.post("/send-now", ...SUPER, async (req, res) => {
  const r = await campaign.sendNow();
  if (r.skipped) return res.status(409).json({ error: r.skipped });
  const s = await campaign.status();
  res.json({ started: true, audienceNow: s.audienceNow, remainingToday: s.remainingToday });
});

// POST /api/campaign/reset-history — everyone becomes eligible again, as if nobody had received it.
router.post("/reset-history", ...SUPER, async (req, res) => {
  await campaign.getConfig();
  await prisma.emailCampaign.update({ where: { id: "main" }, data: { historyResetAt: new Date(), updatedById: req.user.sub } });
  res.json({ audienceNow: (await campaign.status()).audienceNow });
});

// ---------- public: unsubscribe ----------

const found = (token) => (typeof token === "string" && /^[0-9a-f]{20,64}$/.test(token)
  ? prisma.member.findUnique({ where: { unsubscribeToken: token }, select: { id: true, emailUnsubscribedAt: true } })
  : null);

// GET /api/campaign/unsubscribe/:token — for the page: is the link good, and are they already unsubscribed?
router.get("/unsubscribe/:token", async (req, res) => {
  if (req.params.token === "preview") return res.json({ valid: true, preview: true });
  const m = await found(req.params.token);
  if (!m) return res.status(404).json({ error: "This unsubscribe link is not valid." });
  res.json({ valid: true, already: !!m.emailUnsubscribedAt });
});

// POST /api/campaign/unsubscribe/:token — does it. Safe to repeat. Nothing else about the account changes.
router.post("/unsubscribe/:token", async (req, res) => {
  if (req.params.token === "preview") return res.json({ ok: true, preview: true });
  const m = await found(req.params.token);
  if (!m) return res.status(404).json({ error: "This unsubscribe link is not valid." });
  if (!m.emailUnsubscribedAt) await prisma.member.update({ where: { id: m.id }, data: { emailUnsubscribedAt: new Date() } });
  res.json({ ok: true });
});

module.exports = router;
