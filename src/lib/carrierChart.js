// Reading a pasted or uploaded carrier chart: CSV with the columns state,rate.
// Pure: no database. The route turns the result into a preview and then applies it.
//
// The state column takes a name or a 2-letter code (see usStates.findState). The rate is a
// positive amount of dollars with at most two decimals. A row that cannot be read is reported
// rather than guessed at, so a chart with a typo in it does not quietly set the wrong price.
const { findState, isTerritory, normalise } = require("./usStates");

// 0 is allowed on an existing region (free delivery) but a carrier chart saying 0 is much more
// likely a blank cell than a free state, so the importer asks for more than zero.
const RATE_RE = /^\$?\s*(\d{1,6})(?:\.(\d{1,2}))?\s*$/;

function parseRate(value) {
  const s = String(value == null ? "" : value).replace(/,/g, "").trim();
  const m = RATE_RE.exec(s);
  if (!m) return null;
  const cents = Number(m[1]) * 100 + Number((m[2] || "").padEnd(2, "0") || 0);
  if (cents <= 0) return null;
  if (cents > 100000000) return null;
  return cents;
}

// One CSV line into fields. Handles quotes and the commas inside them.
function splitLine(line) {
  const out = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { field += '"'; i++; continue; }
      if (c === '"') { quoted = false; continue; }
      field += c;
      continue;
    }
    if (c === '"') { quoted = true; continue; }
    if (c === "," || c === "\t" || c === ";") { out.push(field); field = ""; continue; }
    field += c;
  }
  out.push(field);
  return out.map((f) => f.trim());
}

const HEADER_STATE = ["state", "state name", "name", "destination", "region"];
const HEADER_RATE = ["rate", "rate usd", "price", "cost", "amount", "shipping", "shipping rate"];

// Works out which column is which. A chart without a header row is read as state,rate.
function columnsOf(fields) {
  const lower = fields.map(normalise);
  const state = lower.findIndex((f) => HEADER_STATE.includes(f));
  const rate = lower.findIndex((f) => HEADER_RATE.includes(f));
  if (state !== -1 && rate !== -1) return { state, rate, isHeader: true };
  return { state: 0, rate: 1, isHeader: false };
}

/**
 * Reads a chart.
 * -> { rows: [{ line, code, name, rateCents }], unmatched: [{ line, state, rate, reason }], duplicates }
 * `rows` is one per state, the LAST value winning if a state appears twice, with the earlier
 * ones counted in `duplicates` so the preview can say so.
 */
function parseChart(text) {
  const lines = String(text == null ? "" : text).replace(/\r\n/g, "\n").split("\n");
  const nonEmpty = lines.map((l, i) => ({ line: i + 1, text: l })).filter((l) => l.text.trim() !== "");
  if (!nonEmpty.length) return { rows: [], unmatched: [], duplicates: 0, columns: null };

  const cols = columnsOf(splitLine(nonEmpty[0].text));
  const body = cols.isHeader ? nonEmpty.slice(1) : nonEmpty;

  const byCode = new Map();
  const unmatched = [];
  let duplicates = 0;

  for (const { line, text: raw } of body) {
    const fields = splitLine(raw);
    const stateField = fields[cols.state] == null ? "" : fields[cols.state];
    const rateField = fields[cols.rate] == null ? "" : fields[cols.rate];

    const state = findState(stateField);
    if (!state) {
      unmatched.push({
        line,
        state: stateField,
        rate: rateField,
        reason: isTerritory(stateField)
          ? "a territory, which this shop does not deliver to"
          : stateField
            ? "not one of the 50 states or the District of Columbia"
            : "no state in this row",
      });
      continue;
    }
    const rateCents = parseRate(rateField);
    if (rateCents == null) {
      unmatched.push({
        line,
        state: stateField,
        rate: rateField,
        reason: rateField ? "the rate is not a positive amount with at most two decimals" : "no rate in this row",
      });
      continue;
    }
    if (byCode.has(state.code)) duplicates++;
    byCode.set(state.code, { line, code: state.code, name: state.name, rateCents });
  }

  return { rows: [...byCode.values()], unmatched, duplicates, columns: cols };
}

/**
 * What applying a chart would do, against the regions as they are now.
 * current: [{ stateCode, name, rateCents }]
 * -> { changes, unchanged, missingFromChart, unmatched, duplicates }
 */
function previewChart(parsed, current) {
  const byCode = new Map((current || []).filter((r) => r.stateCode).map((r) => [r.stateCode, r]));
  const changes = [];
  const unchanged = [];
  const notInSystem = [];

  for (const row of parsed.rows) {
    const existing = byCode.get(row.code);
    if (!existing) { notInSystem.push(row); continue; }
    if (existing.rateCents === row.rateCents) unchanged.push({ ...row, fromCents: existing.rateCents });
    else changes.push({ ...row, fromCents: existing.rateCents });
  }

  const touched = new Set(parsed.rows.map((r) => r.code));
  const missingFromChart = [...byCode.values()]
    .filter((r) => !touched.has(r.stateCode))
    .map((r) => ({ code: r.stateCode, name: r.name, rateCents: r.rateCents }));

  return {
    changes,
    unchanged,
    notInSystem,
    missingFromChart,
    unmatched: parsed.unmatched,
    duplicates: parsed.duplicates,
  };
}

module.exports = { parseChart, previewChart, parseRate, splitLine, columnsOf };
