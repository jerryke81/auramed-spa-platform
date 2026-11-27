const express = require("express");
const prisma = require("../lib/prisma");
const { requireAuth, requireRole } = require("../middleware/auth");
const { MEMBER_QUEUE_FIELDS } = require("../lib/memberFields");
const { ranges, dayBounds } = require("../lib/clinicTime");

const router = express.Router();

// GET /api/schedule?date=YYYY-MM-DD — bookings grouped by specialist for one
// day. Includes any booking with that specialist assigned, regardless of
// status (PENDING assignments matter for planning too, not just CONFIRMED
// ones) — status is shown per booking so staff can tell the difference.
// Also returns a separate list of same-day bookings with no specialist
// assigned yet, so staff see what still needs assigning.
router.get("/", requireAuth, requireRole("SUPER_ADMIN", "STAFF"), async (req, res) => {
  // Days are clinic days (America/Chicago), not the server's or the viewer's.
  const dateParam = req.query.date || ranges().today; // default: today in clinic time
  const bounds = dayBounds(dateParam);
  if (!bounds) return res.status(400).json({ error: "date must be YYYY-MM-DD" });
  const dayStart = bounds.start;
  const dayEnd = new Date(bounds.end.getTime() - 1);

  const specialists = await prisma.specialist.findMany({
    orderBy: { name: "asc" },
  });

  const schedule = await Promise.all(
    specialists.map(async (specialist) => {
      const bookings = await prisma.booking.findMany({
        where: {
          specialistId: specialist.id,
          requestedDatetime: { gte: dayStart, lte: dayEnd },
          status: { not: "CANCELLED" },
        },
        include: { treatment: true, member: { select: MEMBER_QUEUE_FIELDS } },
        orderBy: { requestedDatetime: "asc" },
      });
      return { specialist: { id: specialist.id, name: specialist.name, photoUrl: specialist.photoUrl }, bookings };
    })
  );

  const unassigned = await prisma.booking.findMany({
    where: {
      specialistId: null,
      requestedDatetime: { gte: dayStart, lte: dayEnd },
      status: { not: "CANCELLED" },
    },
    include: { treatment: true, member: { select: MEMBER_QUEUE_FIELDS } },
    orderBy: { requestedDatetime: "asc" },
  });

  res.json({ date: dateParam, schedule, unassigned });
});

module.exports = router;
