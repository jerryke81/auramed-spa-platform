// MAIL_TEST_RECIPIENT: when set, every email goes to that one address only.
const test = require("node:test");
const assert = require("node:assert/strict");
const { emptyDb, install } = require("./helpers/fakePrisma");
const db = emptyDb();
install(db);
const { sendEmail } = require("../src/lib/email");

test("override redirects every email to the test address and marks the subject", async () => {
  process.env.EMAIL_ENABLED = "true"; process.env.BREVO_API_KEY = "k"; process.env.MAIL_FROM_EMAIL = "from@example.test";
  process.env.MAIL_TEST_RECIPIENT = "info@example.test";
  const sent = [];
  global.fetch = async (url, opts) => { sent.push(JSON.parse(opts.body)); return { ok: true, json: async () => ({ messageId: "m" }) }; };
  await sendEmail({ to: "real.client@example.test", subject: "Hello", html: "<p>x</p>", type: "TEST" });
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].to.map((t) => t.email), ["info@example.test"]);
  assert.match(sent[0].subject, /^\[TEST for real.client@example.test\] Hello/);
});

test("without the override, mail goes to the real recipient", async () => {
  delete process.env.MAIL_TEST_RECIPIENT;
  const sent = [];
  global.fetch = async (url, opts) => { sent.push(JSON.parse(opts.body)); return { ok: true, json: async () => ({}) }; };
  await sendEmail({ to: "real.client@example.test", subject: "Hello", html: "<p>x</p>", type: "TEST" });
  assert.deepEqual(sent[0].to.map((t) => t.email), ["real.client@example.test"]);
  assert.equal(sent[0].subject, "Hello");
});
