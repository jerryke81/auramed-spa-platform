// The rules behind scripts/send-import-welcome.js: who still needs the email, and how the
// sending is broken into batches. Pure functions with no database, no email and no clock, so
// they are tested on their own.
//
// Resume is built on the Email Log rather than a file of its own: a client who already has a
// SENT IMPORTED_WELCOME row is never written to again, so a run that stops halfway (or is
// started twice) picks up where it left off instead of emailing anyone twice.

const TYPE = "IMPORTED_WELCOME";
const DEFAULTS = { batchSize: 25, delayMs: 60000 };

// recipients: [{ email, ... }] from the temporary-password file.
// sentEmails: the addresses that already have a SENT IMPORTED_WELCOME row.
// Returns the ones still to do, in the order given, with duplicates inside the file collapsed.
function pending(recipients, sentEmails) {
  const sent = new Set((sentEmails || []).map((e) => String(e || "").trim().toLowerCase()).filter(Boolean));
  const seen = new Set();
  const out = [];
  for (const r of recipients || []) {
    const email = String((r && r.email) || "").trim().toLowerCase();
    if (!email) continue;
    if (sent.has(email)) continue;
    if (seen.has(email)) continue;
    seen.add(email);
    out.push({ ...r, email });
  }
  return out;
}

// Splits the work into batches. `limit` caps how many are sent in this run altogether, so a
// first run can be a handful before committing to all of them.
function batches(recipients, options = {}) {
  const batchSize = Number.isInteger(options.batchSize) && options.batchSize > 0 ? options.batchSize : DEFAULTS.batchSize;
  const limited = Number.isInteger(options.limit) && options.limit >= 0 ? recipients.slice(0, options.limit) : recipients.slice();
  const out = [];
  for (let i = 0; i < limited.length; i += batchSize) out.push(limited.slice(i, i + batchSize));
  return out;
}

// How long this run will take, so the operator knows before starting. The delay sits BETWEEN
// batches, so a single batch waits not at all.
function estimateMs(batchCount, delayMs) {
  const d = Number.isFinite(delayMs) && delayMs >= 0 ? delayMs : DEFAULTS.delayMs;
  return batchCount <= 1 ? 0 : (batchCount - 1) * d;
}

// A plan for one run, for the dry run to print and the real run to follow.
function plan(recipients, sentEmails, options = {}) {
  const todo = pending(recipients, sentEmails);
  const groups = batches(todo, options);
  const sending = groups.reduce((n, g) => n + g.length, 0);
  return {
    inFile: (recipients || []).length,
    alreadySent: (recipients || []).length - todo.length,
    pending: todo.length,
    sending,
    heldBackByLimit: todo.length - sending,
    batchCount: groups.length,
    batchSize: options.batchSize || DEFAULTS.batchSize,
    delayMs: options.delayMs == null ? DEFAULTS.delayMs : options.delayMs,
    estimatedMs: estimateMs(groups.length, options.delayMs == null ? DEFAULTS.delayMs : options.delayMs),
    groups,
  };
}

module.exports = { TYPE, DEFAULTS, pending, batches, estimateMs, plan };
