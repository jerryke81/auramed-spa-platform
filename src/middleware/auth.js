const jwt = require("jsonwebtoken");

// Verifies a JWT from the Authorization header and attaches the payload to req.user
function requireAuth(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: "Not authenticated" });

  try {
    req.user = jwt.verify(token, process.env.JWT_SECRET);
    next();
  } catch (err) {
    return res.status(401).json({ error: "Invalid or expired token" });
  }
}

// Restricts a route to specific admin roles, e.g. requireRole("SUPER_ADMIN")
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: "Not authorized for this action" });
    }
    next();
  };
}

module.exports = { requireAuth, requireRole };

// Specialist portal guard. Use as ...requireSpecialist (an array of middleware).
// Unlike requireRole it checks the database on every request, so disabling a login
// takes effect at once, and it supplies req.specialistId from the AdminUser row
// (never from the token) for the ownership checks in the portal routes.
// A specialist who still has the initial password is blocked from everything
// except changing it (the change-password route does not use this guard).
async function checkSpecialistLogin(req, res, next) {
  const prisma = require("../lib/prisma");
  const user = await prisma.adminUser.findUnique({ where: { id: req.user.sub } });
  if (!user || user.role !== "SPECIALIST" || user.isActive === false || !user.specialistId) {
    return res.status(403).json({ error: "This login is not active." });
  }
  if (user.mustChangePassword) {
    return res.status(403).json({ error: "Please set a new password before you continue.", code: "PASSWORD_CHANGE_REQUIRED" });
  }
  req.adminUserId = user.id;
  req.specialistId = user.specialistId;
  next();
}

const requireSpecialist = [requireAuth, requireRole("SPECIALIST"), checkSpecialistLogin];

module.exports.requireSpecialist = requireSpecialist;
module.exports.checkSpecialistLogin = checkSpecialistLogin;
