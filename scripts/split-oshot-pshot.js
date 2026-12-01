#!/usr/bin/env node
/**
 * Splits the combined "O & P Shot With PRP" treatment into two, so each shot carries its own
 * pre-treatment screening. The PDF has two genuinely different screenings (one asks about
 * pregnancy and pelvic surgery, the other about prostate surgery and erectile function), and one
 * treatment can only carry one of them.
 *
 *   node scripts/split-oshot-pshot.js            show what would change, write nothing
 *   node scripts/split-oshot-pshot.js --apply    write it
 *
 * What it does:
 *   - renames the combined treatment to "O-Shot with PRP", keeping its id, price, duration,
 *     description, photos, assigned specialists and any bookings;
 *   - creates "P-Shot with PRP" as a copy of it, with the same price and published state, and
 *     the same specialists;
 *   - leaves the questionnaires alone. Run scripts/seed-questionnaires.js --apply afterwards to
 *     put the right screening on each.
 *
 * Safe to run twice: it finds the treatments by name and does nothing that is already done.
 */
const path = require("path");

const APP = process.env.APP_DIR || path.join(__dirname, "..");
const prisma = require(path.join(APP, "src", "lib", "prisma"));

const COMBINED = "O & P Shot With PRP";
const O_NAME = "O-Shot with PRP";
const P_NAME = "P-Shot with PRP";

const normalise = (s) => String(s || "").replace(/[‐-―]/g, "-").replace(/\s+/g, " ").trim().toLowerCase();

(async () => {
  const apply = process.argv.includes("--apply");
  const treatments = await prisma.treatment.findMany();
  const find = (name) => treatments.find((t) => normalise(t.name) === normalise(name));

  const combined = find(COMBINED);
  const already = find(O_NAME);
  const source = combined || already;

  if (!source) {
    console.error(`Neither "${COMBINED}" nor "${O_NAME}" is in the database. Nothing to split.`);
    await prisma.$disconnect();
    process.exit(1);
  }

  const existingP = find(P_NAME);
  const steps = [];
  if (combined) steps.push(`rename "${combined.name}" to "${O_NAME}" (id ${combined.id} and its bookings are kept)`);
  else steps.push(`"${O_NAME}" already exists (id ${already.id}), nothing to rename`);
  if (existingP) steps.push(`"${P_NAME}" already exists (id ${existingP.id}), nothing to create`);
  else steps.push(`create "${P_NAME}" as a copy of it: ${source.category}, ${source.durationValue} ${source.durationUnit}, $${source.costUsd}, ${source.isPublished ? "published" : "draft"}`);

  const specialists = await prisma.treatmentSpecialist.findMany({ where: { treatmentId: source.id } });
  if (!existingP) steps.push(`copy ${specialists.length} assigned specialist link(s) to the new treatment`);

  console.log(apply ? "APPLYING" : "DRY RUN (pass --apply to write)");
  steps.forEach((s) => console.log("  - " + s));

  if (!apply) { await prisma.$disconnect(); return; }

  if (combined) {
    await prisma.treatment.update({ where: { id: combined.id }, data: { name: O_NAME } });
    console.log(`  renamed -> ${O_NAME}`);
  }
  if (!existingP) {
    const created = await prisma.treatment.create({
      data: {
        name: P_NAME,
        images: source.images,
        category: source.category,
        durationValue: source.durationValue,
        durationUnit: source.durationUnit,
        description: source.description,
        costUsd: source.costUsd,
        historyOfProcedure: source.historyOfProcedure,
        patientRequirements: source.patientRequirements,
        isPublished: source.isPublished,
        // formIntro and the questions are left to seed-questionnaires.js.
      },
    });
    for (const s of specialists) {
      await prisma.treatmentSpecialist.create({ data: { treatmentId: created.id, specialistId: s.specialistId } });
    }
    console.log(`  created -> ${P_NAME} (id ${created.id}), ${specialists.length} specialist link(s) copied`);
  }

  console.log();
  console.log("Now run: node scripts/seed-questionnaires.js --apply");
  await prisma.$disconnect();
})().catch((e) => { console.error("FAILED: " + e.message); process.exit(1); });
