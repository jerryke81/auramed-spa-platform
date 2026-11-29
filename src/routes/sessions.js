// Admin Sessions panel (Super Admin and Staff): all sessions in the last 12 months.
const express = require("express");
const { requireAuth, requireRole } = require("../middleware/auth");
const { listSessions, getSession } = require("../lib/sessions");

const router = express.Router();
const VIEW = requireRole("SUPER_ADMIN", "STAFF");

router.get("/", requireAuth, VIEW, async (req, res) => {
  const { q, clientName, clientEmail, specialist, status, page, pageSize } = req.query;
  res.json(await listSessions({ q, clientName, clientEmail, specialist, status, page, pageSize, hideCancelled: req.user.role !== "SUPER_ADMIN" }));
});

router.get("/:id", requireAuth, VIEW, async (req, res) => {
  const s = await getSession(req.params.id);
  if (!s) return res.status(404).json({ error: "We could not find that session." });
  res.json(s);
});

module.exports = router;
