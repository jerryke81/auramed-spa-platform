// Treatment forms: one per booking per type, a specialist sees only their own, and the list
// filters. Logic only: the pure rules, with no database and no HTTP.
const test = require("node:test");
const assert = require("node:assert/strict");

const T = require("../src/lib/treatmentForms");
const svc = require("../src/lib/treatmentFormService");

const SUPER = { role: "SUPER_ADMIN", adminUserId: "a1", specialistId: null };
const STAFF = { role: "STAFF", adminUserId: "a2", specialistId: null };
const SPEC_A = { role: "SPECIALIST", adminUserId: "a3", specialistId: "s1" };
const SPEC_B = { role: "SPECIALIST", adminUserId: "a4", specialistId: "s2" };
const CLIENT = { role: "CLIENT", adminUserId: null, specialistId: null };

const record = (o = {}) => ({ id: "f1", bookingId: "b1", memberId: "m1", specialistId: "s1", formType: "SCULPTRA", ...o });

// ---------- the 11 forms ----------

test("the 11 forms are the ones the clinic asked for, each with the PDF's four record sections", () => {
  assert.equal(T.FORMS.length, 11);
  assert.deepEqual(T.FORMS.map((f) => f.name), [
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
  ]);
  for (const f of T.FORMS) {
    const record_ = f.groups.find((g) => g.group === "Treatment record");
    assert.equal(record_.fields.length, 4, `${f.name} has four record sections`);
    assert.ok(record_.fields.every((x) => x.type === "TEXTAREA"));
    // The body diagram is a text box, as asked, and keeps the PDF's hint.
    const mapping = f.groups.find((g) => g.group.startsWith("Treatment mapping"));
    assert.equal(mapping.fields[0].type, "TEXTAREA");
    assert.match(mapping.hint, /Mark sites, dose or depth/);
    // Every form carries the shared checkboxes and the sign-off.
    const ids = T.fieldsOf(f).map((x) => x.id);
    for (const id of ["clientName", "historyReviewed", "photoNA", "toleratedWell", "adverseEvent", "aftercareReviewed", "followUp", "providerSignature"]) {
      assert.ok(ids.includes(id), `${f.name} has ${id}`);
    }
  }
  // The choice list a specialist sees carries names and keys only.
  const choices = T.formChoices();
  assert.equal(choices.length, 11);
  assert.deepEqual(Object.keys(choices[0]).sort(), ["key", "name"]);
});

test("form data is checked: unknown fields dropped, lengths capped, an empty form refused", () => {
  assert.equal(T.parseFormData("NOT_A_FORM", {}).error, "Please choose one of the treatment forms.");
  assert.match(T.parseFormData("SCULPTRA", {}).error, /fill in the form/);
  assert.match(T.parseFormData("SCULPTRA", { clientName: "   " }).error, /fill in the form/);

  // A single ticked checkbox counts as filled in.
  assert.ok(T.parseFormData("SCULPTRA", { historyReviewed: true }).data);

  const r = T.parseFormData("SCULPTRA", { clientName: " Amina Otieno ", nonsense: "x", adverseEvent: "on" });
  assert.equal(r.data.clientName, "Amina Otieno", "trimmed");
  assert.ok(!("nonsense" in r.data), "unknown fields are not stored");
  assert.equal(r.data.adverseEvent, true, "checkbox from a form post");
  assert.equal(r.data.toleratedWell, false, "unticked boxes are false, not missing");

  assert.match(T.parseFormData("SCULPTRA", { clientName: "x".repeat(201) }).error, /too long/);
  assert.match(T.parseFormData("SCULPTRA", { section1: "x".repeat(4001) }).error, /too long/);
  assert.ok(T.parseFormData("SCULPTRA", { section1: "x".repeat(4000) }).data);
  // An error names the field, never the value typed into it.
  const err = T.parseFormData("SCULPTRA", { clientName: "SECRETVALUE".repeat(30) }).error;
  assert.ok(!err.includes("SECRETVALUE"));
});

// ---------- who sees what ----------

