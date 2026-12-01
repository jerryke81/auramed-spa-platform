/**
 * Turns the two clinical PDFs into the data files the app ships with, so the wording in the
 * provider forms and the pre-treatment questionnaires is exactly the wording in the documents.
 *
 *   pdftotext -layout "client-assets/AURA FOLDER/AuraMed_Final_Post_Treatment.pdf" forms.txt
 *   pdftotext -layout "client-assets/AURA FOLDER/AuraMed_Short_Questionnaires.pdf" quest.txt
 *   node scripts/parse-clinical-pdfs.js forms.txt quest.txt
 *
 * Writes:
 *   src/lib/treatmentForms.data.json  the 11 provider forms
 *   scripts/data/questionnaires.json  the 11 pre-treatment questionnaires
 *
 * The PDFs live in client-assets/, which is git-ignored (it also holds client data), so the
 * generated JSON is committed and this script is here to reproduce it.
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const clean = (raw) =>
  raw.replace(/\r\n/g, "\n").split("\n").map((l) => l.replace(/\f/g, "").trim());

// The display names the clinic uses, in the order the PDFs present them. The provider forms PDF
// titles two pages slightly differently ("Sculptra / PLLA", "Chemical peel", "O-Shot / PRP",
// "P-Shot / PRP", "Medical weight management"); these are the agreed names for both documents.
const NAMES = [
  "Customized facial",
  "Oncology & sensitive skin facial",
  "Microneedling with PRP",
  "Botox & neuromodulators",
  "Dermal fillers",
  "Sculptra",
  "O-Shot | PRP screening",
  "P-Shot | PRP screening",
  "Chemical peels",
  "Medical weight loss",
  "Dermaplaning",
];

// Stable keys, used as TreatmentForm.formType and in the data JSON. Never change these: saved
// records refer to them.
const KEYS = [
  "CUSTOMIZED_FACIAL",
  "ONCOLOGY_SENSITIVE_FACIAL",
  "MICRONEEDLING_PRP",
  "BOTOX_NEUROMODULATORS",
  "DERMAL_FILLERS",
  "SCULPTRA",
  "O_SHOT_PRP",
  "P_SHOT_PRP",
  "CHEMICAL_PEELS",
  "MEDICAL_WEIGHT_LOSS",
  "DERMAPLANING",
];

// ---------------- provider forms ----------------

// Lines that are part of the skeleton every form shares, rather than that form's own sections.
const SKELETON = [
  /^Client name:/, /^Provider \/ credentials:/, /^History reviewed/, /^Treatment mapping/,
  /^Mark sites/, /^Patient R \/ L/, /^Tolerated well/, /^Immediate findings/,
  /^Aftercare reviewed/, /^Follow-up date/, /^Provider signature:/,
  /^Confidential clinical record/, /^AuraMed Spa & Wellness/,
];

function parseForms(raw) {
  const lines = clean(raw);
  const starts = [];
  lines.forEach((l, i) => { if (/^CLINICAL TREATMENT RECORD/.test(l)) starts.push(i); });
  return starts.map((start, n) => {
    const end = n + 1 < starts.length ? starts[n + 1] - 1 : lines.length;
    const block = lines.slice(start + 1, end).filter(Boolean);
    const pdfTitle = block[0];
    const sections = block.slice(1).filter((l) => !SKELETON.some((re) => re.test(l)));
    return { pdfTitle, sections };
  });
}

// ---------------- questionnaires ----------------

function parseQuestionnaires(raw) {
  const lines = clean(raw);
  const starts = [];
  lines.forEach((l, i) => { if (/^PRE-TREATMENT QUESTIONNAIRE/.test(l)) starts.push(i); });

  return starts.map((start, n) => {
    const end = n + 1 < starts.length ? starts[n + 1] - 1 : lines.length;
    const block = lines.slice(start + 1, end);
    const title = block.find(Boolean);

    // Join a question that wrapped onto a second line back onto the first.
    const body = [];
    for (const l of block) {
      if (!l) { body.push(""); continue; }
      const prev = body[body.length - 1];
      const isTail = /\?$/.test(l) && !/^[A-Z]/.test(l) && prev && !/[?:]$/.test(prev);
      if (isTail) body[body.length - 1] = prev + " " + l;
      else body.push(l);
    }

    const questions = body.filter((l) => /\?$/.test(l));
    const texts = body.filter((l) => /:$/.test(l) && !/^Screening questions/.test(l) && !/^Name:/.test(l));
    return { title, questions, texts };
  });
}

// ---------------- run ----------------

if (require.main === module) {
  const [formsFile, questFile] = process.argv.slice(2);
  if (!formsFile || !questFile) {
    console.error("usage: node scripts/parse-clinical-pdfs.js <forms.txt> <quest.txt>");
    process.exit(1);
  }

  const forms = parseForms(fs.readFileSync(formsFile, "utf8"));
  const quests = parseQuestionnaires(fs.readFileSync(questFile, "utf8"));

  if (forms.length !== 11) { console.error(`expected 11 provider forms, parsed ${forms.length}`); process.exit(1); }
  if (quests.length !== 11) { console.error(`expected 11 questionnaires, parsed ${quests.length}`); process.exit(1); }
  const badForm = forms.findIndex((f) => f.sections.length !== 4);
  if (badForm !== -1) {
    console.error(`form ${badForm + 1} (${forms[badForm].pdfTitle}) has ${forms[badForm].sections.length} sections, expected 4`);
    process.exit(1);
  }
  const badQ = quests.findIndex((q) => q.texts.length !== 3 || q.questions.length < 8);
  if (badQ !== -1) {
    console.error(`questionnaire ${badQ + 1} (${quests[badQ].title}) has ${quests[badQ].questions.length} questions and ${quests[badQ].texts.length} text boxes`);
    process.exit(1);
  }

  const formData = forms.map((f, i) => ({
    key: KEYS[i], name: NAMES[i], pdfTitle: f.pdfTitle, sections: f.sections,
  }));
  const questData = quests.map((q, i) => ({
    key: KEYS[i], name: NAMES[i], pdfTitle: q.title, questions: q.questions, texts: q.texts,
  }));

  fs.mkdirSync(path.join(__dirname, "data"), { recursive: true });
  fs.writeFileSync(path.join(ROOT, "src", "lib", "treatmentForms.data.json"), JSON.stringify(formData, null, 2) + "\n");
  fs.writeFileSync(path.join(__dirname, "data", "questionnaires.json"), JSON.stringify(questData, null, 2) + "\n");

  console.log(`provider forms: ${formData.length}`);
  formData.forEach((f) => console.log(`  ${f.key.padEnd(26)} ${f.name}  (pdf: "${f.pdfTitle}")`));
  console.log(`questionnaires: ${questData.length}, ${questData.reduce((n, q) => n + q.questions.length, 0)} screening questions in total`);
  questData.forEach((q) => console.log(`  ${q.key.padEnd(26)} ${q.questions.length} questions + ${q.texts.length} text boxes`));
}

module.exports = { parseForms, parseQuestionnaires, NAMES, KEYS };
