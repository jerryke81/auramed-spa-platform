// The inactive-client email campaign.
//
//  Audience: registered clients who have NOT booked in 90 days or more, using their latest booking (an appointment
//  date; declined and cancelled requests do not count). A client with an upcoming booking is left out. A client
//  with no booking counts from the day they registered. Clients who unsubscribed are left out.
//
//  Once per 90 days: a client who was SENT the campaign in the last 90 days is left out, unless the admin pressed
//  "Reset sent history" (CampaignSend rows are never deleted, EmailCampaign.historyResetAt just starts a new period).
//
//  Daily limit: at most EmailCampaign.dailyLimit campaign emails a (Central) day. A run that hits it stays RUNNING
//  and carries on the next day. One client's failure never stops the others; a few failures in a row (Brevo down or
//  over its own limit) end that day's pass, and it is retried later.
//
//  Never twice: the weekly run is a CampaignRun with a unique weekKey (the Monday, Central Time), and a lock on the
//  campaign row (EmailCampaign.lockedUntil) stops two passes overlapping, so even two app instances cannot double send.
//
//  EMAIL_ENABLED is respected: when it is not "true" nothing is sent and nothing is recorded as sent.
const crypto = require("crypto");
const prisma = require("./prisma");
const { sendEmail } = require("./email");
const { campaignEmail } = require("./emailTemplates");
const { toEmailHtml } = require("./campaignFormat");
const { ranges, dayBounds } = require("./clinicTime");
const { describeError } = require("./safeLog");

const ID = "main";
const PERIOD_DAYS = 90;
const DEFAULT_DAILY_LIMIT = 250;
const MAX_DAILY_LIMIT = 1000;
const LOCK_MS = 20 * 60 * 1000;
const MAX_CONSECUTIVE_FAILURES = 5;
const WEEK_START_HOUR = 10; // Monday, 10:00 Central
const DAY = 86400e3;
const COUNTS_AS_BOOKED = ["PENDING", "CONFIRMED", "COMPLETED"];
const dateFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" });

const SITE = () => (process.env.SITE_URL || process.env.CLIENT_ORIGIN || "https://auramedspaandwellness.com").replace(/\/+$/, "");
const emailOn = () => String(process.env.EMAIL_ENABLED || "").toLowerCase() === "true";
const LIMITS = { subject: 200, body: 50000, signature: 2000 };

// ---------- the one campaign row ----------

async function getConfig() {
  let row = await prisma.emailCampaign.findUnique({ where: { id: ID } });
  if (!row) row = await prisma.emailCampaign.create({ data: { id: ID, subject: "", body: "", signature: "", enabled: false, dailyLimit: DEFAULT_DAILY_LIMIT } });
  return row;
}

// What the admin may save. Returns { data } or { error }. Messages never echo the input.
function parseContent(b, partial) {
  b = b || {};
  const data = {};
  for (const [key, max] of [["subject", LIMITS.subject], ["body", LIMITS.body], ["signature", LIMITS.signature]]) {
    if (b[key] === undefined && partial) continue;
    const v = typeof b[key] === "string" ? b[key].trim() : "";
    if (v.length > max) return { error: `The ${key} can be up to ${max.toLocaleString("en-US")} characters.` };
    data[key] = v;
  }
  if (b.dailyLimit !== undefined) {
    const n = typeof b.dailyLimit === "number" ? b.dailyLimit : Number(b.dailyLimit);
    if (!Number.isInteger(n) || n < 1 || n > MAX_DAILY_LIMIT) return { error: `The daily limit must be a whole number from 1 to ${MAX_DAILY_LIMIT}.` };
    data.dailyLimit = n;
  }
  return { data };
}

// ---------- building one email ----------

function renderEmail(cfg, unsubscribeUrl, override) {
  const c = { ...cfg, ...(override || {}) };
  const site = SITE();
  return campaignEmail({
    subject: c.subject, bodyHtml: toEmailHtml(c.body, site), signatureHtml: toEmailHtml(c.signature, site), unsubscribeUrl,
  });
}

// ---------- who gets it ----------

// Pure rule: has this person gone 90 days or more without a booking, and do they have nothing coming up?
function isInactive(bookingTimes, registeredAt, now) {
  const times = bookingTimes.map((t) => new Date(t).getTime());
  if (times.some((t) => t > now.getTime())) return false; // an upcoming booking
  const last = times.length ? Math.max(...times) : new Date(registeredAt).getTime();
  return last <= now.getTime() - PERIOD_DAYS * DAY;
}

