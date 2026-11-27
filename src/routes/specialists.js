const express = require("express");
const prisma = require("../lib/prisma");
const { requireAuth, requireRole } = require("../middleware/auth");

const router = express.Router();

// Specialist.email is staff-only (booking notifications). Public routes never return it.
function publicSpecialist(s) {
  if (!s) return s;
  const { email, ...rest } = s; // eslint-disable-line no-unused-vars
  return rest;
}

function cleanEmail(v) {
  if (v === undefined) return undefined; // not sent: leave unchanged
  const e = String(v == null ? "" : v).trim();
  return e === "" ? null : e;
}

function validEmail(e) {
  return e === null || e === undefined || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
}

router.get("/", async (req, res) => {
  const specialists = await prisma.specialist.findMany({
    include: { treatments: { include: { treatment: true } } },
  });
  res.json(specialists.map(publicSpecialist));
});

// Super Admin list including the notification email (literal path, before /:id).
router.get("/admin/all", requireAuth, requireRole("SUPER_ADMIN"), async (req, res) => {
  const specialists = await prisma.specialist.findMany({
    include: { treatments: { include: { treatment: true } } },
  });
  res.json(specialists);
});

router.get("/:id", async (req, res) => {
  const specialist = await prisma.specialist.findUnique({
    where: { id: req.params.id },
    include: { treatments: { include: { treatment: true } } },
  });
  if (!specialist) return res.status(404).json({ error: "Not found" });
  res.json(publicSpecialist(specialist));
});

router.post("/", requireAuth, requireRole("SUPER_ADMIN"), async (req, res) => {
  const { name, photoUrl, academicBackground, workExperience, treatmentIds = [] } = req.body;
  const email = cleanEmail(req.body.email);
  if (!validEmail(email)) return res.status(400).json({ error: "Please enter a valid email address." });
  const specialist = await prisma.specialist.create({
    data: {
      name, photoUrl, academicBackground, workExperience, email,
      treatments: { create: treatmentIds.map((id) => ({ treatmentId: id })) },
    },
  });
  res.status(201).json(specialist);
});

router.put("/:id", requireAuth, requireRole("SUPER_ADMIN"), async (req, res) => {
  const { name, photoUrl, academicBackground, workExperience, treatmentIds } = req.body;
  const email = cleanEmail(req.body.email);
  if (!validEmail(email)) return res.status(400).json({ error: "Please enter a valid email address." });

  if (treatmentIds) {
    // Replace the specialization set: remove old links, create new ones
    await prisma.treatmentSpecialist.deleteMany({ where: { specialistId: req.params.id } });
    await prisma.treatmentSpecialist.createMany({
      data: treatmentIds.map((treatmentId) => ({ treatmentId, specialistId: req.params.id })),
    });
  }

  const specialist = await prisma.specialist.update({
    where: { id: req.params.id },
    data: { name, photoUrl, academicBackground, workExperience, email },
  });
  res.json(specialist);
});

router.delete("/:id", requireAuth, requireRole("SUPER_ADMIN"), async (req, res) => {
  await prisma.specialist.delete({ where: { id: req.params.id } });
  res.status(204).send();
});

module.exports = router;
