// Numbers for the five dashboard charts. Pure: the route loads the bookings and passes them in.
// Window: the last 12 clinic weeks (Monday to Sunday, America/Chicago) including the current one, by appointment time.
// Only counts and specialist names leave this file. No money, no client data, nothing from a contract or a booking note.
const { TZ, clinicHour } = require("./clinicTime");

const DECIDED_OUT = new Set(["DECLINED", "CANCELLED"]); // not real demand: left out of every chart except the status split
const STATUS_ORDER = ["PENDING", "CONFIRMED", "COMPLETED", "DECLINED", "CANCELLED"];
const DAY_MS = 86400e3;
const LEAD_BIN_DAYS = 2;   // histogram bins are 2 days wide: 0-1, 2-3 ... 12-13, then 14 or more
const LEAD_BINS = 7;
const MAX_BAR_ROWS = 8;

const dateFmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });

function hourLabel(h) {
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12} ${h < 12 ? "AM" : "PM"}`;
}

// bookings: [{ status, requestedDatetime, createdAt, specialistId }]
// specialists: [{ id, name }]
// weeks: { starts: Date[], end: Date } from clinicTime.weekStarts
function buildCharts({ bookings, specialists, weeks }) {
  const lo = weeks.starts[0].getTime();
  const hi = weeks.end.getTime();
  const inWindow = bookings.filter((b) => {
    const t = new Date(b.requestedDatetime).getTime();
    return t >= lo && t < hi;
  });
  const live = inWindow.filter((b) => !DECIDED_OUT.has(b.status));

  // Bar: bookings per specialist.
  const names = new Map(specialists.map((s) => [s.id, s.name]));
  const perSpecialist = new Map();
  for (const b of live) {
    const label = b.specialistId && names.has(b.specialistId) ? names.get(b.specialistId) : "Not assigned yet";
    perSpecialist.set(label, (perSpecialist.get(label) || 0) + 1);
  }
  let barRows = [...perSpecialist.entries()].map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  if (barRows.length > MAX_BAR_ROWS) {
    const rest = barRows.slice(MAX_BAR_ROWS - 1).reduce((s, r) => s + r.count, 0);
    barRows = [...barRows.slice(0, MAX_BAR_ROWS - 1), { label: "Others", count: rest }];
  }

  // Line: bookings per week, oldest first.
  const weekCounts = weeks.starts.map((start, i) => {
    const from = start.getTime();
    const to = i + 1 < weeks.starts.length ? weeks.starts[i + 1].getTime() : hi;
    const count = live.filter((b) => { const t = new Date(b.requestedDatetime).getTime(); return t >= from && t < to; }).length;
    return { weekStart: dateFmt.format(start), count };
  });

  // Pie: status split of every booking in the window.
  const byStatus = new Map();
  for (const b of inWindow) byStatus.set(b.status, (byStatus.get(b.status) || 0) + 1);
  const pieRows = [...STATUS_ORDER, ...[...byStatus.keys()].filter((s) => !STATUS_ORDER.includes(s))]
    .filter((s) => byStatus.get(s)).map((status) => ({ status, count: byStatus.get(status) }));

  // Histogram 1: appointments by start hour, clinic time.
  const hourCounts = new Map();
  for (const b of live) { const h = clinicHour(new Date(b.requestedDatetime)); hourCounts.set(h, (hourCounts.get(h) || 0) + 1); }
  let hourBins = [];
  if (live.length) {
    const hs = [...hourCounts.keys()];
    const from = Math.min(9, ...hs), to = Math.max(18, ...hs);
    for (let h = from; h <= to; h++) hourBins.push({ hour: h, label: hourLabel(h), count: hourCounts.get(h) || 0 });
  }

  // Histogram 2: how many days ahead the request was made (appointment time minus the time the request was sent).
  let leadBins = [];
  if (live.length) {
    const counts = new Array(LEAD_BINS + 1).fill(0);
    for (const b of live) {
      const days = Math.max(0, Math.floor((new Date(b.requestedDatetime) - new Date(b.createdAt)) / DAY_MS));
      counts[Math.min(LEAD_BINS, Math.floor(days / LEAD_BIN_DAYS))] += 1;
    }
    leadBins = counts.map((count, i) => ({
      label: i === LEAD_BINS ? `${LEAD_BINS * LEAD_BIN_DAYS}+` : `${i * LEAD_BIN_DAYS}-${i * LEAD_BIN_DAYS + LEAD_BIN_DAYS - 1}`,
      count,
    }));
  }

  return {
    timeZone: TZ,
    weeks: weeks.starts.length,
    from: dateFmt.format(weeks.starts[0]),
    to: dateFmt.format(new Date(hi - 1)),
    bar: { title: "Bookings per specialist", total: live.length, rows: barRows },
    line: { title: "Bookings per week", total: live.length, points: weekCounts },
    pie: { title: "Booking status", total: inWindow.length, rows: pieRows },
    hourHistogram: { title: "Appointments by start time", total: live.length, bins: hourBins },
    leadHistogram: { title: "How far ahead clients book", unit: "days", total: live.length, bins: leadBins },
  };
}

module.exports = { buildCharts };
