// Clinic-time helpers for the dashboard. All "today / this week / this month"
// boundaries are computed in America/Chicago, independent of the server's TZ.
const TZ = "America/Chicago";

const fmt = new Intl.DateTimeFormat("en-US", {
  timeZone: TZ, hourCycle: "h23",
  year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

// Wall-clock parts of an instant as seen in Chicago.
function parts(date) {
  const o = {};
  for (const p of fmt.formatToParts(date)) if (p.type !== "literal") o[p.type] = parseInt(p.value, 10);
  return o;
}

// The UTC instant at which the Chicago wall clock reads y-m-d 00:00.
function startOfDay(y, m, d) {
  let guess = Date.UTC(y, m - 1, d);
  for (let i = 0; i < 3; i++) {
    const p = parts(new Date(guess));
    const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const diff = wall - Date.UTC(y, m - 1, d);
    if (diff === 0) break;
    guess -= diff;
  }
  return new Date(guess);
}

// Add whole calendar days in Chicago (DST-safe because we rebuild from y-m-d).
function addDays(y, m, d, n) {
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

function ranges(now = new Date()) {
  const p = parts(now);
  const todayStart = startOfDay(p.year, p.month, p.day);
  const t1 = addDays(p.year, p.month, p.day, 1);
  const todayEnd = startOfDay(t1.y, t1.m, t1.d);

  // Monday-based week.
  const dow = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay(); // 0=Sun
  const sinceMonday = (dow + 6) % 7;
  const wk = addDays(p.year, p.month, p.day, -sinceMonday);
  const weekStart = startOfDay(wk.y, wk.m, wk.d);
  const nx = addDays(wk.y, wk.m, wk.d, 7);
  const weekEnd = startOfDay(nx.y, nx.m, nx.d);
  const lw = addDays(wk.y, wk.m, wk.d, -7);
  const lastWeekStart = startOfDay(lw.y, lw.m, lw.d);

  const monthStart = startOfDay(p.year, p.month, 1);
  const nm = p.month === 12 ? { y: p.year + 1, m: 1 } : { y: p.year, m: p.month + 1 };
  const monthEnd = startOfDay(nm.y, nm.m, 1);

  const days = [];
  for (let i = 0; i < 7; i++) {
    const a = addDays(wk.y, wk.m, wk.d, i);
    const b = addDays(wk.y, wk.m, wk.d, i + 1);
    days.push({ start: startOfDay(a.y, a.m, a.d), end: startOfDay(b.y, b.m, b.d) });
  }

  const iso = `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
  return { now, today: iso, todayStart, todayEnd, weekStart, weekEnd, lastWeekStart, monthStart, monthEnd, days };
}

// UTC bounds of one clinic calendar day, given "YYYY-MM-DD". Returns null if invalid.
function dayBounds(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ""));
  if (!m) return null;
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  const n = addDays(y, mo, d, 1);
  return { start: startOfDay(y, mo, d), end: startOfDay(n.y, n.m, n.d) };
}

// Turns a clinic wall-clock date ("YYYY-MM-DD") and time ("HH:mm") into the UTC
// instant it means in America/Chicago, so daylight saving is handled.
// Returns { date } on success or { error: "format" | "nonexistent" }.
// "nonexistent" is a time skipped by the spring-forward jump (e.g. 02:30 on 2027-03-14).
// A time repeated by the fall-back jump resolves to its first occurrence.
function clinicLocalToUtc(dateStr, timeStr) {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ""));
  const tm = /^(\d{2}):(\d{2})$/.exec(String(timeStr || ""));
  if (!dm || !tm) return { error: "format" };
  const [y, mo, d, h, mi] = [+dm[1], +dm[2], +dm[3], +tm[1], +tm[2]];
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d || h > 23 || mi > 59) {
    return { error: "format" };
  }
  const wanted = Date.UTC(y, mo - 1, d, h, mi);
  const wallOf = (ms) => { const p = parts(new Date(ms)); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute); };
  // Try both possible offsets (CST = 6h, CDT = 5h behind UTC); keep the earliest that round-trips.
  const matches = [6 * 3600e3, 5 * 3600e3].map((off) => wanted + off).filter((ms) => wallOf(ms) === wanted);
  if (!matches.length) return { error: "nonexistent" };
  return { date: new Date(Math.min(...matches)) };
}

// Start of each of the last n Monday-based clinic weeks (oldest first, the current week last), and the end of the
// current week. DST-safe: every boundary is rebuilt from a calendar date.
function weekStarts(now = new Date(), n = 12) {
  const r = ranges(now);
  const p = parts(r.weekStart);
  const starts = [];
  for (let i = n - 1; i >= 0; i--) {
    const a = addDays(p.year, p.month, p.day, -7 * i);
    starts.push(startOfDay(a.y, a.m, a.d));
  }
  return { starts, end: r.weekEnd };
}

// The clinic wall-clock hour (0-23) of an instant.
function clinicHour(date) { return parts(date).hour; }

module.exports = { TZ, ranges, dayBounds, clinicLocalToUtc, weekStarts, clinicHour };
