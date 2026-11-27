// Usage: node scripts/send-test-email.js you@example.com
// Sends a TEST email through the same sendEmail() the app uses, and prints the outcome.
require("dotenv").config();
const prisma = require("../src/lib/prisma");
const { sendEmail } = require("../src/lib/email");
const { testEmail } = require("../src/lib/emailTemplates");

async function main() {
  const to = process.argv[2];
  if (!to || !to.includes("@")) {
    console.error("Usage: node scripts/send-test-email.js <address>");
    process.exitCode = 1;
    return;
  }
  const { subject, html } = testEmail();
  const result = await sendEmail({ to, subject, html, type: "TEST" });
  if (result.status === "SENT") console.log(`SENT to ${to} (message id ${result.providerMessageId || "n/a"})`);
  else if (result.status === "SKIPPED") console.log("SKIPPED: email is switched off or not configured, so nothing was sent. See the Email Log.");
  else { console.log(`FAILED: ${result.error}`); process.exitCode = 1; }
}

main().finally(() => prisma.$disconnect());