async function eligibleClients(now, cfg) {
  const periodStart = new Date(now.getTime() - PERIOD_DAYS * DAY);
  const since = cfg.historyResetAt && new Date(cfg.historyResetAt) > periodStart ? new Date(cfg.historyResetAt) : periodStart;
  const [members, bookings, recent] = await Promise.all([
    prisma.member.findMany({
      where: { emailUnsubscribedAt: null },
      select: { id: true, firstName: true, lastName: true, email: true, createdAt: true, unsubscribeToken: true },
      orderBy: { createdAt: "asc" },
    }),
    prisma.booking.findMany({ where: { status: { in: COUNTS_AS_BOOKED } }, select: { memberId: true, requestedDatetime: true } }),
    prisma.campaignSend.findMany({ where: { sentAt: { gt: since } }, select: { memberId: true } }),
  ]);
  const byClient = new Map();
  for (const b of bookings) { if (!byClient.has(b.memberId)) byClient.set(b.memberId, []); byClient.get(b.memberId).push(b.requestedDatetime); }
  const alreadySent = new Set(recent.map((r) => r.memberId));
  return members.filter((m) => !alreadySent.has(m.id) && m.email && isInactive(byClient.get(m.id) || [], m.createdAt, now));
}

// ---------- sending ----------

async function ensureToken(member) {
  if (member.unsubscribeToken) return member.unsubscribeToken;
  await prisma.member.updateMany({ where: { id: member.id, unsubscribeToken: null }, data: { unsubscribeToken: crypto.randomBytes(24).toString("hex") } });
  const fresh = await prisma.member.findUnique({ where: { id: member.id }, select: { unsubscribeToken: true } });
  return fresh.unsubscribeToken;
}

