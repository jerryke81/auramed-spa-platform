// Pure membership rules: no database, no clock beyond the `now` we pass in.
const test = require("node:test");
const assert = require("node:assert/strict");
const m = require("../src/lib/membership");

const D = (s) => new Date(s);
const row = (o) => ({ id: "m" + Math.random(), tier: "BOTANICAL BALANCE", months: 1, status: "ACTIVE", createdAt: D("2026-01-01"), ...o });

test("addMonths clamps to the end of a shorter month", () => {
  assert.equal(m.addMonths(D("2026-01-31T12:00:00Z"), 1).toISOString(), "2026-02-28T12:00:00.000Z");
  assert.equal(m.addMonths(D("2028-01-31T12:00:00Z"), 1).toISOString(), "2028-02-29T12:00:00.000Z");
  assert.equal(m.addMonths(D("2026-11-28T00:00:00Z"), 3).toISOString(), "2027-02-28T00:00:00.000Z");
  assert.equal(m.addMonths(D("2026-11-28T00:00:00Z"), 12).toISOString(), "2027-11-28T00:00:00.000Z");
});

test("status is derived from dates at read time: active, then expired with no job", () => {
  const mem = row({ startsAt: D("2026-11-01"), expiresAt: D("2026-12-01") });
  assert.equal(m.summarize([mem], D("2026-11-15")).state, "ACTIVE");
  assert.equal(m.summarize([mem], D("2026-11-15")).daysLeft, 16);
  const after = m.summarize([mem], D("2026-12-01T00:00:01Z"));
  assert.equal(after.state, "EXPIRED"); // the row still says status ACTIVE
  assert.equal(after.daysLeft, 0);
  assert.equal(m.summarize([], D("2026-11-15")).state, "NONE");
});

test("pending and cancelled never make a member", () => {
  const pending = row({ status: "PENDING", startsAt: null, expiresAt: null });
  const cancelled = row({ status: "CANCELLED", startsAt: D("2026-11-01"), expiresAt: D("2026-12-01") });
  assert.equal(m.summarize([pending], D("2026-11-15")).state, "PENDING");
  assert.equal(m.summarize([cancelled], D("2026-11-15")).state, "NONE");
});

test("activation starts now when nothing is running (new, expired, or cancelled)", () => {
  const now = D("2026-11-28T10:00:00Z");
  const p = row({ id: "p", status: "PENDING", months: 3, startsAt: null, expiresAt: null });
  const expired = row({ id: "e", startsAt: D("2026-01-01"), expiresAt: D("2026-02-01") });
  for (const others of [[], [expired]]) {
    const plan = m.planActivation(p, [...others, p], now);
    assert.equal(plan.startsAt.toISOString(), now.toISOString());
    assert.equal(plan.expiresAt.toISOString(), "2027-02-28T10:00:00.000Z");
  }
});

test("renewal while active extends from the current expiry", () => {
  const now = D("2026-11-28T10:00:00Z");
  const running = row({ id: "r", startsAt: D("2026-11-01T00:00:00Z"), expiresAt: D("2026-12-10T00:00:00Z") });
  const p = row({ id: "p", status: "PENDING", months: 1, startsAt: null, expiresAt: null });
  const plan = m.planActivation(p, [running, p], now);
  assert.equal(plan.startsAt.toISOString(), "2026-12-10T00:00:00.000Z");
  assert.equal(plan.expiresAt.toISOString(), "2027-01-10T00:00:00.000Z");
});

test("a queued renewal shows the end of the chain as 'member until'", () => {
  const now = D("2026-11-28T10:00:00Z");
  const running = row({ startsAt: D("2026-11-01"), expiresAt: D("2026-12-10") });
  const queued = row({ startsAt: D("2026-12-10"), expiresAt: D("2027-01-10") });
  const s = m.summarize([running, queued], now);
  assert.equal(s.state, "ACTIVE");
  assert.equal(s.expiresAt.toISOString(), new Date("2027-01-10").toISOString());
});

