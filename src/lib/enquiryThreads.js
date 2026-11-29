// Groups website enquiries into threads by the sender's email address (case-insensitive, spaces ignored) and
// merges each person's messages and our replies in time order. Pure: no database, no clock.
// Every field is whitelisted here; the page never receives a raw row.

const threadKey = (email) => String(email || "").trim().toLowerCase();

const iso = (d) => new Date(d).toISOString();

function buildThreads(enquiries, replies) {
  const byKey = new Map();
  for (const e of enquiries) {
    const key = threadKey(e.email);
    if (!byKey.has(key)) byKey.set(key, { key, enquiries: [], replies: [] });
    byKey.get(key).enquiries.push(e);
  }
  const keyOfEnquiry = new Map(enquiries.map((e) => [e.id, threadKey(e.email)]));
  for (const r of replies) {
    const t = byKey.get(keyOfEnquiry.get(r.enquiryId));
    if (t) t.replies.push(r); // a reply whose enquiry is gone has nowhere to show
  }

  const threads = [];
  for (const t of byKey.values()) {
    const messages = [
      ...t.enquiries.map((e) => ({
        kind: "enquiry", id: e.id, at: iso(e.createdAt), name: e.name, phone: e.phone || null, text: e.message, status: e.status,
      })),
      ...t.replies.map((r) => ({
        kind: "reply", id: r.id, enquiryId: r.enquiryId, at: iso(r.createdAt), text: r.body, by: r.sentByName,
        emailStatus: r.emailStatus, emailError: r.emailError || null,
      })),
    ].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.kind === b.kind ? 0 : a.kind === "enquiry" ? -1 : 1));

    const newest = [...t.enquiries].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0]; // latest details win
    threads.push({
      key: t.key,
      email: String(newest.email).trim(),
      name: newest.name,
      phone: newest.phone || null,
      needsReply: t.enquiries.some((e) => e.status === "NEW"),
      messageCount: t.enquiries.length,
      lastActivityAt: messages[messages.length - 1].at,
      messages,
    });
  }
  // Threads waiting for an answer first, then the most recently active.
  return threads.sort((a, b) => (a.needsReply === b.needsReply ? (a.lastActivityAt < b.lastActivityAt ? 1 : -1) : a.needsReply ? -1 : 1));
}

module.exports = { buildThreads, threadKey };
