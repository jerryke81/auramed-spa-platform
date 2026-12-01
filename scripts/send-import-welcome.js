#!/usr/bin/env node
/**
 * Emails the imported clients their login and temporary password, using the IMPORTED_WELCOME
 * template (not WELCOME: these clients did not register themselves).
 *
 *   node scripts/send-import-welcome.js --dry-run            show the plan, send nothing
 *   node scripts/send-import-welcome.js --limit 5            send to the first 5 still pending
 *   node scripts/send-import-welcome.js                      send to everyone still pending
 *   node scripts/send-import-welcome.js --batch 25 --delay 60
 *
 * Reads the temporary passwords from a root-only file (default /root/import-passwords.csv).
 * DELETE THAT FILE once the sending is done; it is the only place the passwords exist.
 *
 * The password is in the email, which is the point of it, and NOWHERE else: sendEmail stores the
 * subject in the Email Log, never the body, and this script never prints or logs a password.
 *
 * Resume: a client who already has a SENT IMPORTED_WELCOME row in the Email Log is skipped, so
 * stopping and starting again never emails anyone twice. The rules are in
 * src/lib/importWelcome.js and are tested there.
 */
const fs = require("fs");
const path = require("path");

const APP = process.env.APP_DIR || path.join(__dirname, "..");
const { sendEmail } = require(path.join(APP, "src", "lib", "email"));
const { importedWelcomeEmail } = require(path.join(APP, "src", "lib", "emailTemplates"));
const IW = require(path.join(APP, "src", "lib", "importWelcome"));
const prisma = require(path.join(APP, "src", "lib", "prisma"));

const SITE = () => (process.env.SITE_URL || process.env.CLIENT_ORIGIN || "https://auramedspaandwellness.com").replace(/\/+$/, "");
const PASSWORD_FILE = process.env.PASSWORD_FILE || "/root/import-passwords.csv";

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  if (i === -1 || i + 1 >= process.argv.length) return fallback;
  const n = Number(process.argv[i + 1]);
  return Number.isFinite(n) ? n : fallback;
}

// email,temporary_password
function readPasswordFile(file) {
  if (!fs.existsSync(file)) {
    console.error(`The temporary-password file is not there: ${file}`);
    console.error("It is written by scripts/import-customers.js --apply, and deleted once the sending is done.");
    process.exit(1);
  }
  const out = [];
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
  for (const line of lines) {
    if (!line.trim()) continue;
    if (/^email\s*,/i.test(line)) continue; // header
    const comma = line.indexOf(",");
    if (comma === -1) continue;
    const email = line.slice(0, comma).trim().toLowerCase();
    const password = line.slice(comma + 1).trim().replace(/^"|"$/g, "");
    if (email && password) out.push({ email, password });
  }
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const dryRun = process.argv.includes("--dry-run");
  const limit = arg("--limit", null);
  const batchSize = arg("--batch", IW.DEFAULTS.batchSize);
  const delayMs = arg("--delay", IW.DEFAULTS.delayMs / 1000) * 1000;

  const recipients = readPasswordFile(PASSWORD_FILE);

  // Who has already had it: the Email Log is the record, so this survives a restart.
  const already = await prisma.emailLog.findMany({
    where: { type: IW.TYPE, status: "SENT" },
    select: { toEmail: true },
  });

  const options = { batchSize, delayMs };
  if (limit != null) options.limit = limit;
  const p = IW.plan(recipients, already.map((r) => r.toEmail), options);

  console.log(dryRun ? "DRY RUN (nothing will be sent)" : "SENDING");
  console.log(`  addresses in the password file         ${p.inFile}`);
  console.log(`  already sent (skipped on resume)       ${p.alreadySent}`);
  console.log(`  still pending                          ${p.pending}`);
  console.log(`  sending in this run                    ${p.sending}`);
  if (p.heldBackByLimit) console.log(`  held back by --limit                   ${p.heldBackByLimit}`);
  console.log(`  batches                                ${p.batchCount} of up to ${p.batchSize}`);
  console.log(`  delay between batches                  ${Math.round(p.delayMs / 1000)}s`);
  console.log(`  estimated time                          ${Math.round(p.estimatedMs / 60000)} min`);

  if (dryRun) {
    console.log();
    console.log("Nothing was sent.");
    await prisma.$disconnect();
    return;
  }

  // Email must be switched on, or every send would be logged SKIPPED and counted as done.
  if (String(process.env.EMAIL_ENABLED || "").toLowerCase() !== "true") {
    console.error("EMAIL_ENABLED is not true, so nothing would actually be sent. Stopping.");
    await prisma.$disconnect();
    process.exit(1);
  }

  let sent = 0;
  let failed = 0;
  let skipped = 0;

  for (let b = 0; b < p.groups.length; b++) {
    const group = p.groups[b];
    for (const r of group) {
      const member = await prisma.member.findUnique({
        where: { email: r.email },
        select: { firstName: true, lastName: true, email: true },
      });
      if (!member) { skipped++; continue; } // no such account: nothing to tell them about

      const { subject, html } = importedWelcomeEmail({
        name: `${member.firstName} ${member.lastName}`.trim(),
        email: member.email,
        tempPassword: r.password,
        loginUrl: `${SITE()}/account/login.html`,
      });
      // sendEmail writes the subject to the Email Log, never the body, so the password is not
      // stored. It never throws.
      const result = await sendEmail({ to: member.email, toName: `${member.firstName} ${member.lastName}`.trim(), subject, html, type: IW.TYPE });
      if (result.status === "SENT") sent++;
      else if (result.status === "FAILED") failed++;
      else skipped++;
    }
    console.log(`  batch ${b + 1}/${p.groups.length} done: ${sent} sent, ${failed} failed, ${skipped} skipped so far`);
    if (b < p.groups.length - 1) await sleep(p.delayMs);
  }

  console.log();
  console.log(`Finished: ${sent} sent, ${failed} failed, ${skipped} skipped.`);
  if (failed) console.log("Run it again to retry the failures: anyone already sent to is skipped.");
  console.log(`When the sending is done, delete ${PASSWORD_FILE}.`);
  await prisma.$disconnect();
})().catch((e) => { console.error("FAILED: " + e.message); process.exit(1); });
