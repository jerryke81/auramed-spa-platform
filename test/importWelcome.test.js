// Batching and resume for the imported-client welcome email. Logic only: no database, no email.
const test = require("node:test");
const assert = require("node:assert/strict");

const IW = require("../src/lib/importWelcome");

const people = (n, from = 1) =>
  Array.from({ length: n }, (_, i) => ({ email: `c${i + from}@example.test`, password: "temp" + (i + from) }));

test("the email type is its own, not the self-registration welcome", () => {
  assert.equal(IW.TYPE, "IMPORTED_WELCOME");
  assert.notEqual(IW.TYPE, "WELCOME");
});

// ---------- resume ----------

test("anyone already sent to is never sent to again", () => {
  const all = people(5);
  const sent = ["c2@example.test", "c4@example.test"];
  const todo = IW.pending(all, sent);
  assert.deepEqual(todo.map((r) => r.email), ["c1@example.test", "c3@example.test", "c5@example.test"]);
  // Running again after those three have gone leaves nothing.
  assert.deepEqual(IW.pending(all, [...sent, ...todo.map((r) => r.email)]), []);
});

test("resume ignores case and stray spaces in the recorded addresses", () => {
  const all = people(3);
  const todo = IW.pending(all, ["  C1@Example.TEST ", "c3@EXAMPLE.test"]);
  assert.deepEqual(todo.map((r) => r.email), ["c2@example.test"]);
});

test("a repeated address in the password file is only sent once", () => {
  const dupes = [
    { email: "a@example.test", password: "x" },
    { email: "A@Example.test", password: "x" },
    { email: "b@example.test", password: "y" },
  ];
  assert.deepEqual(IW.pending(dupes, []).map((r) => r.email), ["a@example.test", "b@example.test"]);
});

test("rows with no address are dropped rather than sent into the void", () => {
  const messy = [{ email: "", password: "x" }, { email: "   ", password: "y" }, { password: "z" }, null, { email: "ok@example.test", password: "p" }];
  assert.deepEqual(IW.pending(messy, []).map((r) => r.email), ["ok@example.test"]);
  assert.deepEqual(IW.pending(null, []), []);
});

test("the password travels with the recipient and is never altered", () => {
  const todo = IW.pending([{ email: "A@Example.test", password: "Temp-123" }], []);
  assert.equal(todo[0].password, "Temp-123");
  assert.equal(todo[0].email, "a@example.test", "the address is lower-cased for matching");
});

// ---------- batching ----------

test("work is split into batches of the size asked for, with the last one short", () => {
  const groups = IW.batches(people(10), { batchSize: 4 });
  assert.deepEqual(groups.map((g) => g.length), [4, 4, 2]);
  assert.equal(groups.flat().length, 10, "nobody is lost between batches");
  assert.deepEqual(groups.flat().map((r) => r.email), people(10).map((r) => r.email), "and the order is kept");
});

test("an exact multiple makes no empty last batch", () => {
  assert.deepEqual(IW.batches(people(9), { batchSize: 3 }).map((g) => g.length), [3, 3, 3]);
  assert.deepEqual(IW.batches([], { batchSize: 3 }), []);
});

test("a bad or missing batch size falls back to the default", () => {
  for (const bad of [0, -5, 1.5, "10", null, undefined, NaN]) {
    const groups = IW.batches(people(60), { batchSize: bad });
    assert.equal(groups[0].length, IW.DEFAULTS.batchSize, String(bad));
  }
});

test("--limit caps the run and leaves the rest for next time", () => {
  const p = IW.plan(people(100), [], { batchSize: 10, limit: 25 });
  assert.equal(p.pending, 100);
  assert.equal(p.sending, 25);
  assert.equal(p.heldBackByLimit, 75);
  assert.equal(p.batchCount, 3);
  assert.deepEqual(p.groups.map((g) => g.length), [10, 10, 5]);
  // A limit of 0 sends nothing at all, rather than everything.
  const none = IW.plan(people(10), [], { limit: 0 });
  assert.equal(none.sending, 0);
  assert.equal(none.batchCount, 0);
  // No limit means everyone.
  assert.equal(IW.plan(people(10), [], {}).sending, 10);
});

test("the limit applies to who is still pending, not to the whole file", () => {
  // 10 in the file, 6 already sent, limit 3: three of the remaining four go.
  const p = IW.plan(people(10), people(6).map((r) => r.email), { batchSize: 2, limit: 3 });
  assert.equal(p.alreadySent, 6);
  assert.equal(p.pending, 4);
  assert.equal(p.sending, 3);
  assert.equal(p.heldBackByLimit, 1);
  assert.deepEqual(p.groups.flat().map((r) => r.email), ["c7@example.test", "c8@example.test", "c9@example.test"]);
});

// ---------- the delay ----------

test("the delay sits between batches, so one batch waits not at all", () => {
  assert.equal(IW.estimateMs(1, 60000), 0);
  assert.equal(IW.estimateMs(2, 60000), 60000);
  assert.equal(IW.estimateMs(5, 30000), 120000);
  assert.equal(IW.estimateMs(0, 60000), 0);
  // A nonsense delay falls back to the default rather than hammering the provider.
  assert.equal(IW.estimateMs(2, -1), IW.DEFAULTS.delayMs);
  assert.equal(IW.estimateMs(2, undefined), IW.DEFAULTS.delayMs);
  // Zero is a real choice and is honoured.
  assert.equal(IW.estimateMs(3, 0), 0);
});

test("the plan reports what a run will do before it does it", () => {
  const p = IW.plan(people(540), people(40).map((r) => r.email), { batchSize: 25, delayMs: 60000 });
  assert.equal(p.inFile, 540);
  assert.equal(p.alreadySent, 40);
  assert.equal(p.pending, 500);
  assert.equal(p.sending, 500);
  assert.equal(p.batchCount, 20);
  assert.equal(p.estimatedMs, 19 * 60000);
  assert.equal(p.groups.flat().length, 500);
  // Nobody appears in two batches.
  assert.equal(new Set(p.groups.flat().map((r) => r.email)).size, 500);
});
