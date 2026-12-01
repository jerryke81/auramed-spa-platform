// Membership rules in one place. Pure functions, no database, so they are
// easy to test. "Member" is never stored on a client: it is derived here from
// Membership rows and the clock, so it is correct even if no job ever runs.

// The packages on sale, cheapest first. The stored tier IS the name shown to clients, so
// every page that already printed `tier` keeps working without a lookup table.
const TIERS = ["BOTANICAL BALANCE", "GLOW RITUAL", "RADIANCE LUXURY"];

// The monthly charge for each package. The seeded MembershipFee rows are this times the
// number of months; after that the prices are whatever Super Admin has saved, so these
// values are the starting point and not the authority.
const MONTHLY_USD = {
  "BOTANICAL BALANCE": "59.00",
  "GLOW RITUAL": "159.00",
  "RADIANCE LUXURY": "259.00",
};

// Retired on 2026-12-01. Existing members keep theirs until it ends and nothing is rewritten,
// but these cannot be bought or renewed. RETIRED_SUCCESSOR is what we offer them next.
const RETIRED_TIERS = ["PREMIUM", "VIP"];
const RETIRED_SUCCESSOR = { PREMIUM: "BOTANICAL BALANCE", VIP: "GLOW RITUAL" };

const DURATIONS = [1, 3, 6, 12]; // months
const DAY_MS = 24 * 60 * 60 * 1000;
const EXPIRED_RECENTLY_DAYS = 30;

// Calendar-month arithmetic in UTC. Jan 31 + 1 month = Feb 28/29 (clamped),
// never "Mar 3".
function addMonths(date, months) {
  const d = new Date(date);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d;
}

function addDays(date, days) {
  return new Date(new Date(date).getTime() + days * DAY_MS);
}

// Whole days left, rounded up so "expires later today" shows 1, never 0 while active.
function daysLeft(expiresAt, now = new Date()) {
  const ms = new Date(expiresAt).getTime() - now.getTime();
  return ms <= 0 ? 0 : Math.ceil(ms / DAY_MS);
}

// One membership row's state at `now`: PENDING | CANCELLED | UPCOMING | ACTIVE | EXPIRED.
// (UPCOMING = paid renewal queued behind a membership that is still running.)
function stateOf(m, now = new Date()) {
  if (m.status === "PENDING") return "PENDING";
  if (m.status === "CANCELLED") return "CANCELLED";
  if (m.status !== "ACTIVE" || !m.startsAt || !m.expiresAt) return "PENDING";
  const t = now.getTime();
  if (new Date(m.startsAt).getTime() > t) return "UPCOMING";
  if (new Date(m.expiresAt).getTime() <= t) return "EXPIRED";
  return "ACTIVE";
}

// A client's membership picture at `now`, from ALL of their membership rows.
//   state: ACTIVE | PENDING | EXPIRED | NONE   (ACTIVE wins over PENDING)
//   tier / startsAt / expiresAt: of the running membership. expiresAt is the end
//   of the whole chain when renewals are queued, so "Member until" is honest.
function summarize(memberships, now = new Date()) {
  const rows = (memberships || []).map((m) => ({ m, s: stateOf(m, now) }));
  const running = rows.filter((r) => r.s === "ACTIVE").map((r) => r.m);
  const queued = rows.filter((r) => r.s === "UPCOMING").map((r) => r.m);
  const pending = rows.filter((r) => r.s === "PENDING").map((r) => r.m)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0] || null;

  if (running.length) {
    const current = running.sort((a, b) => new Date(b.expiresAt) - new Date(a.expiresAt))[0];
    const chain = [current, ...queued.filter((q) => q.tier === current.tier)];
    const end = chain.reduce((mx, c) => (new Date(c.expiresAt) > mx ? new Date(c.expiresAt) : mx), new Date(current.expiresAt));
    return {
      state: "ACTIVE", tier: current.tier, startsAt: current.startsAt, expiresAt: end,
      daysLeft: daysLeft(end, now), current, pending,
    };
  }
  if (pending) return { state: "PENDING", tier: pending.tier, startsAt: null, expiresAt: null, daysLeft: 0, current: null, pending };

  const expired = rows.filter((r) => r.s === "EXPIRED").map((r) => r.m)
    .sort((a, b) => new Date(b.expiresAt) - new Date(a.expiresAt))[0];
  if (expired) {
    return { state: "EXPIRED", tier: expired.tier, startsAt: expired.startsAt, expiresAt: expired.expiresAt, daysLeft: 0, current: null, pending: null };
  }
  return { state: "NONE", tier: null, startsAt: null, expiresAt: null, daysLeft: 0, current: null, pending: null };
}

// When does a newly paid membership start and end?
//   - Same tier still running: starts at the end of the running chain (extends from the current expiry).
//   - Nothing running (never had one, expired, or cancelled): starts now.
//   - A DIFFERENT tier still running: not allowed (error "TIER_CHANGE_WHILE_ACTIVE"); the old
//     one must expire or be cancelled first, so tiers never overlap.
function planActivation(pendingRow, existingMemberships, now = new Date()) {
  const others = (existingMemberships || []).filter((m) => m.id !== pendingRow.id);
  const sum = summarize(others, now);
  if (sum.state === "ACTIVE") {
    if (sum.tier !== pendingRow.tier) return { error: "TIER_CHANGE_WHILE_ACTIVE", activeTier: sum.tier, activeUntil: sum.expiresAt };
    const startsAt = new Date(sum.expiresAt);
    return { startsAt, expiresAt: addMonths(startsAt, pendingRow.months) };
  }
  return { startsAt: new Date(now), expiresAt: addMonths(now, pendingRow.months) };
}

function isValidPackage(tier, months) {
  return TIERS.includes(tier) && DURATIONS.includes(Number(months));
}

// A tier that is no longer on sale but may still be on a client's membership row.
function isRetiredTier(tier) {
  return RETIRED_TIERS.includes(tier);
}

// Every tier we recognise, on sale or not. Used for display, never to let a purchase through.
function isKnownTier(tier) {
  return TIERS.includes(tier) || isRetiredTier(tier);
}

// What a member on a retired package is offered when theirs ends.
function successorOf(tier) {
  return RETIRED_SUCCESSOR[tier] || null;
}

// The seeded price for a package: the monthly charge times the number of months.
// Returns null for a tier with no monthly charge, so the caller can skip it.
function seedPrice(tier, months) {
  const monthly = MONTHLY_USD[tier];
  if (!monthly || !DURATIONS.includes(Number(months))) return null;
  const cents = Math.round(Number(monthly) * 100) * Number(months);
  return (cents / 100).toFixed(2);
}

// Strict price check for the fees form: a positive number, at most 2 decimals,
// returned as a string like "25.00" (Prisma Decimal accepts strings). No float maths on money.
function parsePrice(value) {
  const s = String(value == null ? "" : value).trim();
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(s)) return null;
  const [whole, frac = ""] = s.split(".");
  const out = `${whole}.${frac.padEnd(2, "0")}`;
  return Number(out) > 0 ? out : null;
}

module.exports = {
  TIERS, DURATIONS, EXPIRED_RECENTLY_DAYS, MONTHLY_USD, RETIRED_TIERS, RETIRED_SUCCESSOR,
  addMonths, addDays, daysLeft, stateOf, summarize, planActivation, isValidPackage, parsePrice,
  isRetiredTier, isKnownTier, successorOf, seedPrice,
};
