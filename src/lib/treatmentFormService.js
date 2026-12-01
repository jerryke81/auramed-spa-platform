// Saving, editing, listing and reading provider treatment records.
//
// Who may do what (the pure rules are in canSee/canEdit, so they are tested without a database):
//   SUPER_ADMIN, STAFF  see every record and may save a new one on a booking.
//   SPECIALIST          sees only its OWN records, and may edit only its own.
//   A record is tied to the booking's assigned specialist, so a booking with nobody assigned
//   cannot carry one yet.
//
// The list never contains clinical values: only the patient's name, the date, the treatment,
// the specialist and which form it is. Values come back from one endpoint, byId, alone.
const prisma = require("./prisma");
const { isFormType, parseFormData, renderSaved, getForm } = require("./treatmentForms");

const STAFF_ROLES = ["SUPER_ADMIN", "STAFF"];

// actor: { role, adminUserId, specialistId }  specialistId is set only for a SPECIALIST.
function isStaff(actor) {
  return !!actor && STAFF_ROLES.includes(actor.role);
}

// Can this actor see this record? Staff and the Super Admin see all; a specialist sees its own.
function canSee(actor, form) {
  if (!actor || !form) return false;
  if (isStaff(actor)) return true;
  if (actor.role === "SPECIALIST") return !!actor.specialistId && form.specialistId === actor.specialistId;
  return false;
}

// Only the specialist the record belongs to may change it. Staff and the Super Admin can read
// and print, but never rewrite someone's clinical record.
function canEdit(actor, form) {
  if (!actor || !form) return false;
  return actor.role === "SPECIALIST" && !!actor.specialistId && form.specialistId === actor.specialistId;
}

// The database filter for a list request, so a specialist can never be shown another's records.
function scopeFor(actor) {
  if (isStaff(actor)) return {};
  if (actor && actor.role === "SPECIALIST" && actor.specialistId) return { specialistId: actor.specialistId };
  return null; // nobody else may list
}

// Turns the filter boxes on the admin page into a Prisma where clause.
// name searches the patient, treatment searches the treatment name, and the two dates are
// inclusive days read as whole days.
function listWhere(actor, query = {}) {
  const scope = scopeFor(actor);
  if (scope === null) return null;
  const where = { ...scope };
  const and = [];

  const name = typeof query.name === "string" ? query.name.trim() : "";
  if (name) {
    and.push({
      OR: [
        { member: { firstName: { contains: name } } },
        { member: { lastName: { contains: name } } },
      ],
    });
  }
  const treatment = typeof query.treatment === "string" ? query.treatment.trim() : "";
  if (treatment) and.push({ booking: { treatment: { name: { contains: treatment } } } });

  const range = {};
  const from = dayStart(query.from);
  const to = dayEnd(query.to);
  if (from) range.gte = from;
  if (to) range.lte = to;
  if (range.gte || range.lte) and.push({ createdAt: range });

  if (and.length) where.AND = and;
  return where;
}

function dayStart(v) {
  const d = parseDay(v);
  return d ? new Date(`${d}T00:00:00.000Z`) : null;
}
function dayEnd(v) {
  const d = parseDay(v);
  return d ? new Date(`${d}T23:59:59.999Z`) : null;
}
function parseDay(v) {
  const s = typeof v === "string" ? v.trim() : "";
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

// One row of the list. No clinical values: see the note at the top.
function listRow(f) {
  const m = f.member || {};
  const b = f.booking || {};
  const form = getForm(f.formType);
  return {
    id: f.id,
    name: `${m.firstName || ""} ${m.lastName || ""}`.trim() || "Unknown",
    date: f.createdAt,
    treatment: (b.treatment && b.treatment.name) || "Not recorded",
    specialist: (f.specialist && f.specialist.name) || "Not recorded",
    formName: form ? form.name : f.formType,
    formType: f.formType,
  };
}

const ERRORS = {
  BAD_FORM: [400, "Please choose one of the treatment forms."],
  NOT_FOUND: [404, "We could not find that booking."],
  NO_SPECIALIST: [409, "Assign a specialist to this booking before saving a treatment form."],
  ALREADY_SAVED: [409, "A form of this type is already saved for this booking. Open it to make changes."],
  FORM_NOT_FOUND: [404, "We could not find that treatment form."],
  NOT_YOURS: [403, "Only the specialist this record belongs to can change it."],
};

// ---- save ----

// Creates the record. The unique index on (bookingId, formType) is what actually guarantees
// one per booking per type, so a repeat save loses the race rather than making a second row.
async function saveForm(bookingId, formType, body, actor) {
  if (!isFormType(formType)) return { error: "BAD_FORM" };
  const parsed = parseFormData(formType, body);
  if (parsed.error) return { error: "INVALID", message: parsed.error };

  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    select: { id: true, memberId: true, specialistId: true },
  });
  if (!booking) return { error: "NOT_FOUND" };
  if (!booking.specialistId) return { error: "NO_SPECIALIST" };
  // A specialist may only write on their own bookings.
  if (actor.role === "SPECIALIST" && booking.specialistId !== actor.specialistId) return { error: "NOT_FOUND" };

  try {
    const created = await prisma.treatmentForm.create({
      data: {
        bookingId: booking.id,
        memberId: booking.memberId,
        specialistId: booking.specialistId,
        formType,
        data: JSON.stringify(parsed.data),
        createdById: actor.adminUserId || null,
      },
    });
    return { form: created };
  } catch (err) {
    if (err && err.code === "P2002") return { error: "ALREADY_SAVED" };
    throw err;
  }
}

