// Dashboard insight charts: the numbers (pure), the route (roles, no finance), and the SVG drawing (empty states, escaping).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

process.env.JWT_SECRET = "test-secret";
process.env.JWT_EXPIRES_IN = "1h";

const { emptyDb, install } = require("./helpers/fakePrisma");
const db = emptyDb();
install(db);

const express = require("express");
require("express-async-errors");
const jwt = require("jsonwebtoken");
const { weekStarts, TZ } = require("../src/lib/clinicTime");
const { buildCharts } = require("../src/lib/dashboardCharts");

const app = express();
app.use(express.json());
app.use("/api/dashboard", require("../src/routes/dashboard"));
app.use((err, req, res, next) => { res.status(500).json({ error: "Internal server error" }); });

let base, server;
test.before(async () => { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => server.close());
const tok = (sub, role) => jwt.sign({ sub, role }, process.env.JWT_SECRET, { expiresIn: "1h" });
async function get(p, token) {
  const res = await fetch(base + p, { headers: token ? { Authorization: "Bearer " + token } : {} });
  const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch (e) {}
  return { status: res.status, json, text };
}

const at = (s) => new Date(s);
const NOW = at("2026-11-25T18:00:00Z"); // a Wednesday
const weeks = weekStarts(NOW, 12);
const specialists = [{ id: "s1", name: "Amara" }, { id: "s2", name: "Beatrice" }];
const B = (status, requested, created, specialistId) => ({ status, requestedDatetime: at(requested), createdAt: at(created), specialistId });

// ---------- week boundaries ----------

test("weekStarts gives 12 Monday midnights in clinic time, oldest first, across a daylight-saving change", () => {
  assert.equal(weeks.starts.length, 12);
  const wd = new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "long", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  for (const s of weeks.starts) {
    const p = Object.fromEntries(wd.formatToParts(s).map((x) => [x.type, x.value]));
    assert.equal(p.weekday, "Monday");
    assert.equal(p.hour + ":" + p.minute, "00:00");
  }
  for (let i = 1; i < 12; i++) assert.ok(weeks.starts[i] > weeks.starts[i - 1]);
  assert.equal(weeks.end.getTime() - weeks.starts[11].getTime(), 7 * 86400e3, "the current week is a full week");
  // 2026-11-01 is when US clocks go back: the week containing it is 7 days and one hour long.
  const gaps = weeks.starts.slice(1).map((s, i) => (s - weeks.starts[i]) / 3600e3);
  assert.ok(gaps.includes(169), "one week is 169 hours");
});

// ---------- the numbers ----------

test("buildCharts: each chart counts what it should, from hand-checked bookings", () => {
  const bookings = [
    B("CONFIRMED", "2026-11-10T21:00:00Z", "2026-11-01T10:00:00Z", "s1"), // Tue 15:00 CT, booked 9 days ahead
    B("PENDING", "2026-11-10T16:00:00Z", "2026-11-10T15:00:00Z", "s1"),   // Tue 10:00 CT, booked the same day
    B("COMPLETED", "2026-11-17T20:00:00Z", "2026-10-01T10:00:00Z", "s2"), // Tue 14:00 CT, booked 47 days ahead
    B("DECLINED", "2026-11-11T20:00:00Z", "2026-11-05T10:00:00Z", "s1"),
    B("CANCELLED", "2026-11-12T20:00:00Z", "2026-11-05T10:00:00Z", "s1"),
    B("CONFIRMED", "2026-11-24T22:00:00Z", "2026-11-22T10:00:00Z", null),  // Tue 16:00 CT, no specialist yet
    B("CONFIRMED", "2026-08-01T20:00:00Z", "2026-07-01T10:00:00Z", "s1"),  // outside the 12 weeks
  ];
  const c = buildCharts({ bookings, specialists, weeks });

  assert.equal(c.weeks, 12);
  assert.deepEqual(c.bar.rows, [{ label: "Amara", count: 2 }, { label: "Beatrice", count: 1 }, { label: "Not assigned yet", count: 1 }]);
  assert.equal(c.bar.total, 4, "declined and cancelled are not counted, nor is the old booking");

  const byWeek = Object.fromEntries(c.line.points.map((p) => [p.weekStart, p.count]));
  assert.equal(c.line.points.length, 12);
  assert.equal(byWeek["2026-11-09"], 2);
  assert.equal(byWeek["2026-11-16"], 1);
  assert.equal(byWeek["2026-11-23"], 1);
  assert.equal(c.line.points.reduce((s, p) => s + p.count, 0), 4);
  assert.equal(c.line.points[11].weekStart, "2026-11-23");

  assert.deepEqual(c.pie.rows, [
    { status: "PENDING", count: 1 }, { status: "CONFIRMED", count: 2 }, { status: "COMPLETED", count: 1 },
    { status: "DECLINED", count: 1 }, { status: "CANCELLED", count: 1 },
  ]);
  assert.equal(c.pie.total, 6);

  const hours = Object.fromEntries(c.hourHistogram.bins.map((b) => [b.hour, b.count]));
  assert.equal(c.hourHistogram.bins[0].hour, 9);
  assert.equal(c.hourHistogram.bins[c.hourHistogram.bins.length - 1].hour, 18);
  assert.deepEqual([hours[10], hours[14], hours[15], hours[16]], [1, 1, 1, 1], "clinic time, not UTC");
  assert.equal(c.hourHistogram.bins.reduce((s, b) => s + b.count, 0), 4);
  assert.equal(c.hourHistogram.bins.find((b) => b.hour === 10).label, "10 AM");
  assert.equal(c.hourHistogram.bins.find((b) => b.hour === 14).label, "2 PM");

  assert.deepEqual(c.leadHistogram.bins.map((b) => b.label), ["0-1", "2-3", "4-5", "6-7", "8-9", "10-11", "12-13", "14+"]);
  assert.deepEqual(c.leadHistogram.bins.map((b) => b.count), [1, 1, 0, 0, 1, 0, 0, 1]);
});

test("buildCharts with no bookings: zero totals and empty lists, nothing invented", () => {
  const c = buildCharts({ bookings: [], specialists, weeks });
  assert.equal(c.bar.total, 0); assert.deepEqual(c.bar.rows, []);
  assert.equal(c.line.total, 0); assert.ok(c.line.points.every((p) => p.count === 0));
  assert.equal(c.pie.total, 0); assert.deepEqual(c.pie.rows, []);
  assert.deepEqual(c.hourHistogram.bins, []);
  assert.deepEqual(c.leadHistogram.bins, []);
});

test("buildCharts: more than eight specialists are folded into Others, so no booking is dropped", () => {
  const many = Array.from({ length: 10 }, (_, i) => ({ id: "p" + i, name: "Spec " + String.fromCharCode(65 + i) }));
  const bookings = many.flatMap((s, i) => Array.from({ length: 10 - i }, () => B("CONFIRMED", "2026-11-10T21:00:00Z", "2026-11-09T10:00:00Z", s.id)));
  const c = buildCharts({ bookings, specialists: many, weeks });
  assert.equal(c.bar.rows.length, 8);
  assert.equal(c.bar.rows[7].label, "Others");
  assert.equal(c.bar.rows.reduce((s, r) => s + r.count, 0), bookings.length);
});

// ---------- the route ----------

test("GET /api/dashboard/charts: Super Admin and Staff get the same counts, and no finance or personal data anywhere", async () => {
  for (const k of Object.keys(db)) db[k].length = 0;
  db.specialist.push({ id: "s1", name: "Amara", email: "amara@example.test" });
  db.booking.push({ id: "b1", status: "CONFIRMED", requestedDatetime: new Date(Date.now() - 86400e3), createdAt: new Date(Date.now() - 5 * 86400e3), specialistId: "s1", guestName: "Private Person", guestEmail: "private@example.test", notes: "allergic to nuts", treatmentId: "t1" });
  db.booking.push({ id: "b2", status: "PENDING", requestedDatetime: new Date(Date.now() - 2 * 86400e3), createdAt: new Date(Date.now() - 3 * 86400e3), specialistId: null, guestName: "Other", notes: "secret note" });

  const sup = await get("/api/dashboard/charts", tok("a1", "SUPER_ADMIN"));
  const staff = await get("/api/dashboard/charts", tok("s1", "STAFF"));
  assert.equal(sup.status, 200);
  assert.equal(staff.status, 200);
  assert.deepEqual(staff.json, sup.json, "identical for both roles");
  assert.equal(sup.json.pie.total, 2);
  assert.equal(sup.json.bar.total, 2);
  for (const bad of ["Private Person", "private@example.test", "allergic", "secret note", "amara@example.test", "revenue", "price", "cost", "payment", "cents", "amountUsd"]) {
    assert.ok(!sup.text.includes(bad), "response must not contain " + bad);
  }
});

test("GET /api/dashboard/charts: no login is 401, a client or specialist login is 403", async () => {
  assert.equal((await get("/api/dashboard/charts")).status, 401);
  assert.equal((await get("/api/dashboard/charts", tok("c1", "CLIENT"))).status, 403);
  assert.equal((await get("/api/dashboard/charts", tok("sp1", "SPECIALIST"))).status, 403);
});

// ---------- the drawing ----------

function loadRenderer() {
  const win = {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../public/admin/dashboard-charts.js"), "utf8"), { window: win });
  return win.DashboardCharts;
}

test("the page draws five SVG charts from real data, with a description on each and nothing loaded from outside", () => {
  const C = loadRenderer();
  const data = buildCharts({
    bookings: [B("CONFIRMED", "2026-11-10T21:00:00Z", "2026-11-01T10:00:00Z", "s1"), B("PENDING", "2026-11-17T20:00:00Z", "2026-11-16T10:00:00Z", "s2")],
    specialists, weeks,
  });
  const html = C.render(data);
  assert.equal((html.match(/<svg /g) || []).length, 5);
  assert.equal((html.match(/role="img"/g) || []).length, 5);
  assert.equal((html.match(/aria-label="/g) || []).length, 5);
  assert.ok(!/https?:\/\//.test(html), "no external addresses");
  assert.ok(!/<script|<img|onerror/i.test(html));
  assert.match(html, /Bar chart of bookings per specialist: Amara 1, Beatrice 1/);
  assert.match(html, /Pie chart of booking status/);
});

test("every chart has an empty state when there is no data", () => {
  const C = loadRenderer();
  const html = C.render(buildCharts({ bookings: [], specialists, weeks }));
  assert.equal((html.match(/<svg /g) || []).length, 0);
  assert.equal((html.match(/No bookings in this period yet/g) || []).length, 5);
});

test("names and labels are escaped, and a pie with one status draws a full circle", () => {
  const C = loadRenderer();
  const evil = [{ id: "x", name: '<img src=x onerror=alert(1)>"' }];
  const data = buildCharts({ bookings: [B("CONFIRMED", "2026-11-10T21:00:00Z", "2026-11-01T10:00:00Z", "x")], specialists: evil, weeks });
  const html = C.render(data);
  assert.ok(!html.includes("<img src=x"), "raw markup from a name must not appear");
  assert.ok(html.includes("&lt;img"));
  assert.match(html, /<circle cx="90" cy="90" r="80"/);
});
