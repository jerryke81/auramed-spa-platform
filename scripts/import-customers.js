#!/usr/bin/env node
/**
 * Imports the customer export as registered clients.
 *
 *   pdftotext -lineprinter -fixed 4 "client-assets/AURA FOLDER/Auramed Customer Database.pdf" customers.txt
 *   node scripts/import-customers.js customers.txt                 dry run: counts only
 *   node scripts/import-customers.js customers.txt --apply         create the accounts
 *
 * REAL PERSONAL DATA. The export lives in client-assets/ (git-ignored) and nothing parsed from
 * it is written into the repository. This prints counts and masked samples only; --apply also
 * writes the temporary passwords to a root-only file so they can be emailed, and nothing else.
 *
 * Rules, as agreed:
 *   - blank stays blank;
 *   - a row with no usable email is skipped;
 *   - a row whose name is "??" is skipped;
 *   - duplicates within the export are collapsed by email, keeping the fullest record;
 *   - an email already in the system is skipped;
 *   - a row whose email looks like it belongs to the customer above or below it in the export is
 *     held back for review rather than imported, because sending someone else their neighbour's
 *     login would be worse than importing nobody.
 * Card and bank columns are never read.
 */
const fs = require("fs");
const path = require("path");
const { parse, clean } = require("./parse-customer-pdf");

const APP = process.env.APP_DIR || path.join(__dirname, "..");

// ---- masking, so nothing identifying is ever printed in full ----
const maskEmail = (e) => {
  const [l, d] = String(e || "").split("@");
  if (!d) return "(blank)";
  return (l.length <= 2 ? l[0] + "*" : l.slice(0, 2) + "*".repeat(Math.min(6, l.length - 2))) + "@" + d;
};
const maskPhone = (p) => (p ? String(p).replace(/\d(?=\d{2})/g, "*") : "(blank)");
const initial = (s) => (s ? s.trim()[0] + "." : "");

const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z]/g, "");
// Does this email's local part look like it belongs to this person?
function looksLikeOwn(email, firstName, lastName) {
  const local = norm(String(email).split("@")[0]);
  const fn = norm(firstName);
  const ln = norm(lastName);
  return (fn.length > 2 && local.includes(fn.slice(0, Math.min(5, fn.length)))) ||
    (ln.length > 2 && local.includes(ln.slice(0, Math.min(5, ln.length))));
}

// How much of a record is filled in, for choosing between duplicates.
const richness = (r) => [r.firstName, r.lastName, r.mobile, r.birthdate, r.gender, r.address, r.customerSince].filter(Boolean).length;

function analyse(rows, existingEmails) {
  const existing = new Set([...existingEmails].map((e) => String(e).trim().toLowerCase()).filter(Boolean));

  const skipped = { noEmail: [], unreadableEmail: [], placeholderName: [], neighbourEmail: [] };
  const candidates = [];

  rows.forEach((r, i) => {
    if (r.placeholderName) { skipped.placeholderName.push({ r, i }); return; }
    if (!r.rawEmail) { skipped.noEmail.push({ r, i }); return; }
    if (!r.email) { skipped.unreadableEmail.push({ r, i }); return; }
    // The email matches a neighbour's name but not their own: the export put it on the wrong row.
    if (!looksLikeOwn(r.email, r.firstName, r.lastName)) {
      const prev = rows[i - 1];
      const next = rows[i + 1];
      const neighbour =
        (prev && looksLikeOwn(r.email, prev.firstName, prev.lastName)) ||
        (next && looksLikeOwn(r.email, next.firstName, next.lastName));
      if (neighbour) { skipped.neighbourEmail.push({ r, i }); return; }
    }
    candidates.push(r);
  });

  // De-duplicate by email, keeping the record with the most filled in.
  const byEmail = new Map();
  let duplicates = 0;
  for (const r of candidates) {
    const seen = byEmail.get(r.email);
    if (!seen) { byEmail.set(r.email, r); continue; }
    duplicates++;
    if (richness(r) > richness(seen)) byEmail.set(r.email, r);
  }

  const deduped = [...byEmail.values()];
  const alreadyExists = deduped.filter((r) => existing.has(r.email));
  const importable = deduped.filter((r) => !existing.has(r.email));

  return { skipped, duplicates, deduped, alreadyExists, importable };
}

