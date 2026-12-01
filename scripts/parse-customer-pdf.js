/**
 * Parses the customer export (client-assets/Auramed Customer Database.pdf) into structured
 * records, ready for the importer.
 *
 *   pdftotext -lineprinter -fixed 4 "client-assets/AURA FOLDER/Auramed Customer Database.pdf" customers.txt
 *   node scripts/parse-customer-pdf.js customers.txt
 *
 * THE SOURCE IS REAL PERSONAL DATA. It lives in client-assets/, which is git-ignored, and
 * nothing parsed from it is ever written into the repository. This file prints counts and
 * masked samples only.
 *
 * Why -lineprinter -fixed 4, after trying the obvious things:
 *   -layout  a cell that wraps lands on the same text line as the NEXT customer's name, so one
 *            customer's email ends up beside another customer's row. Unusable.
 *   -table   keeps wrapped lines separate but does not align them to the same offsets as the
 *            row's first line, so a slice bleeds one column into the next.
 *   -lineprinter -fixed 4  keeps the true vertical positions, so a wrapped line always sits
 *            under its own row, and holds the columns at fixed offsets. This is the only mode
 *            of the three where both are true.
 *
 * The trade-off is that -lineprinter drops the spaces inside a cell ("Oct 03, 2025" becomes
 * "Oct03,2025") and lets a full-width cell touch its neighbour ("abbie.mol---"), both of which
 * are handled below.
 *
 * Card, bank, tags, points, bookings and check-ins are never read: the slices stop at the
 * mobile column, so the card number is not even pulled out of the line.
 */
const fs = require("fs");

// Column ranges in the -lineprinter -fixed 4 output, measured from where the data actually sits
// (the header offsets do not match the data). Each starts one character early, because a wrapped
// line can sit a character to the left of the row's first line.
const COLUMNS = {
  firstName: [11, 20],
  lastName: [20, 29],
  customerSince: [29, 39],
  // 39-58 Last Visit and Membership: read past, never kept.
  email: [58, 67],
  birthdate: [67, 77],
  gender: [77, 84],
  address: [84, 93],
  mobile: [93, 102],
  // Everything from 102 on (Referred By, Online Booking, CREDIT CARD, BANK ACCOUNT, Tags,
  // App Booked, Classes, Check-Ins, Points, Amount, No Shows, Employees Seen) is never sliced.
};

// Where each kept column starts, for placing the text on a wrapped line.
const ANCHORS = Object.entries(COLUMNS).map(([key, [at]]) => ({ key, at }));

const FURNITURE = [
  /^\s*$/,
  /^\s*\d{1,2}\/\d{1,2}\/\d{2},\s*\d{1,2}:\d{2}\s*[AP]\s*M/,
  /^\s*Customers?\s*$/,
  /^\s*ServiceProviders/,
  /^\s*PricesShown/,
  // The filter block reads "All ... Yes", and -lineprinter splits "Yes" into "Ye s".
  /^\s*All\s+Ye\s*s\s*$/,
  /^\s*All\s*$/,
  /^\s*Yes\s*$/,
  /FirstName/,
  /LastName/,
  /^\s*Since\s*$/,
  /^\s*Number\s*$/,
  /^\s*Booking\s*$/,
  /^\s*Card\s*$/,
  /^\s*Account\s*$/,
  /^\s*https?:\/\//,
];

const BLANKS = new Set(["", "---", "--", "-", "N/A", "n/a", "None", "none"]);

// A full-width cell can touch its neighbour, so "abbie.mol---" arrives as one lump. Blanking the
// dash placeholders IN PLACE (same length, so every column stays where it was) separates them
// before anything is sliced.
function deDash(line) {
  return line.replace(/-{2,}/g, (m) => " ".repeat(m.length));
}

function cell(line, [a, b]) {
  return (line.length > a ? line.slice(a, b) : "").trim();
}

// Runs of text on one line, with the column each starts at.
function runs(line) {
  const out = [];
  const re = /\S+/g;
  let m;
  while ((m = re.exec(line)) !== null) out.push({ at: m.index, text: m[0] });
  return out;
}

