const express = require("express");
const prisma = require("../lib/prisma");
const { requireAuth, requireRole } = require("../middleware/auth");
const { TZ, ranges, weekStarts } = require("../lib/clinicTime");
const { buildCharts } = require("../lib/dashboardCharts");
const { netCents } = require("../lib/paymentRules");

const router = express.Router();

const LIVE = { notIn: ["DECLINED", "CANCELLED"] }; // bookings that still count as real demand
const PAID_LIKE = ["PAID", "PARTIALLY_REFUNDED", "REFUNDED"]; // money was taken; refunds are taken off below

// Whole-dollar money stays in integer cents until the very end.
const cents = (usd) => Math.round((Number(usd) || 0) * 100);
// What was kept from a payment: the amount less anything refunded (older rows have no amountCents).
const net = netCents;

function trend(thisWeek, lastWeek) {
  if (!lastWeek) return null; // never show a percentage when the previous period is 0
  const pct = Math.round(((thisWeek - lastWeek) / lastWeek) * 100);
  return { pct, dir: pct > 0 ? "up" : pct < 0 ? "down" : "flat" };
}

function clientName(b) {
  if (b.member) return `${b.member.firstName} ${b.member.lastName}`.trim();
  return b.guestName || "Guest";
}

// "Grace Muthoni" -> "Grace M." (reviews are shown by first name and initial only)
function shortName(full) {
  const bits = String(full || "").trim().split(/\s+/);
  if (bits.length < 2) return bits[0] || "Guest";
  return `${bits[0]} ${bits[bits.length - 1][0].toUpperCase()}.`;
}

function durationMs(t) {
  const mult = { MINUTES: 60e3, HOURS: 3600e3, DAYS: 86400e3 }[t.durationUnit] || 60e3;
  return (t.durationValue || 0) * mult;
}

