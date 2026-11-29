// In-app notices for the admin dashboard, and the matching emails to admins.
// Nothing here throws: a notice or an email problem must never undo a payment or a booking.
// A notice never carries money amounts, because Staff can read the same list as the Super Admin.
const prisma = require("./prisma");
const { sendEmail } = require("./email");
const { dedupeRecipients } = require("./staffNotify");
const { describeError } = require("./safeLog");

const SITE = () => (process.env.ADMIN_SITE_URL || "https://auramedspaandwellness.com").replace(/\/+$/, "");

// audience: "ADMINS" (Super Admin and Staff) or "SUPER_ADMIN".
async function createNotice({ kind, title, body, link, audience = "ADMINS" }) {
  try {
    return await prisma.notice.create({ data: { kind, title: String(title).slice(0, 160), body: String(body), link: link || null, audience } });
  } catch (err) {
    console.error("[notice] could not save:", describeError(err));
    return null;
  }
}

// Newest first, with whether this admin has read each one. Staff never see SUPER_ADMIN notices.
async function listNotices(admin, limit = 50) {
  const where = admin.role === "SUPER_ADMIN" ? {} : { audience: "ADMINS" };
  const rows = await prisma.notice.findMany({ where, orderBy: { createdAt: "desc" }, take: limit });
  const reads = await prisma.noticeRead.findMany({ where: { adminId: admin.id } });
  const readIds = new Set(reads.map((r) => r.noticeId));
  const items = rows.map((n) => ({
    id: n.id, kind: n.kind, title: n.title, body: n.body, link: n.link || null,
    createdAt: new Date(n.createdAt).toISOString(), read: readIds.has(n.id),
  }));
  return { items, unread: items.filter((i) => !i.read).length };
}

// Marks one notice read for this admin. Returns false when the notice does not exist or is not theirs to see.
async function markRead(id, admin) {
  const n = await prisma.notice.findUnique({ where: { id } });
  if (!n || (n.audience === "SUPER_ADMIN" && admin.role !== "SUPER_ADMIN")) return false;
  const already = await prisma.noticeRead.findFirst({ where: { noticeId: id, adminId: admin.id } });
  if (!already) await prisma.noticeRead.create({ data: { noticeId: id, adminId: admin.id } });
  return true;
}

// One email to each admin login with these roles (deduplicated by address), never CC or BCC.
async function emailAdmins({ roles, type, subject, html, bookingId }) {
  try {
    const admins = await prisma.adminUser.findMany({ where: { role: { in: roles } }, select: { id: true, name: true, email: true } });
    for (const r of dedupeRecipients(admins)) {
      await sendEmail({ to: r.email, toName: r.name, subject, html, type, bookingId, skipReason: `${r.name || "An admin login"} has no email address on their login.` });
    }
  } catch (err) {
    console.error(`[email] ${type}:`, describeError(err));
  }
}

module.exports = { SITE, createNotice, listNotices, markRead, emailAdmins };