// The kept column nearest a run, or null when it is past the mobile column (everything to the
// right of mobile is discarded, card and bank among it).
function nearestColumn(at) {
  if (at > 106) return null;
  // A run inside a column's own range belongs to it. Nearest-anchor alone put the "ia" of a
  // wrapped "California" into the mobile column, because 92 is nearer to mobile's 93 than to
  // the address anchor at 84, even though 92 is still inside the address column.
  for (const [key, [a, b]] of Object.entries(COLUMNS)) {
    if (at >= a && at < b) return { key, at: a };
  }
  let best = null;
  let bestDistance = Infinity;
  for (const c of ANCHORS) {
    const d = Math.abs(at - c.at);
    if (d < bestDistance) { bestDistance = d; best = c; }
  }
  return bestDistance <= 2 ? best : null;
}

const isFurniture = (line) => FURNITURE.some((re) => re.test(line));

function join(fragments, glue) {
  const parts = fragments.map((f) => f.trim()).filter(Boolean);
  if (!parts.length) return "";
  const v = parts.join(glue).replace(/\s+/g, " ").trim();
  return BLANKS.has(v) ? "" : v;
}

const GLUE = { email: "", firstName: " ", lastName: " ", customerSince: " ", birthdate: " ", gender: " ", address: " ", mobile: " " };

// The run of columns from Email to Mobile, split by the shape of the values rather than by
// position. Returns whatever it can read; anything it cannot is left out.
const BIRTHDATE_RE = /[A-Z][a-z]{2}\s?\d{1,2},\s?\d{4}/;
// No \b in front: the gender often follows a birthdate directly ("2003Female"), and a digit next
// to a letter is not a word boundary, so \b never matched and the gender fell into the address.
// Emails in this export are all lower case, so a capitalised Female/Male/Other cannot collide.
const GENDER_RE = /(?:Female|Male|Other)(?![a-z])/;
const PHONE_RE = /\(\d{3}\)|\d{3}-\d{3,4}/;

function splitDense(line) {
  const region = line.length > 58 ? line.slice(58, 102) : "";
  if (!region.trim()) return {};

  const b = BIRTHDATE_RE.exec(region);
  const g = GENDER_RE.exec(region);
  const p = PHONE_RE.exec(region);

  // The email runs to the first of those three, or to the end of its own column if none appear.
  const bounds = [b && b.index, g && g.index, p && p.index].filter((x) => x != null);
  const emailEnd = bounds.length ? Math.min(...bounds) : Math.min(region.length, 19);

  // Where the address starts: after the gender, else after the birthdate, else after the email.
  let addressStart = emailEnd;
  if (g) addressStart = Math.max(addressStart, g.index + g[0].length);
  else if (b) addressStart = Math.max(addressStart, b.index + b[0].length);
  const addressEnd = p ? p.index : region.length;

  return {
    email: region.slice(0, emailEnd).trim(),
    birthdate: b ? b[0].trim() : "",
    gender: g ? g[0].trim() : "",
    address: addressStart < addressEnd ? region.slice(addressStart, addressEnd).trim() : "",
    mobile: p ? region.slice(p.index).trim() : "",
  };
}

function parse(raw) {
  const lines = raw.replace(/\r\n/g, "\n").split("\n").map((l) => l.replace(/\f/g, ""));
  const records = [];
  let current = null;

  for (const rawLine of lines) {
    if (isFurniture(rawLine)) continue;
    const line = deDash(rawLine);
    if (!line.trim()) continue;

    // ONLY the first-name column starts a new customer. Keying on the last name as well split
    // records in two, because a long surname wraps and its tail ("...hy" of "Murphy") lands in
    // the last-name column on a line of its own.
    const startsRecord = !!cell(line, COLUMNS.firstName);
    if (startsRecord) {
      current = {};
      for (const key of Object.keys(COLUMNS)) current[key] = [];
      records.push(current);
    }
    if (!current) continue;

    if (startsRecord) {
      // The name and date columns are fixed width, so slicing them is safe.
      for (const key of ["firstName", "lastName", "customerSince"]) {
        const v = cell(line, COLUMNS[key]);
        if (v) current[key].push(v);
      }
      // Email, birthdate, gender, address and mobile are NOT fixed width: a full-width value
      // touches the next one, so "soccer15Jan25,2003Female" and "California(949)" arrive as one
      // lump and slicing cuts a character off the email. These are split by what the values
      // look like instead, which is unambiguous here: a birthdate and a gender both start with
      // a capital and emails in this export are lower case, and a phone always starts "(nnn)"
      // or "nnn-nnnn".
      const split = splitDense(line);
      for (const key of ["email", "birthdate", "gender", "address", "mobile"]) {
        if (split[key]) current[key].push(split[key]);
      }
    } else {
      // A wrapped line is sparse and can sit a character or two off, so place each piece of
      // text in the column it is nearest to.
      for (const r of runs(line)) {
        const col = nearestColumn(r.at);
        if (col) current[col.key].push(r.text);
      }
    }
  }

  return records.map((r) => {
    const out = {};
    for (const key of Object.keys(COLUMNS)) out[key] = join(r[key], GLUE[key]);
    out.email = out.email.toLowerCase();
    return out;
  });
}

