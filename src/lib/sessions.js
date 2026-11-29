// Sessions: every booked and completed session in the last 12 months.
// Used by the admin Sessions panel (Super Admin, Staff: all sessions) and by the
// specialist portal (scope { specialistId }: only their own). Responses are built
// here from whitelists; a raw booking row, specialist email or payment is never returned.
const prisma = require("./prisma");
const { addMonths } = require("./membership");
const { formStatuses } = require("./questionnaire");

const SESSION_STATUSES = ["UPCOMING", "COMPLETED", "PENDING", "DECLINED", "CANCELLED"];

// Upcoming = confirmed and not yet marked done. (A confirmed session whose time has
// passed stays Upcoming until someone marks it complete; `overdue` flags it.)
function sessionStatus(b) {
  if (b.status === "CONFIRMED") return "UPCOMING";
  return SESSION_STATUSES.includes(b.status) ? b.status : "PENDING";
}

const clientNameOf = (b) => (b.member ? `${b.member.firstName} ${b.member.lastName}`.trim() : b.guestName || "");
const clientEmailOf = (b) => (b.member ? b.member.email : b.guestEmail || "");
const clientPhoneOf = (b) => (b.member ? b.member.mobile : b.guestPhone || "");

function treatmentView(t) {
  return t ? { id: t.id, name: t.name, durationValue: t.durationValue, durationUnit: t.durationUnit } : null;
}

function sessionRow(b, now = new Date(), formStatus = null) {
  const status = sessionStatus(b);
  return {
    id: b.id,
    clientName: clientNameOf(b),
    clientEmail: clientEmailOf(b),
    treatment: b.treatment ? b.treatment.name : null,
    specialist: b.specialist ? b.specialist.name : null,
    status,
    overdue: status === "UPCOMING" && new Date(b.requestedDatetime) <= now,
    requestedDatetime: b.requestedDatetime,
    bookedAt: b.createdAt,
    doneAt: b.completedAt || null,
    formStatus, // COMPLETED | PENDING | null. Status only: answers are never in a session list or detail.
  };
}

// formStatus shows whether the pre-treatment questionnaire is answered; the answers themselves are never here.
function sessionDetail(b, now = new Date(), formStatus = null) {
  return {
    ...sessionRow(b, now, formStatus),
    clientPhone: clientPhoneOf(b),
    treatmentDetail: treatmentView(b.treatment),
    customerNotes: b.notes || null,
    completionNotes: b.completionNotes || null,
    rescheduleCount: b.rescheduleCount || 0,
    originalDatetime: b.originalDatetime || null,
  };
}

const include = { treatment: true, specialist: true, member: { select: { firstName: true, lastName: true, email: true, mobile: true } } };

// opts: { specialistId (forced scope), q, clientName, clientEmail, specialist (id), status, page, pageSize }
async function listSessions(opts = {}, now = new Date()) {
  const since = addMonths(now, -12);
  const where = { requestedDatetime: { gte: since } };
  const specialistId = opts.scope && opts.scope.specialistId ? opts.scope.specialistId : opts.specialist;
  if (specialistId) where.specialistId = specialistId;
  const rows = await prisma.booking.findMany({ where, include, orderBy: { requestedDatetime: "desc" } });

  const has = (hay, needle) => String(hay || "").toLowerCase().includes(String(needle).toLowerCase());
  const q = opts.q && String(opts.q).trim();
  const status = SESSION_STATUSES.includes(opts.status) ? opts.status : null;
  let items = rows.filter((b) => {
    if (opts.hideCancelled && b.status === "CANCELLED") return false; // Staff and specialists: a cancelled appointment is gone from their views
    if (status && sessionStatus(b) !== status) return false;
    if (opts.clientName && !has(clientNameOf(b), opts.clientName)) return false;
    if (opts.clientEmail && !has(clientEmailOf(b), opts.clientEmail)) return false;
    if (q && ![clientNameOf(b), clientEmailOf(b), b.treatment && b.treatment.name, b.specialist && b.specialist.name].some((v) => has(v, q))) return false;
    return true;
  });

  const pageSize = Math.min(Math.max(parseInt(opts.pageSize, 10) || 20, 1), 100);
  const total = items.length;
  const pages = Math.max(Math.ceil(total / pageSize), 1);
  const page = Math.min(Math.max(parseInt(opts.page, 10) || 1, 1), pages);
  items = items.slice((page - 1) * pageSize, page * pageSize);
  const forms = await formStatuses(items);
  return { items: items.map((b) => sessionRow(b, now, forms.get(b.id) || null)), page, pageSize, total, pages };
}

// scope: { specialistId } limits to one specialist's bookings (reported as not found otherwise).
async function getSession(id, scope = {}, now = new Date()) {
  const b = await prisma.booking.findFirst({ where: { id, ...scope }, include });
  if (!b) return null;
  const forms = await formStatuses([b]);
  return sessionDetail(b, now, forms.get(b.id) || null);
}

module.exports = {
  SESSION_STATUSES, sessionStatus, sessionRow, sessionDetail, listSessions, getSession,
  clientNameOf, clientEmailOf, clientPhoneOf, treatmentView, include: include,
};
