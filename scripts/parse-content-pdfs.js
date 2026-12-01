/**
 * Turns the two client PDFs into structured JSON, so the FAQ and Terms pages can be generated
 * from them with the wording kept exactly as written.
 *
 *   node scripts/parse-content-pdfs.js <faq.txt> <terms.txt>
 *
 * The .txt files come from `pdftotext -layout`. The PDFs themselves live in client-assets/,
 * which is git-ignored because that folder also holds client data.
 *
 * Both documents are laid out the same way: a running header, a page footer, form feeds between
 * pages, and body lines indented by one space. Everything here strips that furniture and keeps
 * the words untouched.
 */
const fs = require("fs");

// Page furniture that must never reach the page.
const FAQ_HEADER = /^AURAMED \/ PATIENT RESOURCE CENTER\s*$/;
const FAQ_FOOTER = /^AuraMedSpaandWellness\.com\s+\d+\s*$/;
const TERMS_FOOTER = /^AuraMed \| Client Policies\s+\d+\s*$/;

// Form feeds mark a page break and can glue themselves to the first line of the next page.
function cleanLines(raw) {
  return raw
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.replace(/\f/g, "").replace(/\s+$/, ""));
}

function isFurniture(line, which) {
  const t = line.trim();
  if (!t) return false;
  if (which === "faq") return FAQ_HEADER.test(t) || FAQ_FOOTER.test(t);
  return TERMS_FOOTER.test(t);
}

const squash = (parts) => parts.join(" ").replace(/\s+/g, " ").trim();

// ---- FAQ ----
// Categories are "NN / Name" at the left margin. Every question is exactly one line ending in a
// question mark (checked: the document has 223 of them, matching its own stated count), and its
// answer is the lines that follow until the next question, a blank line or the next category.
// A block after a blank line that is not a question is a note belonging to the category, such as
// the clinical disclaimer that closes the document.
function parseFaq(raw) {
  const lines = cleanLines(raw).filter((l) => !isFurniture(l, "faq"));
  const categories = [];
  let current = null;
  let item = null;
  let note = [];

  const flushNote = () => {
    const text = squash(note);
    note = [];
    if (text && current) current.notes.push(text);
  };

  for (const line of lines) {
    const t = line.trim();

    // A category heading sits at the left margin; the contents list at the front of the
    // document is indented, which is what tells the two apart.
    const cat = /^(\d{2})\s*\/\s*(.+)$/.exec(t);
    if (cat && !/^\s/.test(line)) {
      flushNote();
      item = null;
      current = { number: cat[1], name: cat[2].trim(), items: [], notes: [] };
      categories.push(current);
      continue;
    }

    if (!t) { flushNote(); item = null; continue; }
    if (!current) continue; // title page and contents list, before the first category

    if (/\?$/.test(t)) {
      flushNote();
      item = { question: t, answerLines: [] };
      current.items.push(item);
      continue;
    }

    if (item) item.answerLines.push(t);
    else note.push(t); // not attached to a question: a category note
  }
  flushNote();

  for (const c of categories) {
    for (const i of c.items) {
      i.answer = squash(i.answerLines);
      delete i.answerLines;
    }
  }
  return categories;
}

// ---- Terms ----
// Numbered sections, each a heading line followed by one or more paragraphs.
function parseTerms(raw) {
  const lines = cleanLines(raw).filter((l) => !isFurniture(l, "terms"));
  const sections = [];
  let current = null;
  let para = [];
  const intro = [];

  const flushPara = () => {
    const text = squash(para);
    para = [];
    if (!text) return;
    if (current) current.paragraphs.push(text);
    else intro.push(text);
  };

  for (const line of lines) {
    const t = line.trim();
    const head = /^(\d{1,2})\.\s+(.+)$/.exec(t);
    if (head) {
      flushPara();
      current = { number: head[1], title: head[2].trim(), paragraphs: [] };
      sections.push(current);
      continue;
    }
    if (!t) { flushPara(); continue; }
    para.push(t);
  }
  flushPara();
  return { intro, sections };
}

if (require.main === module) {
  const [faqFile, termsFile] = process.argv.slice(2);
  const faq = parseFaq(fs.readFileSync(faqFile, "utf8"));
  const terms = parseTerms(fs.readFileSync(termsFile, "utf8"));
  const questions = faq.reduce((n, c) => n + c.items.length, 0);
  console.log(`FAQ: ${faq.length} categories, ${questions} questions`);
  for (const c of faq) {
    console.log(`  ${c.number} ${c.name}: ${c.items.length}${c.notes.length ? ` (+${c.notes.length} note)` : ""}`);
  }
  const noAnswer = faq.flatMap((c) => c.items.filter((i) => !i.answer).map((i) => `${c.number}: ${i.question}`));
  console.log(`  questions with no answer: ${noAnswer.length}`);
  noAnswer.forEach((q) => console.log(`    ${q}`));
  console.log(`  notes: ${faq.flatMap((c) => c.notes).length}`);
  faq.forEach((c) => c.notes.forEach((n) => console.log(`    [${c.number}] ${n.slice(0, 90)}...`)));
  console.log(`TERMS: ${terms.sections.length} sections, intro paragraphs ${terms.intro.length}`);
  const multi = terms.sections.filter((s) => s.paragraphs.length !== 1);
  console.log(`  sections not exactly one paragraph: ${multi.length}`);
  multi.forEach((s) => console.log(`    ${s.number}. ${s.title}: ${s.paragraphs.length}`));
}

module.exports = { parseFaq, parseTerms };
