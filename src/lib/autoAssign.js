// Automatic specialist assignment for a new booking request.
//   1. Candidates: specialists linked to the chosen treatment.
//   2. On duty: the appointment (start to start + treatment duration) fits inside the specialist's
//      working hours for that Central Time weekday.
//   3. Free: no overlapping booking for them (declined and cancelled bookings are ignored).
//   4. Several free: prefer someone other than who did this client's previous procedure of the same
//      treatment (a confirmed or completed booking that started BEFORE the requested time), then fewer
//      bookings that day, then the lowest id.
//   5. Nobody: return null, and the booking stays unassigned and PENDING for staff.
// The booking itself stays PENDING: confirming is still manual.
const prisma = require("./prisma");
const { TZ, dayBounds } = require("./clinicTime");
const { durationMinutes } = require("./bookingActions");

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

// The clinic's standard hours (Central Time), used when a specialist has no hours of their own.
const CLINIC_HOURS = {
  tue: { start: "13:00", end: "19:00" },
  wed: { start: "13:00", end: "19:00" },
  thu: { start: "13:00", end: "19:00" },
  fri: { start: "10:00", end: "18:00" },
};

const toMinutes = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

// What the admin sends: { mon?: {start, end}, ... } with a day left out meaning "not working".
// Returns { hours } or { error }. An empty object is allowed (never automatically assigned).
function validateHours(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { error: "Working hours must be a list of days." };
  const hours = {};
  for (const [day, h] of Object.entries(input)) {
    if (!DAYS.includes(day)) return { error: "Unknown day in the working hours." };
    if (!h || typeof h.start !== "string" || typeof h.end !== "string" || !HHMM.test(h.start) || !HHMM.test(h.end)) {
      return { error: "Each working day needs a start and end time like 13:00." };
    }
    if (toMinutes(h.start) >= toMinutes(h.end)) return { error: "A working day must end after it starts." };
    hours[day] = { start: h.start, end: h.end };
  }
  return { hours };
}

// A specialist's hours from the stored JSON; missing or unreadable means the clinic's standard hours.
function effectiveHours(stored) {
  if (!stored) return CLINIC_HOURS;
  try { const r = validateHours(JSON.parse(stored)); return r.hours || CLINIC_HOURS; } catch (e) { return CLINIC_HOURS; }
}

const wallFmt = new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const dateFmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ });
// Central weekday key and minutes after midnight for an instant.
function clinicWall(date) {
  const o = {};
  for (const p of wallFmt.formatToParts(date)) o[p.type] = p.value;
  return { day: o.weekday.toLowerCase().slice(0, 3), minutes: Number(o.hour) * 60 + Number(o.minute) };
}

// Does the whole appointment fit inside the specialist's hours for that Central weekday?
function onDuty(hours, start, minutes) {
  const w = clinicWall(start);
  const h = hours[w.day];
  if (!h) return false;
  return w.minutes >= toMinutes(h.start) && w.minutes + minutes <= toMinutes(h.end);
}

// Overlap of [aStart, aStart + aMin) and [bStart, bStart + bMin); back-to-back is not an overlap.
const overlaps = (aStart, aMin, bStart, bMin) => aStart < bStart + bMin * 60000 && bStart < aStart + aMin * 60000;

const LIVE = { notIn: ["DECLINED", "CANCELLED"] };

// Returns { specialistId } or { specialistId: null }. Never throws into the booking flow's caller
// (the caller also wraps it); on any doubt the answer is "nobody", which leaves it to staff.
async function pickSpecialist({ treatmentId, memberId, start }) {
  const treatment = await prisma.treatment.findUnique({ where: { id: treatmentId } });
  if (!treatment) return { specialistId: null };
  const minutes = durationMinutes(treatment);
  const startMs = start.getTime();

  // 1. candidates
  const links = await prisma.treatmentSpecialist.findMany({ where: { treatmentId } });
  if (!links.length) return { specialistId: null };
  const specialists = await prisma.specialist.findMany({ where: { id: { in: links.map((l) => l.specialistId) } } });

  // 2. on duty
  let candidates = specialists.filter((s) => onDuty(effectiveHours(s.workingHours), start, minutes));
  if (!candidates.length) return { specialistId: null };

  // 3. free
  const windowMs = 2 * 86400e3;
  const nearby = await prisma.booking.findMany({
    where: { specialistId: { in: candidates.map((c) => c.id) }, status: LIVE, requestedDatetime: { gte: new Date(startMs - windowMs) } },
    include: { treatment: true },
  });
  candidates = candidates.filter((c) => !nearby.some((b) =>
    b.specialistId === c.id && new Date(b.requestedDatetime).getTime() <= startMs + windowMs &&
    overlaps(startMs, minutes, new Date(b.requestedDatetime).getTime(), durationMinutes(b.treatment))));
  if (!candidates.length) return { specialistId: null };
  if (candidates.length === 1) return { specialistId: candidates[0].id };

  // 4a. prefer someone other than who did this client's previous procedure of this treatment.
  // "Previous" means a confirmed or completed booking that STARTS BEFORE the requested time, so an
  // upcoming booking never counts as the previous procedure.
  const history = await prisma.booking.findMany({
    where: { memberId, treatmentId, status: { in: ["CONFIRMED", "COMPLETED"] }, requestedDatetime: { lt: start } },
    orderBy: { requestedDatetime: "desc" },
  });
  const previous = history.length ? history[0].specialistId : null;
  if (previous && candidates.some((c) => c.id !== previous)) candidates = candidates.filter((c) => c.id !== previous);
  if (candidates.length === 1) return { specialistId: candidates[0].id };

  // 4b. fewer bookings that Central day, then the lowest id
  const bounds = dayBounds(dateFmt.format(start));
  const sameDay = await prisma.booking.findMany({
    where: { specialistId: { in: candidates.map((c) => c.id) }, status: LIVE, requestedDatetime: { gte: bounds.start } },
  });
  const load = (id) => sameDay.filter((b) => b.specialistId === id && new Date(b.requestedDatetime) < bounds.end).length;
  candidates.sort((a, b) => load(a.id) - load(b.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { specialistId: candidates[0].id };
}

module.exports = { CLINIC_HOURS, DAYS, validateHours, effectiveHours, onDuty, overlaps, clinicWall, pickSpecialist };