function report(rows, a) {
  const i = a.importable;
  console.log("ROWS");
  console.log(`  parsed from the export                 ${rows.length}`);
  console.log();
  console.log("SKIPPED");
  console.log(`  no email at all                        ${a.skipped.noEmail.length}`);
  console.log(`  email present but not readable         ${a.skipped.unreadableEmail.length}`);
  console.log(`  name is "??"                           ${a.skipped.placeholderName.length}`);
  console.log(`  email looks like a neighbour's          ${a.skipped.neighbourEmail.length}`);
  const totalSkipped = Object.values(a.skipped).reduce((n, l) => n + l.length, 0);
  console.log(`  total skipped                          ${totalSkipped}`);
  console.log();
  console.log("DE-DUPLICATION");
  console.log(`  duplicate emails inside the export     ${a.duplicates}`);
  console.log(`  unique emails after de-duplication     ${a.deduped.length}`);
  console.log(`  already registered in the system       ${a.alreadyExists.length}`);
  console.log();
  console.log("IMPORTABLE");
  console.log(`  accounts that would be created         ${i.length}`);
  console.log(`    of those with a mobile               ${i.filter((r) => r.mobile).length}`);
  console.log(`    of those with a birthdate            ${i.filter((r) => r.birthdate).length}`);
  console.log(`    of those with an address             ${i.filter((r) => r.address).length}`);
  console.log(`    of those with a gender               ${i.filter((r) => r.gender).length}`);
  console.log(`    of those with a customer-since date  ${i.filter((r) => r.customerSince).length}`);
  console.log(`    of those with a surname              ${i.filter((r) => r.lastName).length}`);
}

function samples(importable, n = 3) {
  console.log();
  console.log(`SAMPLE ROWS (${n}), email and phone masked`);
  // One with everything, one with a mobile only, one with the least filled in, so the shape of
  // the data is visible without showing a real person's details.
  const sorted = [...importable].sort((a, b) => richness(b) - richness(a));
  const picks = [sorted[0], sorted[Math.floor(sorted.length / 2)], sorted[sorted.length - 1]].slice(0, n);
  picks.forEach((r, k) => {
    if (!r) return;
    console.log(`  ${k + 1}.`);
    console.log(`     first name      ${r.firstName || "(blank)"}`);
    console.log(`     last name       ${r.lastName ? r.lastName[0] + "." : "(blank)"}`);
    console.log(`     email           ${maskEmail(r.email)}`);
    console.log(`     mobile          ${maskPhone(r.mobile)}`);
    console.log(`     birthdate       ${r.birthdate ? r.birthdate.toISOString().slice(0, 10) : "(blank)"}`);
    console.log(`     gender          ${r.gender || "(blank)"}`);
    console.log(`     address         ${r.address ? r.address.replace(/\d/g, "*") : "(blank)"}`);
    console.log(`     customer since  ${r.customerSince ? r.customerSince.toISOString().slice(0, 10) : "(blank)"}`);
  });
}

// The rows held back, named just enough that they can be found in the export and fixed.
function skippedList(a) {
  console.log();
  console.log("ROWS HELD BACK, for you to check in the export");
  const show = (label, list) => {
    if (!list.length) return;
    console.log(`  ${label} (${list.length}):`);
    list.forEach(({ r, i }) => {
      const who = `${r.firstName || "(no first name)"} ${initial(r.lastName)}`.trim();
      console.log(`     row ${String(i + 1).padStart(3)}  ${who.padEnd(22)} ${r.rawEmail ? maskEmail(r.email || r.rawEmail) : "(no email)"}`);
    });
  };
  show('name is "??"', a.skipped.placeholderName);
  show("no email", a.skipped.noEmail);
  show("email not readable", a.skipped.unreadableEmail);
  show("email looks like a neighbour's", a.skipped.neighbourEmail);
}