test("a specialist sees only their own records; staff and the Super Admin see all", () => {
  const mine = record({ specialistId: "s1" });
  const theirs = record({ id: "f2", specialistId: "s2" });

  assert.equal(svc.canSee(SPEC_A, mine), true);
  assert.equal(svc.canSee(SPEC_A, theirs), false, "another specialist's record is not visible");
  assert.equal(svc.canSee(SPEC_B, theirs), true);
  assert.equal(svc.canSee(SUPER, theirs), true);
  assert.equal(svc.canSee(STAFF, theirs), true);
  assert.equal(svc.canSee(CLIENT, mine), false, "a client never sees a provider record");
  assert.equal(svc.canSee(null, mine), false);
  // A specialist login with no specialist attached sees nothing.
  assert.equal(svc.canSee({ role: "SPECIALIST", specialistId: null }, mine), false);
});

test("only the specialist the record belongs to can edit it", () => {
  const mine = record({ specialistId: "s1" });
  assert.equal(svc.canEdit(SPEC_A, mine), true);
  assert.equal(svc.canEdit(SPEC_B, mine), false);
  // Staff and the Super Admin can read and print, but never rewrite a clinical record.
  assert.equal(svc.canEdit(SUPER, mine), false);
  assert.equal(svc.canEdit(STAFF, mine), false);
  assert.equal(svc.canEdit(CLIENT, mine), false);
  assert.equal(svc.canEdit({ role: "SPECIALIST", specialistId: null }, mine), false);
});

test("the list is scoped in the database query, so another specialist's rows are never fetched", () => {
  assert.deepEqual(svc.scopeFor(SUPER), {});
  assert.deepEqual(svc.scopeFor(STAFF), {});
  assert.deepEqual(svc.scopeFor(SPEC_A), { specialistId: "s1" });
  assert.equal(svc.scopeFor(CLIENT), null, "nobody else may list");
  assert.equal(svc.scopeFor(null), null);

  // The scope survives every filter combination.
  const w = svc.listWhere(SPEC_A, { name: "Otieno", treatment: "Sculptra", from: "2026-12-01", to: "2026-12-31" });
  assert.equal(w.specialistId, "s1");
  assert.equal(svc.listWhere(CLIENT, {}), null);
});

// ---------- the list filters ----------

test("the list filters by name, treatment and date, and ignores empty or malformed ones", () => {
  const none = svc.listWhere(SUPER, {});
  assert.deepEqual(none, {}, "no filters means no conditions");
  assert.deepEqual(svc.listWhere(SUPER, { name: "  ", treatment: "", from: "", to: "" }), {}, "blank filters are ignored");

  const byName = svc.listWhere(SUPER, { name: "Otieno" });
  assert.deepEqual(byName.AND[0].OR, [
    { member: { firstName: { contains: "Otieno" } } },
    { member: { lastName: { contains: "Otieno" } } },
  ], "name searches both parts of the patient's name");

  const byTreatment = svc.listWhere(SUPER, { treatment: "Sculptra" });
  assert.deepEqual(byTreatment.AND[0], { booking: { treatment: { name: { contains: "Sculptra" } } } });

  const byDate = svc.listWhere(SUPER, { from: "2026-12-01", to: "2026-12-05" });
  assert.deepEqual(byDate.AND[0].createdAt.gte, new Date("2026-12-01T00:00:00.000Z"));
  assert.deepEqual(byDate.AND[0].createdAt.lte, new Date("2026-12-05T23:59:59.999Z"), "the end day is included in full");

  // One end of the range on its own.
  assert.ok(svc.listWhere(SUPER, { from: "2026-12-01" }).AND[0].createdAt.gte);
  assert.ok(!("lte" in svc.listWhere(SUPER, { from: "2026-12-01" }).AND[0].createdAt));
  assert.ok(svc.listWhere(SUPER, { to: "2026-12-05" }).AND[0].createdAt.lte);

  // A date that is not a plain YYYY-MM-DD is dropped rather than guessed at.
  for (const bad of ["01/12/2026", "2026-13-01x", "yesterday", "2026-12", null, 12345]) {
    assert.deepEqual(svc.listWhere(SUPER, { from: bad, to: bad }), {}, String(bad));
  }

  // All three together are combined, not replaced.
  const all = svc.listWhere(SUPER, { name: "A", treatment: "B", from: "2026-12-01", to: "2026-12-02" });
  assert.equal(all.AND.length, 3);
});