// Sends the campaign to one client. Never throws. -> { status: "SENT" | "FAILED" | "SKIPPED" }
async function sendOne(member, cfg, runId, now = new Date()) {
  try {
    const token = await ensureToken(member);
    const mail = renderEmail(cfg, `${SITE()}/unsubscribe.html?t=${token}`);
    const res = await sendEmail({
      to: member.email, toName: `${member.firstName} ${member.lastName}`.trim(), subject: mail.subject, html: mail.html, type: "CAMPAIGN",
      headers: { "List-Unsubscribe": `<${SITE()}/api/campaign/unsubscribe/${token}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
    });
    if (res.status === "SENT") await prisma.campaignSend.create({ data: { memberId: member.id, runId: runId || null, sentAt: now } });
    return { status: res.status };
  } catch (err) {
    console.error("[campaign] could not send to one client:", describeError(err));
    return { status: "FAILED" };
  }
}

async function sentToday(now) {
  const { start } = dayBounds(dateFmt.format(now));
  return prisma.campaignSend.count({ where: { sentAt: { gte: start } } });
}

// One batch: up to the daily limit, in order. done = every eligible client was attempted.
async function sendBatch(run, cfg, now) {
  const remaining = Math.max(0, cfg.dailyLimit - (await sentToday(now)));
  const audience = await eligibleClients(now, cfg);
  if (!audience.length) return { done: true, sent: 0, failed: 0, left: 0, remaining, note: null };
  let sent = 0, failed = 0, consecutive = 0, attempted = 0, note = null, stopped = false;
  for (const m of audience.slice(0, remaining)) {
    const r = await sendOne(m, cfg, run.id, now);
    attempted++;
    if (r.status === "SENT") { sent++; consecutive = 0; continue; }
    if (r.status === "SKIPPED") { stopped = true; note = "Email is switched off."; break; }
    failed++; consecutive++;
    if (consecutive >= MAX_CONSECUTIVE_FAILURES) { stopped = true; note = "Stopped after several failures in a row. It will try again."; break; }
  }
  const left = audience.length - attempted;
  if (!note && left > 0) note = `Daily limit reached. ${left} still to send, they go out tomorrow.`;
  return { done: !stopped && left === 0, sent, failed, left, remaining, note };
}

// ---------- locking and runs ----------

async function acquireLock(now) {
  const { count } = await prisma.emailCampaign.updateMany({
    where: { id: ID, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
    data: { lockedUntil: new Date(now.getTime() + LOCK_MS) },
  });
  return count === 1;
}
const releaseLock = () => prisma.emailCampaign.updateMany({ where: { id: ID }, data: { lockedUntil: null } });

// The Monday (Central Time, as YYYY-MM-DD) of the week `now` is in, and whether the weekly send is due yet.
function weekOf(now) {
  const r = ranges(now);
  return { weekKey: dateFmt.format(r.weekStart), due: now.getTime() >= r.weekStart.getTime() + WEEK_START_HOUR * 3600e3 };
}

// Gets a run ready (and takes the lock). Returns { skip } or { run, cfg }.
async function begin({ manual }, now = new Date()) {
  const cfg = await getConfig();
  if (!manual && !cfg.enabled) return { skip: "The weekly send is switched off." };
  if (!emailOn()) return { skip: "Email is switched off (EMAIL_ENABLED), so nothing was sent." };
  if (!cfg.subject || !cfg.body) return { skip: "The campaign has no subject or text yet." };
  if (!(await acquireLock(now))) return { skip: "A send is already in progress." };
  try {
    let run = (await prisma.campaignRun.findMany({ where: { status: "RUNNING" }, orderBy: { startedAt: "desc" } }))[0];
    if (!run) {
      if (manual) {
        run = await prisma.campaignRun.create({ data: { trigger: "MANUAL", status: "RUNNING", startedAt: now } });
      } else {
        const { weekKey, due } = weekOf(now);
        if (!due) { await releaseLock(); return { skip: "Not time for this week's send yet." }; }
        if (await prisma.campaignRun.findUnique({ where: { weekKey } })) { await releaseLock(); return { skip: "This week's send has already run." }; }
        try {
          run = await prisma.campaignRun.create({ data: { weekKey, trigger: "WEEKLY", status: "RUNNING", startedAt: now } });
        } catch (err) {
          await releaseLock();
          if (err && err.code === "P2002") return { skip: "This week's send has already run." }; // someone else just started it
          throw err;
        }
      }
    }
    return { run, cfg };
  } catch (err) { await releaseLock(); throw err; }
}

// Does the batch for a prepared run, records the result, and always lets go of the lock.
async function work({ run, cfg }, now = new Date()) {
  try {
    const r = await sendBatch(run, cfg, now);
    await prisma.campaignRun.update({
      where: { id: run.id },
      data: {
        sentCount: { increment: r.sent }, failedCount: { increment: r.failed }, lastPassAt: now, note: r.note,
        ...(r.done ? { status: "DONE", finishedAt: now } : {}),
      },
    });
    return { sent: r.sent, failed: r.failed, left: r.left, done: r.done, note: r.note, runId: run.id };
  } finally {
    await releaseLock();
  }
}

// The weekly job calls this every half hour. It only does something when the switch is on and a run is due or unfinished.
async function tick(now = new Date()) {
  const ctx = await begin({ manual: false }, now);
  if (ctx.skip) return { skipped: ctx.skip };
  return work(ctx, now);
}

// "Send now": starts a pass (continuing an unfinished run) and returns at once; the work carries on in the background.
async function sendNow(now = new Date(), { wait = false } = {}) {
  const ctx = await begin({ manual: true }, now);
  if (ctx.skip) return { skipped: ctx.skip };
  const job = work(ctx, now);
  if (wait) return { started: true, ...(await job) };
  job.catch((err) => console.error("[campaign] send now failed:", describeError(err)));
  return { started: true };
}

// ---------- for the admin page ----------

async function status(now = new Date()) {
  const cfg = await getConfig();
  const [audience, today, runs, unsubscribed] = await Promise.all([
    eligibleClients(now, cfg), sentToday(now),
    prisma.campaignRun.findMany({ orderBy: { startedAt: "desc" }, take: 12 }),
    prisma.member.count({ where: { emailUnsubscribedAt: { not: null } } }),
  ]);
  const { weekKey, due } = weekOf(now);
  return {
    enabled: !!cfg.enabled, dailyLimit: cfg.dailyLimit, subject: cfg.subject, body: cfg.body, signature: cfg.signature,
    historyResetAt: cfg.historyResetAt || null, running: !!(cfg.lockedUntil && new Date(cfg.lockedUntil) > now),
    emailEnabled: emailOn(), audienceNow: audience.length, sentToday: today, remainingToday: Math.max(0, cfg.dailyLimit - today),
    unsubscribedCount: unsubscribed, thisWeek: { weekStart: weekKey, due },
    runs: runs.map((r) => ({ id: r.id, trigger: r.trigger, status: r.status, startedAt: r.startedAt, finishedAt: r.finishedAt || null, sentCount: r.sentCount, failedCount: r.failedCount, note: r.note || null })),
  };
}

module.exports = {
  PERIOD_DAYS, DEFAULT_DAILY_LIMIT, MAX_DAILY_LIMIT, LIMITS, getConfig, parseContent, renderEmail, isInactive, eligibleClients,
  sendOne, sendBatch, begin, work, tick, sendNow, status, weekOf, sentToday, SITE, emailOn,
};