// GET /api/dashboard — read-only overview for the admin dashboard.
// Super Admin and Staff. Everything is whitelisted field by field; Staff never
// receive payment or revenue data, and member rows are reduced to a display name.
router.get("/", requireAuth, requireRole("SUPER_ADMIN", "STAFF"), async (req, res) => {
  const isSuper = req.user.role === "SUPER_ADMIN";
  const r = ranges(new Date());
  const memberName = { select: { firstName: true, lastName: true } };
  const inWeek = (from, to) => ({ gte: from, lt: to });
  const thisWeek = inWeek(r.weekStart, r.weekEnd);
  const lastWeek = inWeek(r.lastWeekStart, r.weekStart);

  const [
    pendingCount, confirmedUpcoming, totalMembers, newMembersThis,
    createdThis, confirmedThis, confirmedLast,
    todayBookings, recent, monthBookings, specialists, reviewAgg, reviewRows,
    remindersWeek, remindersPrev, weekBookings,
  ] = await Promise.all([
    prisma.booking.count({ where: { status: "PENDING" } }),
    prisma.booking.count({ where: { status: "CONFIRMED", requestedDatetime: { gte: r.now } } }),
    prisma.member.count(), // total registered members, same as the Members page
    prisma.member.count({ where: { createdAt: thisWeek } }),
    prisma.booking.count({ where: { createdAt: thisWeek } }),
    prisma.booking.count({ where: { status: { in: ["CONFIRMED", "COMPLETED"] }, confirmedAt: thisWeek } }),
    prisma.booking.count({ where: { status: { in: ["CONFIRMED", "COMPLETED"] }, confirmedAt: lastWeek } }),
    prisma.booking.findMany({
      where: { requestedDatetime: { gte: r.todayStart, lt: r.todayEnd }, status: LIVE },
      select: {
        id: true, status: true, requestedDatetime: true, guestName: true, specialistId: true,
        member: memberName, treatment: { select: { name: true, durationValue: true, durationUnit: true } },
      },
      orderBy: { requestedDatetime: "asc" },
    }),
    prisma.booking.findMany({
      orderBy: { createdAt: "desc" }, take: 5,
      select: {
        id: true, status: true, requestedDatetime: true, guestName: true,
        member: memberName,
        treatment: { select: { name: true, costUsd: true } },
        specialist: { select: { name: true } },
      },
    }),
    prisma.booking.findMany({
      where: { requestedDatetime: { gte: r.monthStart, lt: r.monthEnd }, status: LIVE },
      select: { treatment: { select: { id: true, name: true } } },
    }),
    prisma.specialist.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.review.aggregate({
      where: { isPublished: true, rating: { not: null } }, _avg: { rating: true }, _count: { rating: true },
    }),
    prisma.review.findMany({
      where: { isPublished: true, rating: { not: null } },
      orderBy: { submittedAt: "desc" }, take: 3,
      select: {
        rating: true, comment: true, submittedAt: true,
        booking: { select: { guestName: true, member: memberName } },
      },
    }),
    prisma.emailLog.count({ where: { type: "REMINDER", status: "SENT", createdAt: { gte: new Date(r.now.getTime() - 7 * 86400e3) } } }),
    prisma.emailLog.count({
      where: {
        type: "REMINDER", status: "SENT",
        createdAt: { gte: new Date(r.now.getTime() - 14 * 86400e3), lt: new Date(r.now.getTime() - 7 * 86400e3) },
      },
    }),
    prisma.booking.findMany({
      where: { requestedDatetime: { gte: r.lastWeekStart, lt: r.weekEnd }, status: LIVE },
      select: { requestedDatetime: true },
    }),
  ]);

  const todaySchedule = todayBookings.filter((b) => b.status === "CONFIRMED");

  // Popular treatments, this month, top 6.
  const tally = new Map();
  for (const b of monthBookings) {
    const t = tally.get(b.treatment.id) || { name: b.treatment.name, count: 0 };
    t.count += 1;
    tally.set(b.treatment.id, t);
  }
  const popularTreatments = [...tally.values()]
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 6);

  // Staff today: count of today's live bookings, in session if a confirmed one is running now.
  const nowMs = r.now.getTime();
  const staffToday = specialists.map((s) => {
    const mine = todayBookings.filter((b) => b.specialistId === s.id);
    const inSession = mine.some((b) => {
      if (b.status !== "CONFIRMED") return false;
      const start = b.requestedDatetime.getTime();
      return nowMs >= start && nowMs < start + durationMs(b.treatment);
    });
    return { name: s.name, bookingsToday: mine.length, inSession };
  });

  const stats = {
    // Pending: a neutral "N new this week" chip, only when N > 0 (no percentage).
    pending: { value: pendingCount, newThisWeek: createdThis },
    // Confirmed: a percentage only when both this week and last week have data.
    confirmed: { value: confirmedUpcoming, trend: confirmedThis > 0 ? trend(confirmedThis, confirmedLast) : null },
    // Members: "N this week" for new sign-ups, only when N > 0.
    members: { value: totalMembers, newThisWeek: newMembersThis },
  };

  const out = {
    timeZone: TZ,
    today: r.today,
    badges: { schedule: todaySchedule.length, queue: pendingCount },
    stats,
    todaySchedule: todaySchedule.map((b) => ({
      id: b.id, time: b.requestedDatetime, client: clientName(b), treatment: b.treatment.name, status: b.status,
    })),
    recentBookings: recent.map((b) => ({
      id: b.id, client: clientName(b), treatment: b.treatment.name, when: b.requestedDatetime,
      specialist: b.specialist ? b.specialist.name : null, priceUsd: b.treatment.costUsd, status: b.status,
    })),
    popularTreatments,
    staffToday,
    reviews: {
      average: reviewAgg._avg.rating === null ? null : Math.round(reviewAgg._avg.rating * 10) / 10,
      count: reviewAgg._count.rating,
      items: reviewRows.map((v) => ({
        rating: v.rating, comment: v.comment || "", submittedAt: v.submittedAt,
        author: shortName(v.booking.member ? `${v.booking.member.firstName} ${v.booking.member.lastName}` : v.booking.guestName),
      })),
    },
  };

  if (isSuper) {
    // Revenue is bucketed by Payment.createdAt for PAID payments because Payment has no paid-at
    // date yet. When PayPal checkout is built, add a paidAt column and switch to it here.
    const [paidThisWeek, paidLastWeek, pendingPayments] = await Promise.all([
      prisma.payment.findMany({ where: { status: { in: PAID_LIKE }, createdAt: thisWeek }, select: { amountUsd: true, amountCents: true, refundedCents: true, createdAt: true } }),
      prisma.payment.findMany({ where: { status: { in: PAID_LIKE }, createdAt: lastWeek }, select: { amountUsd: true, amountCents: true, refundedCents: true } }),
      prisma.payment.findMany({ where: { status: "PENDING", kind: null }, select: { amountUsd: true, createdAt: true } }),
    ]);
    const dayCents = r.days.map((d) =>
      paidThisWeek.filter((p) => p.createdAt >= d.start && p.createdAt < d.end).reduce((s, p) => s + net(p), 0));
    const total = dayCents.reduce((s, c) => s + c, 0);
    const last = paidLastWeek.reduce((s, p) => s + net(p), 0);
    const pendThis = pendingPayments.filter((p) => p.createdAt >= r.weekStart && p.createdAt < r.weekEnd).reduce((s, p) => s + cents(p.amountUsd), 0);
    const pendLast = pendingPayments.filter((p) => p.createdAt >= r.lastWeekStart && p.createdAt < r.weekStart).reduce((s, p) => s + cents(p.amountUsd), 0);
    stats.paymentsPending = {
      cents: pendingPayments.reduce((s, p) => s + cents(p.amountUsd), 0),
      trend: trend(pendThis, pendLast),
    };
    out.chart = { kind: "revenue", unit: "cents", values: dayCents, total, trend: trend(total, last) };
  } else {
    stats.remindersSent = { value: remindersWeek, trend: trend(remindersWeek, remindersPrev) };
    const perDay = r.days.map((d) => weekBookings.filter((b) => b.requestedDatetime >= d.start && b.requestedDatetime < d.end).length);
    const total = perDay.reduce((s, n) => s + n, 0);
    const last = weekBookings.filter((b) => b.requestedDatetime < r.weekStart).length;
    out.chart = { kind: "bookings", unit: "count", values: perDay, total, trend: trend(total, last) };
  }

  res.json(out);
});

// GET /api/dashboard/charts — the five insight charts (bar, line, pie, two histograms) for the last 12 clinic weeks.
// Super Admin and Staff get the same response: counts and specialist names only, no money.
router.get("/charts", requireAuth, requireRole("SUPER_ADMIN", "STAFF"), async (req, res) => {
  const weeks = weekStarts(new Date(), 12);
  const [bookings, specialists] = await Promise.all([
    prisma.booking.findMany({
      where: { requestedDatetime: { gte: weeks.starts[0], lt: weeks.end } },
      select: { status: true, requestedDatetime: true, createdAt: true, specialistId: true },
    }),
    prisma.specialist.findMany({ select: { id: true, name: true } }),
  ]);
  res.json(buildCharts({ bookings, specialists, weeks }));
});

module.exports = router;