test("changing tier while active is refused; allowed after expiry", () => {
  const now = D("2026-11-28T10:00:00Z");
  const running = row({ tier: "BOTANICAL BALANCE", startsAt: D("2026-11-01"), expiresAt: D("2026-12-10") });
  const vip = row({ id: "v", tier: "GLOW RITUAL", status: "PENDING", startsAt: null, expiresAt: null });
  assert.equal(m.planActivation(vip, [running, vip], now).error, "TIER_CHANGE_WHILE_ACTIVE");
  const ended = row({ tier: "BOTANICAL BALANCE", startsAt: D("2026-01-01"), expiresAt: D("2026-02-01") });
  assert.ok(m.planActivation(vip, [ended, vip], now).startsAt);
});

test("package and price validation", () => {
  assert.ok(m.isValidPackage("GLOW RITUAL", 12));
  assert.ok(!m.isValidPackage("GOLD", 1));
  assert.ok(!m.isValidPackage("GLOW RITUAL", 2));
  assert.equal(m.parsePrice("25"), "25.00");
  assert.equal(m.parsePrice("105.5"), "105.50");
  assert.equal(m.parsePrice("0"), null);
  assert.equal(m.parsePrice("-5"), null);
  assert.equal(m.parsePrice("12.345"), null);
  assert.equal(m.parsePrice("abc"), null);
});

// ---------- the renamed and repriced packages (2026-12-01) ----------

test("the three packages on sale, their monthly charges, and the seeded price for each length", () => {
  assert.deepEqual(m.TIERS, ["BOTANICAL BALANCE", "GLOW RITUAL", "RADIANCE LUXURY"]);
  assert.deepEqual(m.MONTHLY_USD, { "BOTANICAL BALANCE": "59.00", "GLOW RITUAL": "159.00", "RADIANCE LUXURY": "259.00" });
  // A seeded price is the monthly charge times the number of months, worked out in whole cents.
  assert.equal(m.seedPrice("BOTANICAL BALANCE", 1), "59.00");
  assert.equal(m.seedPrice("BOTANICAL BALANCE", 3), "177.00");
  assert.equal(m.seedPrice("BOTANICAL BALANCE", 12), "708.00");
  assert.equal(m.seedPrice("GLOW RITUAL", 6), "954.00");
  assert.equal(m.seedPrice("RADIANCE LUXURY", 12), "3108.00");
  // Not a package we sell, or not a length we sell.
  assert.equal(m.seedPrice("PREMIUM", 1), null);
  assert.equal(m.seedPrice("BOTANICAL BALANCE", 2), null);
});

test("retired packages are recognised but never sold, and each has a successor to offer", () => {
  for (const old of ["PREMIUM", "VIP"]) {
    assert.ok(m.isRetiredTier(old), old);
    assert.ok(m.isKnownTier(old), old);
    assert.ok(!m.isValidPackage(old, 1), `${old} cannot be bought`);
    assert.ok(!m.isValidPackage(old, 12), `${old} cannot be bought`);
    assert.ok(m.TIERS.includes(m.successorOf(old)), `${old} has a successor on sale`);
  }
  assert.equal(m.successorOf("PREMIUM"), "BOTANICAL BALANCE");
  assert.equal(m.successorOf("GLOW RITUAL"), null); // on sale, so nothing to succeed it
  for (const t of m.TIERS) {
    assert.ok(!m.isRetiredTier(t), t);
    assert.ok(m.isKnownTier(t), t);
  }
});

test("a membership on a retired package keeps running: it stays ACTIVE and expires on its own date", () => {
  const now = D("2026-12-01T10:00:00Z");
  const old = row({ id: "old", tier: "PREMIUM", startsAt: D("2026-10-01"), expiresAt: D("2027-03-01") });
  const sum = m.summarize([old], now);
  assert.equal(sum.state, "ACTIVE");
  assert.equal(sum.tier, "PREMIUM");
  assert.deepEqual(new Date(sum.expiresAt), D("2027-03-01"));
  // It cannot be renewed and no new package can start while it runs.
  const next = row({ id: "n", tier: "BOTANICAL BALANCE", status: "PENDING", startsAt: null, expiresAt: null });
  assert.equal(m.planActivation(next, [old, next], now).error, "TIER_CHANGE_WHILE_ACTIVE");
  // Once it has ended, a new package starts from now.
  const after = D("2027-03-02T10:00:00Z");
  assert.ok(m.planActivation(next, [old, next], after).startsAt);
});