// ---- edit ----

async function updateForm(id, body, actor) {
  const existing = await prisma.treatmentForm.findUnique({ where: { id } });
  if (!existing) return { error: "FORM_NOT_FOUND" };
  // Someone who cannot even see it is told it does not exist, not that it is not theirs.
  if (!canSee(actor, existing)) return { error: "FORM_NOT_FOUND" };
  if (!canEdit(actor, existing)) return { error: "NOT_YOURS" };
  const parsed = parseFormData(existing.formType, body);
  if (parsed.error) return { error: "INVALID", message: parsed.error };
  const form = await prisma.treatmentForm.update({
    where: { id: existing.id },
    data: { data: JSON.stringify(parsed.data) },
  });
  return { form };
}

// ---- read ----

async function listForms(actor, query) {
  const where = listWhere(actor, query);
  if (where === null) return null;
  const rows = await prisma.treatmentForm.findMany({
    where,
    include: {
      member: { select: { firstName: true, lastName: true } },
      specialist: { select: { name: true } },
      booking: { select: { treatment: { select: { name: true } } } },
    },
    orderBy: { createdAt: "desc" },
    take: 500,
  });
  return rows.map(listRow);
}

// The whole record, for the print page. Clinical values are in here, so the caller must have
// checked canSee first; this returns null when they may not.
async function getById(id, actor) {
  const row = await prisma.treatmentForm.findUnique({
    where: { id },
    include: {
      member: { select: { id: true, firstName: true, lastName: true, mobile: true, email: true, dob: true } },
      specialist: { select: { name: true } },
      booking: { select: { id: true, requestedDatetime: true, treatment: { select: { name: true } } } },
    },
  });
  if (!row) return null;
  if (!canSee(actor, row)) return null;

  let values = {};
  try { values = JSON.parse(row.data || "{}"); } catch (e) { values = {}; }
  const m = row.member || {};
  return {
    id: row.id,
    patient: {
      name: `${m.firstName || ""} ${m.lastName || ""}`.trim(),
      phone: m.mobile || "",
      email: m.email || "",
      dob: m.dob || null,
    },
    specialist: (row.specialist && row.specialist.name) || "Not recorded",
    treatment: (row.booking && row.booking.treatment && row.booking.treatment.name) || "Not recorded",
    appointmentAt: row.booking ? row.booking.requestedDatetime : null,
    savedAt: row.createdAt,
    updatedAt: row.updatedAt,
    canEdit: canEdit(actor, row),
    form: renderSaved(row.formType, values),
  };
}

// Which forms are already saved for a booking, so the picker can mark them.
async function savedTypesFor(bookingId, actor) {
  const scope = scopeFor(actor);
  if (scope === null) return [];
  const rows = await prisma.treatmentForm.findMany({
    where: { bookingId, ...scope },
    select: { id: true, formType: true, specialistId: true },
  });
  return rows.map((r) => ({ id: r.id, formType: r.formType, canEdit: canEdit(actor, r) }));
}

function failure(res, r) {
  const [status, message] = ERRORS[r.error] || [400, r.message || "That did not work."];
  return res.status(status).json({ error: r.error === "INVALID" ? r.message : message, code: r.error });
}

module.exports = {
  canSee, canEdit, scopeFor, listWhere, listRow, isStaff,
  saveForm, updateForm, listForms, getById, savedTypesFor, failure, ERRORS,
};
