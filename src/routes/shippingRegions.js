const express = require("express");
const prisma = require("../lib/prisma");
const { requireAuth, requireRole } = require("../middleware/auth");
const { usd } = require("../lib/paymentRules");
const { LIST: STATE_LIST, RATE_NOTE, ZONE_LABELS, TERRITORIES } = require("../lib/usStates");
const { parseChart, previewChart } = require("../lib/carrierChart");

const router = express.Router();
const MAX_CHART_CHARS = 200000;

// Shipping regions: the Super Admin adds, edits and deactivates them; Staff can only view the table.
// Clients never use this route: checkout offers them the active ones (GET /api/shop/regions).
const view = (r) => ({
  id: r.id, name: r.name, rateUsd: usd(r.rateCents), isActive: r.isActive,
  stateCode: r.stateCode || null, zone: r.zone || null, rateNote: r.rateNote || null,
  updatedAt: r.updatedAt || r.createdAt,
});

// A rate in dollars with up to two decimals (0 is allowed for free delivery). -> cents or null
function parseRate(v) {
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : "";
  const m = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(s);
  return m ? Number(m[1]) * 100 + Number((m[2] || "").padEnd(2, "0") || 0) : null;
}
function parseName(v) {
  const n = typeof v === "string" ? v.trim() : "";
  if (!n) return { error: "Please enter a region name." };
  if (n.length > 120) return { error: "The region name is too long (up to 120 characters)." };
  return { name: n };
}

// GET /api/shipping-regions — Super Admin and Staff (inactive ones included, marked as such).
// States come first, then any older free-text region, so the 51 states read as one table.
router.get("/", requireAuth, requireRole("SUPER_ADMIN", "STAFF"), async (req, res) => {
  const rows = await prisma.shippingRegion.findMany({ orderBy: { name: "asc" } });
  const sorted = rows.sort((a, b) => {
    const byKind = Number(!a.stateCode) - Number(!b.stateCode);
    return byKind !== 0 ? byKind : a.name.localeCompare(b.name);
  });
  res.json({
    canEdit: req.user.role === "SUPER_ADMIN",
    regions: sorted.map(view),
    stateCount: rows.filter((r) => r.stateCode).length,
    legacyCount: rows.filter((r) => !r.stateCode).length,
    rateNote: RATE_NOTE,
    zones: ZONE_LABELS,
    territoriesNotCarried: TERRITORIES.map(([code, name]) => ({ code, name })),
  });
});

// POST /api/shipping-regions { name, rateUsd } — Super Admin only.
router.post("/", requireAuth, requireRole("SUPER_ADMIN"), async (req, res) => {
  const n = parseName((req.body || {}).name);
  if (n.error) return res.status(400).json({ error: n.error });
  const rateCents = parseRate((req.body || {}).rateUsd);
  if (rateCents == null) return res.status(400).json({ error: "Please enter the shipping rate in dollars, for example 7.50." });
  if (await prisma.shippingRegion.findUnique({ where: { name: n.name } })) return res.status(409).json({ error: "A region with that name already exists." });
  const r = await prisma.shippingRegion.create({ data: { name: n.name, rateCents, isActive: true, createdById: req.user.sub } });
  res.status(201).json(view(r));
});

// PATCH /api/shipping-regions/:id { name?, rateUsd?, isActive? } — Super Admin only. Orders already placed keep their own copy.
router.patch("/:id", requireAuth, requireRole("SUPER_ADMIN"), async (req, res) => {
  const r = await prisma.shippingRegion.findUnique({ where: { id: req.params.id } });
  if (!r) return res.status(404).json({ error: "We could not find that region." });
  const b = req.body || {};
  const data = {};
  if (b.name !== undefined) {
    const n = parseName(b.name);
    if (n.error) return res.status(400).json({ error: n.error });
    const other = await prisma.shippingRegion.findUnique({ where: { name: n.name } });
    if (other && other.id !== r.id) return res.status(409).json({ error: "A region with that name already exists." });
    data.name = n.name;
  }
  if (b.rateUsd !== undefined) {
    const cents = parseRate(b.rateUsd);
    if (cents == null) return res.status(400).json({ error: "Please enter the shipping rate in dollars, for example 7.50." });
    data.rateCents = cents;
  }
  if (b.isActive !== undefined) {
    if (typeof b.isActive !== "boolean") return res.status(400).json({ error: "isActive must be true or false." });
    data.isActive = b.isActive;
  }
  if (!Object.keys(data).length) return res.status(400).json({ error: "Nothing to change." });
  res.json(view(await prisma.shippingRegion.update({ where: { id: r.id }, data })));
});