// ---- tidying, all conservative: a value that cannot be read is left blank ----

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;

// -lineprinter drops the spaces inside a cell, so "Oct03,2025" comes back instead of
// "Oct 03, 2025". Put them back before reading it as a date.
function spaceDate(v) {
  return String(v || "")
    .replace(/^([A-Za-z]{3,9})\s*(\d{1,2})\s*,\s*(\d{4})$/, "$1 $2, $3")
    .trim();
}

function parseLongDate(v) {
  const s = spaceDate(v);
  if (!s) return null;
  const d = new Date(s + " UTC");
  return Number.isNaN(d.getTime()) ? null : d;
}

function parseBirthdate(v) {
  const d = parseLongDate(v);
  if (!d) return null;
  const year = d.getUTCFullYear();
  return year < 1900 || year > new Date().getUTCFullYear() ? null : d;
}

function normaliseGender(v) {
  const s = String(v || "").trim().toLowerCase();
  if (s === "female" || s === "f") return "Female";
  if (s === "male" || s === "m") return "Male";
  if (s === "other") return "Other";
  return "";
}

function normaliseMobile(v) {
  const s = String(v || "").trim();
  return s.replace(/\D/g, "").length >= 7 ? s : "";
}

// "13813 Fontana Street, Overland Park,Kansas, 66224" -> a comma always gets its space back.
function tidyAddress(v) {
  return String(v || "").replace(/,(?=\S)/g, ", ").replace(/\s+/g, " ").trim();
}

const isPlaceholderName = (v) => !v || /^\?+$/.test(String(v).trim());

function clean(r) {
  return {
    firstName: isPlaceholderName(r.firstName) ? "" : r.firstName,
    lastName: isPlaceholderName(r.lastName) ? "" : r.lastName,
    email: EMAIL_RE.test(r.email) ? r.email : "",
    rawEmail: r.email,
    mobile: normaliseMobile(r.mobile),
    birthdate: parseBirthdate(r.birthdate),
    gender: normaliseGender(r.gender),
    address: tidyAddress(r.address),
    customerSince: parseLongDate(r.customerSince),
    placeholderName: isPlaceholderName(r.firstName) || isPlaceholderName(r.lastName),
  };
}

module.exports = { parse, clean, COLUMNS, ANCHORS, EMAIL_RE, cell, runs, deDash, nearestColumn, splitDense };

if (require.main === module) {
  const file = process.argv[2];
  if (!file) { console.error("usage: node scripts/parse-customer-pdf.js <customers.txt>"); process.exit(1); }
  const rows = parse(fs.readFileSync(file, "utf8")).map(clean);
  console.log(`parsed ${rows.length} rows`);
  console.log(`  with a usable email: ${rows.filter((r) => r.email).length}`);
  console.log(`  no email at all: ${rows.filter((r) => !r.rawEmail).length}`);
  console.log(`  email present but unreadable: ${rows.filter((r) => r.rawEmail && !r.email).length}`);
  console.log(`  placeholder (??) names: ${rows.filter((r) => r.placeholderName).length}`);
  console.log(`  with a mobile: ${rows.filter((r) => r.mobile).length}`);
  console.log(`  with a birthdate: ${rows.filter((r) => r.birthdate).length}`);
  console.log(`  with an address: ${rows.filter((r) => r.address).length}`);
  console.log(`  with a gender: ${rows.filter((r) => r.gender).length}`);
  console.log(`  with a customer-since date: ${rows.filter((r) => r.customerSince).length}`);
}