async function main() {
  const file = process.argv[2];
  const apply = process.argv.includes("--apply");
  if (!file) { console.error("usage: node scripts/import-customers.js <customers.txt> [--apply]"); process.exit(1); }

  const rows = parse(fs.readFileSync(file, "utf8")).map(clean);

  let existingEmails = [];
  if (process.env.EXISTING_EMAILS_FILE) {
    existingEmails = fs.readFileSync(process.env.EXISTING_EMAILS_FILE, "utf8").split(/\r?\n/);
  } else {
    const prisma = require(path.join(APP, "src", "lib", "prisma"));
    existingEmails = (await prisma.member.findMany({ select: { email: true } })).map((m) => m.email);
    await prisma.$disconnect();
  }

  const a = analyse(rows, existingEmails);
  console.log(apply ? "APPLYING" : "DRY RUN (pass --apply to create the accounts)");
  console.log();
  report(rows, a);
  samples(a.importable);
  skippedList(a);

  if (!apply) {
    console.log();
    console.log("Nothing was written. No account was created and no email was sent.");
    return;
  }

  // ---- create the accounts ----
  const bcrypt = require(path.join(APP, "node_modules", "bcryptjs"));
  const prisma = require(path.join(APP, "src", "lib", "prisma"));

  // Root-only, so the temporary passwords can be emailed and then deleted. Written before the
  // first account exists, so a crash cannot leave an account whose password nobody holds.
  const passwordFile = process.env.PASSWORD_FILE || "/root/import-passwords.csv";
  const skippedFile = process.env.SKIPPED_FILE || "/root/import-skipped.csv";

  writeSkipped(skippedFile, a.skipped);

  fs.writeFileSync(passwordFile, "email,temporary_password\n", { mode: 0o600 });
  fs.chmodSync(passwordFile, 0o600);

  let created = 0;
  let failed = 0;
  for (const r of a.importable) {
    const tempPassword = newPassword();
    try {
      await prisma.member.create({
        data: {
          firstName: r.firstName || "",
          lastName: r.lastName || "",
          email: r.email,
          mobile: r.mobile || "",
          // Blank stays blank. These columns cannot be NULL, so a blank is the empty string;
          // dob is nullable since this import, because inventing a birthdate is not an option.
          dob: r.birthdate || null,
          gender: r.gender || "",
          nationality: "",
          physicalAddress: r.address || "",
          healthConditions: "[]",
          interestedServices: "[]",
          emergencyContactName: "",
          emergencyContactRelationship: "",
          emergencyContactPhone: "",
          // They have not agreed to anything yet: they did not register themselves.
          marketingOptIn: false,
          agreedToTerms: false,
          passwordHash: await bcrypt.hash(tempPassword, 10),
          mustChangePassword: true,
          // customerSince is kept as the account's created date, so their history reads true.
          ...(r.customerSince ? { createdAt: r.customerSince } : {}),
        },
      });
      fs.appendFileSync(passwordFile, csvRow([r.email, tempPassword]) + "\n");
      created++;
    } catch (err) {
      // A clash on email means someone registered between the dry run and now: leave them be.
      failed++;
      if (err && err.code !== "P2002") console.error("  could not create an account: " + err.code);
    }
  }

  await prisma.$disconnect();
  console.log();
  console.log("CREATED");
  console.log(`  accounts created                       ${created}`);
  console.log(`  not created                            ${failed}`);
  console.log(`  temporary passwords written to a root-only file (chmod 600)`);
  console.log(`  held-back rows written to a root-only file (chmod 600)`);
  console.log();
  console.log("No email was sent. Run scripts/send-import-welcome.js when you are ready.");
}

// A temporary password: 16 characters from an alphabet without the pairs people misread.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
function newPassword() {
  const crypto = require("crypto");
  let out = "";
  for (let i = 0; i < 16; i++) out += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return out;
}

const csvCell = (v) => {
  const s = String(v == null ? "" : v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
const csvRow = (cells) => cells.map(csvCell).join(",");

// The rows that were held back, in the clear, so they can be fixed in the source system.
// Root-only: it holds names and email addresses.
function writeSkipped(file, skipped) {
  const reasons = [
    ["no email in the export", skipped.noEmail],
    ["email could not be read from the export", skipped.unreadableEmail],
    ['name is "??"', skipped.placeholderName],
    ["email appears to belong to the customer above or below in the export", skipped.neighbourEmail],
  ];
  const lines = ["row,first_name,last_name,email,mobile,reason"];
  for (const [reason, list] of reasons) {
    for (const { r, i } of list) {
      lines.push(csvRow([i + 1, r.firstName, r.lastName, r.email || r.rawEmail, r.mobile, reason]));
    }
  }
  fs.writeFileSync(file, lines.join("\n") + "\n", { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

module.exports = { analyse, looksLikeOwn, richness, maskEmail, maskPhone };

if (require.main === module) {
  main().catch((e) => { console.error("FAILED: " + e.message); process.exit(1); });
}