// ---- Paste carrier chart ----
// The Super Admin pastes or uploads a CSV of state,rate. The preview says exactly what would
// change; applying is a second, explicit call, so nothing moves on a paste alone.

function chartTextOf(body) {
  const raw = body && typeof body.csv === "string" ? body.csv : "";
  if (!raw.trim()) return { error: "Please paste the carrier chart, or choose a CSV file." };
  if (raw.length > MAX_CHART_CHARS) return { error: "That chart is too large. Please paste the state and rate columns only." };
  return { text: raw };
}

async function currentStates() {
  const rows = await prisma.shippingRegion.findMany({ where: { stateCode: { not: null } } });
  return rows.map((r) => ({ id: r.id, stateCode: r.stateCode, name: r.name, rateCents: r.rateCents, isActive: r.isActive }));
}

const money = (c) => usd(c);

function previewBody(pv) {
  return {
    changes: pv.changes.map((c) => ({ code: c.code, name: c.name, fromUsd: money(c.fromCents), toUsd: money(c.rateCents) })),
    unchanged: pv.unchanged.map((c) => ({ code: c.code, name: c.name, rateUsd: money(c.rateCents) })),
    notInSystem: pv.notInSystem.map((c) => ({ code: c.code, name: c.name, rateUsd: money(c.rateCents) })),
    missingFromChart: pv.missingFromChart.map((c) => ({ code: c.code, name: c.name, rateUsd: money(c.rateCents) })),
    unmatched: pv.unmatched,
    duplicates: pv.duplicates,
    counts: {
      willChange: pv.changes.length,
      alreadyRight: pv.unchanged.length,
      notInSystem: pv.notInSystem.length,
      leftAlone: pv.missingFromChart.length,
      unmatched: pv.unmatched.length,
    },
  };
}

// POST /api/shipping-regions/import/preview { csv } — Super Admin only. Changes nothing.
router.post("/import/preview", requireAuth, requireRole("SUPER_ADMIN"), async (req, res) => {
  const t = chartTextOf(req.body);
  if (t.error) return res.status(400).json({ error: t.error });
  const parsed = parseChart(t.text);
  if (!parsed.rows.length && !parsed.unmatched.length) return res.status(400).json({ error: "We could not read any rows from that chart. It needs a state column and a rate column." });
  res.json(previewBody(previewChart(parsed, await currentStates())));
});

// POST /api/shipping-regions/import/apply { csv } — Super Admin only. Writes the rates.
// The chart is read again here rather than trusting a preview sent back by the browser, so what
// is applied is always what the chart says.
router.post("/import/apply", requireAuth, requireRole("SUPER_ADMIN"), async (req, res) => {
  const t = chartTextOf(req.body);
  if (t.error) return res.status(400).json({ error: t.error });
  const parsed = parseChart(t.text);
  const current = await currentStates();
  const pv = previewChart(parsed, current);
  if (!pv.changes.length) {
    return res.json({ ...previewBody(pv), applied: 0, message: "Nothing needed changing." });
  }
  const byCode = new Map(current.map((r) => [r.stateCode, r]));
  let applied = 0;
  for (const c of pv.changes) {
    const row = byCode.get(c.code);
    if (!row) continue;
    // A rate that came from a carrier chart is no longer an estimate, so the note goes.
    await prisma.shippingRegion.update({ where: { id: row.id }, data: { rateCents: c.rateCents, rateNote: null } });
    applied++;
  }
  res.json({ ...previewBody(pv), applied, message: `Updated ${applied} ${applied === 1 ? "state" : "states"}.` });
});

module.exports = router;
