const express = require("express");
const prisma = require("../lib/prisma");
const { requireAuth, requireRole } = require("../middleware/auth");
const { sendEmail } = require("../lib/email");
const { enquiryReplyEmail } = require("../lib/emailTemplates");
const { buildThreads } = require("../lib/enquiryThreads");

const router = express.Router();

const MAX_REPLY = 5000;

// POST /api/enquiries — public, from the Contact page form. No auth needed
// (same as booking requests) — anyone should be able to reach out.
// A message from an email address that has written before joins that person's thread (grouping is done when the
// page reads them, so nothing extra is stored here).
router.post("/", async (req, res) => {
  const { name, email, phone, message } = req.body;
  if (!name || !email || !message) {
    return res.status(400).json({ error: "Name, email, and a message are required" });
  }
  const enquiry = await prisma.enquiry.create({
    data: { name, email, phone, message },
  });
  res.status(201).json({ id: enquiry.id });
});

// GET /api/enquiries — Super Admin/Staff follow-up queue (flat list, newest first)
router.get("/", requireAuth, requireRole("SUPER_ADMIN", "STAFF"), async (req, res) => {
  const enquiries = await prisma.enquiry.findMany({ orderBy: { createdAt: "desc" } });
  res.json(enquiries);
});

// GET /api/enquiries/threads — the same enquiries grouped by sender email, with our replies in time order.
router.get("/threads", requireAuth, requireRole("SUPER_ADMIN", "STAFF"), async (req, res) => {
  const [enquiries, replies] = await Promise.all([
    prisma.enquiry.findMany({ orderBy: { createdAt: "asc" } }),
    prisma.enquiryReply.findMany({ orderBy: { createdAt: "asc" } }),
  ]);
  res.json({ canDiscard: req.user.role === "SUPER_ADMIN", threads: buildThreads(enquiries, replies) });
});

// What staff are told when the email did not go. A failed or skipped send is never hidden.
function emailOutcome(result) {
  if (result.status === "SENT") return { status: "SENT", message: "Your reply was saved and emailed." };
  if (result.status === "SKIPPED") {
    const why = {
      disabled: "Email is switched off on this server, so nothing was sent.",
      "not-configured": "Email is not set up on this server, so nothing was sent.",
      "no-recipient": "There is no email address on this enquiry.",
    }[result.reason] || "Nothing was sent.";
    return { status: "SKIPPED", message: "Your reply was saved but it was not emailed. " + why };
  }
  return { status: "FAILED", message: "Your reply was saved but the email could not be sent. " + String(result.error || "").slice(0, 300) };
}

// POST /api/enquiries/:id/reply { message } — Super Admin and Staff. Saves the reply, emails it to the address the
// enquirer gave, and tells the staff member how the email went. The enquiry becomes Responded only when the email was sent.
router.post("/:id/reply", requireAuth, requireRole("SUPER_ADMIN", "STAFF"), async (req, res) => {
  const text = typeof (req.body || {}).message === "string" ? req.body.message.trim() : "";
  if (!text) return res.status(400).json({ error: "Please write a reply before sending." });
  if (text.length > MAX_REPLY) return res.status(400).json({ error: `Please keep the reply under ${MAX_REPLY} characters.` });

  const enquiry = await prisma.enquiry.findUnique({ where: { id: req.params.id } });
  if (!enquiry) return res.status(404).json({ error: "We could not find that enquiry." });

  const admin = await prisma.adminUser.findUnique({ where: { id: req.user.sub }, select: { id: true, name: true } });
  const saved = await prisma.enquiryReply.create({
    data: {
      enquiryId: enquiry.id, body: text, sentById: admin ? admin.id : null,
      sentByName: (admin && admin.name ? admin.name : "Staff").slice(0, 120), emailStatus: "PENDING",
    },
  });

  const { subject, html } = enquiryReplyEmail({
    name: enquiry.name, replyText: text, originalMessage: enquiry.message, originalAt: enquiry.createdAt,
  });
  const result = await sendEmail({
    to: enquiry.email, toName: enquiry.name, subject, html, type: "ENQUIRY_REPLY", sentById: admin ? admin.id : null,
  });
  const outcome = emailOutcome(result);

  const reply = await prisma.enquiryReply.update({
    where: { id: saved.id },
    data: { emailStatus: outcome.status, emailError: outcome.status === "SENT" ? null : String(result.error || result.reason || "").slice(0, 1000) || null },
  });
  let enquiryStatus = enquiry.status;
  if (outcome.status === "SENT" && enquiry.status !== "RESPONDED") {
    await prisma.enquiry.update({ where: { id: enquiry.id }, data: { status: "RESPONDED" } });
    enquiryStatus = "RESPONDED";
  }
  res.status(201).json({
    reply: { id: reply.id, enquiryId: reply.enquiryId, at: new Date(reply.createdAt).toISOString(), text: reply.body, by: reply.sentByName, emailStatus: reply.emailStatus, emailError: reply.emailError || null },
    email: outcome, enquiryStatus,
  });
});

// PATCH /api/enquiries/:id/status — mark as responded
router.patch("/:id/status", requireAuth, requireRole("SUPER_ADMIN", "STAFF"), async (req, res) => {
  const { status } = req.body;
  if (!["NEW", "RESPONDED"].includes(status)) {
    return res.status(400).json({ error: "status must be NEW or RESPONDED" });
  }
  const enquiry = await prisma.enquiry.update({ where: { id: req.params.id }, data: { status } });
  res.json(enquiry);
});

// DELETE /api/enquiries/:id — Discard. Super Admin only; Staff get 403. Removes the enquiry and its replies.
router.delete("/:id", requireAuth, requireRole("SUPER_ADMIN"), async (req, res) => {
  const enquiry = await prisma.enquiry.findUnique({ where: { id: req.params.id }, select: { id: true } });
  if (!enquiry) return res.status(404).json({ error: "We could not find that enquiry." });
  await prisma.$transaction([
    prisma.enquiryReply.deleteMany({ where: { enquiryId: enquiry.id } }),
    prisma.enquiry.delete({ where: { id: enquiry.id } }),
  ]);
  res.json({ ok: true });
});

module.exports = router;
