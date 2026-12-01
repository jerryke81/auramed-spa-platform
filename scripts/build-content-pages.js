/**
 * Generates public/faq.html and public/terms.html from the two client PDFs, so the wording on
 * the site is exactly the wording in the documents.
 *
 *   pdftotext -layout "client-assets/AURA FOLDER/AuraMed_Comprehensive_FAQ.pdf" faq.txt
 *   pdftotext -layout "client-assets/AURA FOLDER/AuraMed_Website_Terms_Expanded.pdf" terms.txt
 *   node scripts/build-content-pages.js faq.txt terms.txt
 *
 * The PDFs live in client-assets/, which is git-ignored (that folder also holds client data), so
 * the generated pages are committed and this script is here to reproduce them.
 *
 * The FAQ document ends with an internal publication-review page that says in so many words
 * "Remove this page before public posting". INTERNAL_NOTES below keeps it off the site; the
 * clinical disclaimer on the same page is real patient-facing copy and is kept.
 */
const fs = require("fs");
const path = require("path");
const { parseFaq, parseTerms } = require("./parse-content-pdfs");

const OUT_DIR = path.join(__dirname, "..", "public");

// Notes from the FAQ's internal review page. Matched on the opening words.
const INTERNAL_NOTES = [/^Internal publication review/i, /^Remove this page before public posting/i, /^Benchmark resources/i];
const isInternal = (note) => INTERNAL_NOTES.some((re) => re.test(note));

