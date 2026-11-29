const express = require("express");
const { requireAuth, requireRole } = require("../middleware/auth");
const notices = require("../lib/notices");

const router = express.Router();
router.use(requireAuth, requireRole("SUPER_ADMIN", "STAFF"));

// GET /api/notices — the dashboard list, newest first, with whether this admin has read each one.
router.get("/", async (req, res) => {
  res.json(await notices.listNotices({ id: req.user.sub, role: req.user.role }));
});

// POST /api/notices/:id/read — marks one notice read for this admin.
router.post("/:id/read", async (req, res) => {
  const ok = await notices.markRead(req.params.id, { id: req.user.sub, role: req.user.role });
  if (!ok) return res.status(404).json({ error: "We could not find that notice." });
  res.json({ ok: true });
});

module.exports = router;
