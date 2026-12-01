#!/usr/bin/env node
/**
 * Loads the 11 pre-treatment questionnaires from AuraMed_Short_Questionnaires.pdf into the
 * existing questionnaire system, matched to the treatments they belong to.
 *
 *   node scripts/seed-questionnaires.js            show what would change, write nothing
 *   node scripts/seed-questionnaires.js --apply    write it
 *
 * The existing system holds this content as it is: each question becomes a PreTreatmentQuestion
 * row on the treatment (CHOICE with Yes/No/Unsure for the screening questions, TEXT for the
 * three free-text boxes), and the instruction line becomes Treatment.formIntro. Nothing about
 * the questionnaire system is redesigned.
 *
 * Safety:
 *   - a treatment that is not in MAPPING is never touched, so bespoke questionnaires already in
 *     place (the NAD+ one, for example) are left exactly as they are;
 *   - answers already given are unaffected: BookingQuestionnaire keeps its own formSnapshot of
 *     the questions as they were when answered;
 *   - --apply is required, so running it by accident changes nothing.
 */
const path = require("path");
const QUESTIONNAIRES = require("./data/questionnaires.json");

const APP = process.env.APP_DIR || path.join(__dirname, "..");
const prisma = require(path.join(APP, "src", "lib", "prisma"));

const CHOICES = ["Yes", "No", "Unsure"];
const INTRO = "Please check one answer per question. If unsure, select Unsure. Include details below. For screening only. Your provider will review your answers before treatment.";

// Which live treatments each questionnaire belongs to, by exact name. A name that is not in the
// database is reported rather than guessed at.
const MAPPING = {
  CUSTOMIZED_FACIAL: [
    "Botanical Glow Facial",
    "Clear & Calm Acne Facial",
    "Deluxe Radiant HydroFacial",
    "Anti-Aging Firming Facial",
    "Express Botanical Refresh",
    "Gentleman's Detox Facial",
    "Teen Clean Facial",
    "Microdermabrasion Botanical Facial",
  ],
  ONCOLOGY_SENSITIVE_FACIAL: ["Oncology, Auto‑Immune & Sensitive -Skin Support Facial"],
  MICRONEEDLING_PRP: ["Microneedling With PRP"],
  BOTOX_NEUROMODULATORS: ["Botox", "Neuromodulators (Botox, Dysport, Jeuveau, Letybo)"],
  DERMAL_FILLERS: ["Hyaluronic Fillers (Restylane, Radiesse)", "Natural PRP Filler"],
  SCULPTRA: ["Sculptra Aesthetic"],
  // Split into two treatments on 2026-12-01 (scripts/split-oshot-pshot.js), so each shot now
  // carries its own screening: the PDF's two are genuinely different, one asking about
  // pregnancy and pelvic surgery and the other about prostate surgery and erectile function.
  // Run scripts/split-oshot-pshot.js first on a database still holding the combined treatment.
  O_SHOT_PRP: ["O-Shot with PRP"],
  P_SHOT_PRP: ["P-Shot with PRP"],
  CHEMICAL_PEELS: ["Botanical-Based Chemical Peels"],
  MEDICAL_WEIGHT_LOSS: ["Medical Weight Loss + Peptide Therapy"],
  DERMAPLANING: ["Dermaplaning"],
};

// Treatment names are stored with odd spacing in places (a leading space, a non-breaking hyphen),
// so matching ignores both rather than failing on invisible characters.
const normalise = (s) => String(s || "").replace(/[‐-―]/g, "-").replace(/\s+/g, " ").trim().toLowerCase();

function questionsFor(q) {
  const rows = q.questions.map((prompt, i) => ({
    position: i,
    prompt,
    type: "CHOICE",
    longText: false,
    choices: JSON.stringify(CHOICES),
    allowMultiple: false,
    required: true,
  }));
  q.texts.forEach((prompt, i) => {
    rows.push({
      position: q.questions.length + i,
      prompt,
      type: "TEXT",
      longText: true,
      choices: null,
      allowMultiple: false,
      // The last box ("Details of any Yes or Unsure answers") only applies sometimes.
      required: !/^Details of any/i.test(prompt),
    });
  });
  return rows;
}

(async () => {
  const apply = process.argv.includes("--apply");
  const treatments = await prisma.treatment.findMany({ select: { id: true, name: true } });
  const byName = new Map(treatments.map((t) => [normalise(t.name), t]));

  const plan = [];
  const missing = [];
  for (const q of QUESTIONNAIRES) {
    const names = MAPPING[q.key] || [];
    if (!names.length) { plan.push({ key: q.key, name: q.name, targets: [], skipped: true }); continue; }
    const targets = [];
    for (const n of names) {
      const t = byName.get(normalise(n));
      if (t) targets.push(t);
      else missing.push(`${q.key} -> "${n}"`);
    }
    plan.push({ key: q.key, name: q.name, targets, rows: questionsFor(q) });
  }

  const touched = new Set(plan.flatMap((p) => p.targets.map((t) => t.id)));
  const untouched = treatments.filter((t) => !touched.has(t.id));

  console.log(apply ? "APPLYING" : "DRY RUN (pass --apply to write)");
  console.log();
  for (const p of plan) {
    if (p.skipped) { console.log(`  ${p.name}: not attached to any treatment (see the report)`); continue; }
    const counts = `${p.rows.filter((r) => r.type === "CHOICE").length} screening + ${p.rows.filter((r) => r.type === "TEXT").length} text`;
    console.log(`  ${p.name} (${counts})`);
    for (const t of p.targets) console.log(`      -> ${t.name}`);
  }
  if (missing.length) {
    console.log();
    console.log("  NOT FOUND in the database, so nothing was done for these:");
    missing.forEach((m) => console.log(`      ${m}`));
  }
  console.log();
  console.log(`  treatments left untouched (${untouched.length}): ${untouched.map((t) => t.name.trim()).join(", ")}`);

  if (!apply) { await prisma.$disconnect(); return; }

  let written = 0;
  for (const p of plan) {
    for (const t of p.targets) {
      await prisma.$transaction(async (tx) => {
        await tx.treatment.update({ where: { id: t.id }, data: { formIntro: INTRO } });
        await tx.preTreatmentQuestion.deleteMany({ where: { treatmentId: t.id } });
        for (const r of p.rows) await tx.preTreatmentQuestion.create({ data: { treatmentId: t.id, ...r } });
      });
      written++;
    }
  }
  console.log();
  console.log(`Written: ${written} treatments now carry a questionnaire.`);
  await prisma.$disconnect();
})().catch((e) => { console.error("FAILED: " + e.message); process.exit(1); });