function esc(v) {
  return String(v == null ? "" : v)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// A stable id for a category, for the contents links.
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

// Shared look: the site's own fonts and palette, the shared header and footer, and the
// site-chrome favicon. Matches blog.html and the other pages that have no styles of their own.
function page({ title, description, bodyClass, styles, body }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}">
  <link rel="icon" type="image/png" href="/images/auramed-favicon.png">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600&family=Playfair+Display:ital,wght@0,400;0,500;0,600&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/css/site-chrome.css">
  <link rel="stylesheet" href="/css/site-frame.css">
  <script src="/js/site-images.js"></script>
  <style>
${styles}
  </style>
</head>
<body${bodyClass ? ` class="${esc(bodyClass)}"` : ""}>
<div id="siteHeader"></div>
<script src="/js/site-chrome.js"></script>

${body}

<div id="siteFooter"></div>
</body>
</html>
`;
}

const SHARED_STYLES = `    :root { --doc-green: #1c2b24; --doc-gold: #d4af37; --doc-sand: #f6f3ea; --doc-muted: #6b7a72; --doc-line: #e3e0d6; }
    .doc-hero { background: var(--doc-green); color: #fff; padding: 9rem 2rem 4rem; text-align: center; }
    .doc-hero .eyebrow { color: var(--doc-gold); text-transform: uppercase; letter-spacing: 3px; font-size: 0.72rem; font-weight: 600; }
    /* site-chrome.css sets a dark colour on every h1/h2, so the hero must say white explicitly. */
    .doc-hero h1 { font-family: 'Playfair Display', serif; font-size: clamp(2.2rem, 5vw, 3.2rem); font-weight: 500; margin: 0.75rem 0 0.5rem; color: #fff; }
    .doc-hero p { color: rgba(255,255,255,0.72); font-weight: 300; max-width: 640px; margin: 0 auto; line-height: 1.7; }
    .doc-wrap { max-width: 920px; margin: 0 auto; padding: 3.5rem 1.25rem 5rem; }
    .doc-wrap h2 { font-family: 'Playfair Display', serif; font-weight: 500; color: var(--doc-green); }
    .doc-note { background: var(--doc-sand); border-left: 3px solid var(--doc-gold); padding: 1.1rem 1.3rem; margin: 2.5rem 0 0; font-size: 0.92rem; line-height: 1.75; color: var(--doc-green); border-radius: 0 8px 8px 0; }
    .doc-note strong { display: block; margin-bottom: 0.35rem; }
    @media (max-width: 700px) { .doc-hero { padding: 7rem 1.25rem 3rem; } .doc-wrap { padding: 2.5rem 1rem 3.5rem; } }`;

// ---------------- FAQ ----------------

function buildFaq(categories) {
  const total = categories.reduce((n, c) => n + c.items.length, 0);

  const contents = categories
    .map((c) => `        <a class="toc-item" href="#${slug(c.name)}"><span class="toc-num">${esc(c.number)}</span>${esc(c.name)} <span class="toc-count">${c.items.length}</span></a>`)
    .join("\n");

  const sections = categories
    .map((c) => {
      const items = c.items
        .map(
          (i) => `          <details class="faq-item">
            <summary>${esc(i.question)}</summary>
            <div class="faq-answer"><p>${esc(i.answer)}</p></div>
          </details>`
        )
        .join("\n");
      const notes = c.notes
        .filter((n) => !isInternal(n))
        .map((n) => {
          // "Clinical disclaimer Lorem ipsum..." reads better with its lead-in in bold.
          const m = /^(Clinical disclaimer)\s+(.*)$/s.exec(n);
          return m
            ? `        <div class="doc-note"><strong>${esc(m[1])}</strong>${esc(m[2])}</div>`
            : `        <div class="doc-note">${esc(n)}</div>`;
        })
        .join("\n");
      return `      <section class="faq-category" id="${slug(c.name)}">
        <h2><span class="cat-num">${esc(c.number)}</span>${esc(c.name)}</h2>
        <div class="faq-items">
${items}
        </div>
${notes}
      </section>`;
    })
    .join("\n\n");

  const styles = `${SHARED_STYLES}
    .toc { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 0.4rem; margin: 0 0 3.5rem; }
    .toc-item { display: flex; align-items: center; gap: 0.6rem; padding: 0.7rem 0.9rem; border: 1px solid var(--doc-line); border-radius: 8px; text-decoration: none; color: var(--doc-green); font-size: 0.9rem; transition: 0.15s; }
    .toc-item:hover { border-color: var(--doc-gold); background: var(--doc-sand); }
    .toc-num { color: var(--doc-gold); font-weight: 600; font-size: 0.78rem; letter-spacing: 1px; }
    .toc-count { margin-left: auto; color: var(--doc-muted); font-size: 0.78rem; }
    .faq-category { margin-bottom: 3rem; scroll-margin-top: 110px; }
    .faq-category h2 { display: flex; align-items: baseline; gap: 0.7rem; font-size: 1.5rem; padding-bottom: 0.8rem; border-bottom: 2px solid var(--doc-gold); margin-bottom: 1.2rem; }
    .cat-num { color: var(--doc-gold); font-size: 0.85rem; letter-spacing: 2px; font-weight: 600; font-family: 'Inter', sans-serif; }
    .faq-item { border-bottom: 1px solid var(--doc-line); }
    .faq-item summary { cursor: pointer; padding: 0.95rem 2rem 0.95rem 0; font-weight: 500; color: var(--doc-green); position: relative; list-style: none; line-height: 1.5; }
    .faq-item summary::-webkit-details-marker { display: none; }
    .faq-item summary::after { content: "+"; position: absolute; right: 0.25rem; top: 50%; transform: translateY(-50%); color: var(--doc-gold); font-size: 1.3rem; font-weight: 300; line-height: 1; }
    .faq-item[open] summary::after { content: "\\2212"; }
    .faq-item summary:hover { color: #0f1a15; }
    .faq-item summary:focus-visible { outline: 2px solid var(--doc-gold); outline-offset: 3px; border-radius: 4px; }
    .faq-answer { padding: 0 2rem 1.1rem 0; color: var(--doc-muted); line-height: 1.8; font-weight: 300; }
    .faq-answer p { margin: 0; }
    .faq-tools { display: flex; flex-wrap: wrap; gap: 0.6rem; align-items: center; margin-bottom: 2rem; }
    .faq-tools button { background: none; border: 1px solid var(--doc-line); border-radius: 20px; padding: 0.45rem 1rem; font-family: inherit; font-size: 0.82rem; color: var(--doc-green); cursor: pointer; transition: 0.15s; }
    .faq-tools button:hover { border-color: var(--doc-gold); background: var(--doc-sand); }
    #faqSearch { flex: 1 1 240px; min-width: 0; padding: 0.55rem 0.9rem; border: 1px solid var(--doc-line); border-radius: 20px; font-family: inherit; font-size: 0.88rem; color: var(--doc-green); }
    #faqSearch:focus { outline: none; border-color: var(--doc-gold); }
    .faq-empty { color: var(--doc-muted); font-style: italic; display: none; }`;

  const body = `<section class="doc-hero">
  <span class="eyebrow">Patient resource center</span>
  <h1>Frequently Asked Questions</h1>
  <p>Botanical roots. Clinical expertise. Personalized care. ${total} questions across ${categories.length} categories, covering treatment selection, preparation, recovery, wellness and client policies.</p>
</section>

<main class="doc-wrap">
  <div class="faq-tools">
    <label for="faqSearch" class="sr-only" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);">Search the questions</label>
    <input type="search" id="faqSearch" placeholder="Search the questions" autocomplete="off">
    <button type="button" id="expandAll">Open all</button>
    <button type="button" id="collapseAll">Close all</button>
  </div>

  <nav class="toc" aria-label="Categories">
${contents}
  </nav>

  <p class="faq-empty" id="faqEmpty">No questions match that search.</p>

${sections}
</main>

<script>
  // Search and the open/close buttons. The page works without this: every question is in the
  // markup and <details> opens on its own.
  (function () {
    var search = document.getElementById("faqSearch");
    var items = Array.prototype.slice.call(document.querySelectorAll(".faq-item"));
    var categories = Array.prototype.slice.call(document.querySelectorAll(".faq-category"));
    var empty = document.getElementById("faqEmpty");
    var toc = document.querySelector(".toc");

    function setAll(open) {
      items.forEach(function (d) { if (d.style.display !== "none") d.open = open; });
    }
    document.getElementById("expandAll").addEventListener("click", function () { setAll(true); });
    document.getElementById("collapseAll").addEventListener("click", function () { setAll(false); });

    // Each question also carries its category name, so searching "botox" finds everything in
    // the Botox category, not only the questions that happen to repeat the word.
    items.forEach(function (d) {
      var cat = d.closest(".faq-category");
      var heading = cat ? cat.querySelector("h2").textContent : "";
      d.dataset.haystack = (heading + " " + d.textContent).toLowerCase();
    });

    search.addEventListener("input", function () {
      var q = search.value.trim().toLowerCase();
      var shown = 0;
      items.forEach(function (d) {
        var hit = !q || d.dataset.haystack.indexOf(q) !== -1;
        d.style.display = hit ? "" : "none";
        if (hit) shown++;
        if (q && hit) d.open = true;
        if (!q) d.open = false;
      });
      categories.forEach(function (c) {
        var any = c.querySelectorAll('.faq-item:not([style*="none"])').length;
        c.style.display = any ? "" : "none";
      });
      empty.style.display = shown ? "none" : "block";
      if (toc) toc.style.display = q ? "none" : "";
    });
  })();
</script>`;

  return page({
    title: "Frequently Asked Questions | AuraMed Spa & Wellness",
    description: `${total} answers about treatments, preparation, recovery, wellness and client policies at AuraMed Spa and Wellness.`,
    styles,
    body,
  });
}

// ---------------- Terms ----------------

function buildTerms(doc) {
  const contents = doc.sections
    .map((s) => `        <a class="toc-item" href="#section-${esc(s.number)}"><span class="toc-num">${esc(s.number)}</span>${esc(s.title)}</a>`)
    .join("\n");

  const sections = doc.sections
    .map(
      (s) => `      <section class="terms-section" id="section-${esc(s.number)}">
        <h2><span class="sec-num">${esc(s.number)}.</span>${esc(s.title)}</h2>
${s.paragraphs.map((t) => `        <p>${esc(t)}</p>`).join("\n")}
      </section>`
    )
    .join("\n\n");

  const styles = `${SHARED_STYLES}
    .toc { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 0.4rem; margin: 0 0 3.5rem; }
    .toc-item { display: flex; align-items: baseline; gap: 0.6rem; padding: 0.6rem 0.8rem; border: 1px solid var(--doc-line); border-radius: 8px; text-decoration: none; color: var(--doc-green); font-size: 0.88rem; transition: 0.15s; }
    .toc-item:hover { border-color: var(--doc-gold); background: var(--doc-sand); }
    .toc-num { color: var(--doc-gold); font-weight: 600; font-size: 0.78rem; }
    .terms-section { margin-bottom: 2.5rem; scroll-margin-top: 110px; }
    .terms-section h2 { display: flex; align-items: baseline; gap: 0.6rem; font-size: 1.3rem; margin-bottom: 0.8rem; }
    .sec-num { color: var(--doc-gold); font-family: 'Inter', sans-serif; font-size: 0.95rem; font-weight: 600; }
    .terms-section p { color: var(--doc-muted); line-height: 1.85; font-weight: 300; margin: 0 0 0.9rem; }`;

  const intro = doc.intro
    .filter((t) => !/^AuraMed Spa & Wellness$/i.test(t) && !/^Website Terms/i.test(t))
    .map((t) => esc(t))
    .join(" ");

  const body = `<section class="doc-hero">
  <span class="eyebrow">Client policies</span>
  <h1>Website Terms, Conditions &amp; Client Policies</h1>
  <p>${intro || "Botanical roots. Clinical expertise. Personalized care."}</p>
</section>

<main class="doc-wrap">
  <nav class="toc" aria-label="Sections">
${contents}
  </nav>

${sections}
</main>`;

  return page({
    title: "Terms, Conditions and Client Policies | AuraMed Spa & Wellness",
    description: "The booking, payment, cancellation, refund and privacy policies that apply to AuraMed Spa and Wellness services.",
    styles,
    body,
  });
}

// ---------------- run ----------------

if (require.main === module) {
  const [faqFile, termsFile] = process.argv.slice(2);
  if (!faqFile || !termsFile) {
    console.error("usage: node scripts/build-content-pages.js <faq.txt> <terms.txt>");
    process.exit(1);
  }
  const categories = parseFaq(fs.readFileSync(faqFile, "utf8"));
  const terms = parseTerms(fs.readFileSync(termsFile, "utf8"));

  const total = categories.reduce((n, c) => n + c.items.length, 0);
  if (total !== 223 || categories.length !== 21) {
    console.error(`REFUSING TO WRITE: expected 223 questions in 21 categories, parsed ${total} in ${categories.length}.`);
    process.exit(1);
  }
  const dropped = categories.flatMap((c) => c.notes.filter(isInternal));

  fs.writeFileSync(path.join(OUT_DIR, "faq.html"), buildFaq(categories));
  fs.writeFileSync(path.join(OUT_DIR, "terms.html"), buildTerms(terms));
  console.log(`faq.html: ${categories.length} categories, ${total} questions`);
  console.log(`terms.html: ${terms.sections.length} sections`);
  console.log(`internal notes kept off the site: ${dropped.length}`);
  dropped.forEach((d) => console.log(`  - ${d.slice(0, 70)}...`));
}

module.exports = { buildFaq, buildTerms, isInternal };
