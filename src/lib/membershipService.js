// Database operations for memberships. Every change writes a MembershipAudit row
// (who, when, old and new values) in the same transaction as the change.
const prisma = require("./prisma");
const { summarize, planActivation, addMonths, addDays, isValidPackage } = require("./membership");

function writeAudit(tx, m, before, after, a) {
  return tx.membershipAudit.create({
    data: {
      membershipId: m.id, memberId: m.memberId, action: a.action,
      actorType: a.actor.type, actorId: a.actor.id || null,
      oldStatus: before ? before.status : null, newStatus: after ? after.status : null,
      oldTier: before ? before.tier : null, newTier: after ? after.tier : null,
      oldExpiresAt: before ? before.expiresAt : null, newExpiresAt: after ? after.expiresAt : null,
      note: a.note || null,
    },
  });
}

// "Mark paid and activate" (staff) or online payment confirmed (SYSTEM).
// Same tier still running: starts at the current expiry. Otherwise starts now.
async function activate(membershipId, actor, opts = {}) {
  const now = opts.now || new Date();
  return prisma.$transaction(async (tx) => {
    const m = await tx.membership.findUnique({ where: { id: membershipId } });
    if (!m) return { error: "NOT_FOUND" };
    if (m.status !== "PENDING") return { error: "NOT_PENDING" };
    const all = await tx.membership.findMany({ where: { memberId: m.memberId } });
    const plan = planActivation(m, all, now);
    if (plan.error) return plan;
    const { count } = await tx.membership.updateMany({
      where: { id: m.id, status: "PENDING" },
      data: {
        status: "ACTIVE", startsAt: plan.startsAt, expiresAt: plan.expiresAt, activatedAt: now,
        activatedById: actor.type === "ADMIN" ? actor.id : null,
      },
    });
    if (!count) return { error: "NOT_PENDING" };
    const after = await tx.membership.findUnique({ where: { id: m.id } });
    await writeAudit(tx, m, m, after, { action: opts.action || "ACTIVATED", actor, note: opts.note });
    return { membership: after };
  });
}

// Correction: push the end date out by whole months or days (or pull it in with a negative number).
async function extend(membershipId, { months, days }, actor, note) {
  return prisma.$transaction(async (tx) => {
    const m = await tx.membership.findUnique({ where: { id: membershipId } });
    if (!m) return { error: "NOT_FOUND" };
    if (m.status !== "ACTIVE" || !m.expiresAt) return { error: "NOT_ACTIVE" };
    const now = new Date();
    // An already-expired row is restarted from now, a running one from its own end date.
    const wasExpired = new Date(m.expiresAt) <= now;
    const base = wasExpired ? now : new Date(m.expiresAt);
    const expiresAt = months ? addMonths(base, months) : addDays(base, days);
    const data = { expiresAt };
    if (wasExpired) data.startsAt = now;
    const after = await tx.membership.update({ where: { id: m.id }, data });
    await writeAudit(tx, m, m, after, { action: "EXTENDED", actor, note });
    return { membership: after };
  });
}

// Cancel a pending request, or end a paid membership now (and drop renewals queued behind it).
async function cancel(membershipId, actor, note) {
  return prisma.$transaction(async (tx) => {
    const m = await tx.membership.findUnique({ where: { id: membershipId } });
    if (!m) return { error: "NOT_FOUND" };
    if (m.status === "CANCELLED") return { error: "ALREADY_CANCELLED" };
    const now = new Date();
    const targets = [m];
    if (m.status === "ACTIVE") {
      const queued = await tx.membership.findMany({
        where: { memberId: m.memberId, status: "ACTIVE", id: { not: m.id }, startsAt: { gte: m.startsAt || now } },
      });
      targets.push(...queued);
    }
    let first = null;
    for (const t of targets) {
      const running = t.status === "ACTIVE" && t.expiresAt && new Date(t.expiresAt) > now && new Date(t.startsAt) <= now;
      const after = await tx.membership.update({
        where: { id: t.id }, data: { status: "CANCELLED", ...(running ? { expiresAt: now } : {}) },
      });
      await writeAudit(tx, t, t, after, { action: "CANCELLED", actor, note });
      if (!first) first = after;
    }
    return { membership: first };
  });
}

// A client asks to buy a package. Creates a PENDING row at today's price and
// supersedes any earlier request still waiting for payment.
async function createPurchase(memberId, tier, months) {
  if (!isValidPackage(tier, months)) return { error: "BAD_PACKAGE" };
  months = Number(months);
  return prisma.$transaction(async (tx) => {
    const fee = await tx.membershipFee.findUnique({ where: { tier_months: { tier, months } } });
    if (!fee) return { error: "NO_PRICE" };
    const all = await tx.membership.findMany({ where: { memberId } });
    const sum = summarize(all);
    if (sum.state === "ACTIVE" && sum.tier !== tier) {
      return { error: "TIER_CHANGE_WHILE_ACTIVE", activeTier: sum.tier, activeUntil: sum.expiresAt };
    }
    for (const p of all.filter((r) => r.status === "PENDING")) {
      const after = await tx.membership.update({ where: { id: p.id }, data: { status: "CANCELLED" } });
      await writeAudit(tx, p, p, after, { action: "SUPERSEDED", actor: { type: "CLIENT", id: memberId }, note: "Replaced by a newer request" });
    }
    const created = await tx.membership.create({
      data: { memberId, tier, months, priceUsd: fee.priceUsd, status: "PENDING", paymentMethod: "MANUAL" },
    });
    await writeAudit(tx, created, null, created, { action: "CREATED", actor: { type: "CLIENT", id: memberId } });
    return { membership: created };
  });
}

module.exports = { activate, extend, cancel, createPurchase };