test("a list row carries no clinical values, only who, when, which treatment and which form", () => {
  const row = svc.listRow({
    id: "f1", formType: "SCULPTRA", createdAt: new Date("2026-12-01T10:00:00Z"),
    data: JSON.stringify({ section1: "CONFIDENTIAL CLINICAL NOTE" }),
    member: { firstName: "Amina", lastName: "Otieno" },
    specialist: { name: "Dr Thorne" },
    booking: { treatment: { name: "Sculptra Aesthetic" } },
  });
  assert.deepEqual(Object.keys(row).sort(), ["date", "formName", "formType", "id", "name", "specialist", "treatment"]);
  assert.equal(row.name, "Amina Otieno");
  assert.equal(row.treatment, "Sculptra Aesthetic");
  assert.equal(row.specialist, "Dr Thorne");
  assert.equal(row.formName, "Sculptra");
  assert.ok(!JSON.stringify(row).includes("CONFIDENTIAL"), "no clinical value reaches the list");

  // Missing relations do not produce "undefined" on the page.
  const sparse = svc.listRow({ id: "f2", formType: "SCULPTRA", createdAt: new Date(), member: {}, booking: {} });
  assert.equal(sparse.name, "Unknown");
  assert.equal(sparse.treatment, "Not recorded");
  assert.equal(sparse.specialist, "Not recorded");
});

test("a saved record is laid out for printing in the order the PDF prints it", () => {
  const out = T.renderSaved("MEDICAL_WEIGHT_LOSS", { clientName: "Amina Otieno", historyReviewed: true, section1: "Weight 70kg" });
  assert.equal(out.name, "Medical weight loss");
  assert.deepEqual(out.groups.map((g) => g.group), [
    "Client and session", "Before treatment", "Treatment record",
    "Treatment mapping / site-specific details", "Response", "Aftercare", "Sign-off",
  ]);
  const byId = Object.fromEntries(out.groups.flatMap((g) => g.fields).map((f) => [f.id, f]));
  assert.equal(byId.clientName.value, "Amina Otieno");
  assert.equal(byId.historyReviewed.value, true);
  assert.equal(byId.consentOnFile.value, false, "an unticked box prints as unticked, not blank");
  assert.equal(byId.section2.value, "", "an unfilled section prints empty, never undefined");
  assert.equal(byId.section1.label, "Weight / BMI / BP / pulse / change since prior visit", "the PDF's own wording");
  assert.equal(T.renderSaved("NOPE", {}), null);
});

// ---------- one per booking per form type ----------

test("one form per booking per type is a database rule, not just a check in code", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const sql = fs.readFileSync(
    path.join(__dirname, "..", "prisma", "migrations", "20261211090000_treatment_forms", "migration.sql"),
    "utf8"
  );
  // Without this index two saves sent at once would both land.
  assert.match(sql, /UNIQUE INDEX `TreatmentForm_bookingId_formType_key`\(`bookingId`, `formType`\)/);
  // The record has to be reachable from the patient and the specialist, and go when the booking does.
  assert.match(sql, /INDEX `TreatmentForm_memberId_idx`/);
  assert.match(sql, /INDEX `TreatmentForm_specialistId_idx`/);
  assert.match(sql, /REFERENCES `Booking`\(`id`\) ON DELETE CASCADE/);
});

test("a duplicate save is reported as already saved, and each refusal has the right status", () => {
  // The service turns the unique-index violation into the message the specialist sees.
  assert.deepEqual(svc.ERRORS.ALREADY_SAVED[0], 409);
  assert.match(svc.ERRORS.ALREADY_SAVED[1], /already saved/i);
  assert.match(svc.ERRORS.ALREADY_SAVED[1], /Open it to make changes/);

  const sent = [];
  const res = { status(c) { sent.push({ status: c }); return this; }, json(b) { sent[sent.length - 1].body = b; return this; } };
  svc.failure(res, { error: "ALREADY_SAVED" });
  assert.equal(sent[0].status, 409);
  assert.equal(sent[0].body.code, "ALREADY_SAVED");

  // Each refusal carries the status that fits it.
  const expected = { BAD_FORM: 400, NOT_FOUND: 404, NO_SPECIALIST: 409, ALREADY_SAVED: 409, FORM_NOT_FOUND: 404, NOT_YOURS: 403 };
  for (const [code, status] of Object.entries(expected)) {
    assert.equal(svc.ERRORS[code][0], status, code);
  }
  // A validation problem passes the field message through rather than a generic one.
  sent.length = 0;
  svc.failure(res, { error: "INVALID", message: "Client name is too long (up to 200 characters)." });
  assert.match(sent[0].body.error, /Client name is too long/);
});
