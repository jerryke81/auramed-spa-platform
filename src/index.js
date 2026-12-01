require("dotenv").config();
const express = require("express");
require("express-async-errors");
const cors = require("cors");
const cookieParser = require("cookie-parser");

const app = express();

app.use(cors({ origin: process.env.CLIENT_ORIGIN, credentials: true }));
app.use(express.json());
app.use(cookieParser());
// Pages that have been renamed keep their old addresses working, so links already shared
// (or indexed) do not break. Registered BEFORE express.static so the redirect wins even if
// an old file is still on disk. "Our Results" became "Before and After" on 2026-12-01.
const RENAMED_PAGES = { "/results.html": "/before-and-after.html", "/results": "/before-and-after.html" };
for (const [from, to] of Object.entries(RENAMED_PAGES)) {
  app.get(from, (req, res) => res.redirect(301, to));
}

app.use(express.static("public"));   // serves index.html, treatments.html, etc. + /images, /js
app.use("/uploads", express.static("uploads"));

app.get("/api/health", (req, res) => res.json({ ok: true }));

app.use("/api/treatments", require("./routes/treatments"));
app.use("/api/specialists", require("./routes/specialists"));
app.use("/api/products", require("./routes/products"));
app.use("/api/bookings", require("./routes/bookings"));
app.use("/api/account", require("./routes/account"));
app.use("/api/members", require("./routes/members")); // legacy alias of /api/account
app.use("/api/clients", require("./routes/clients"));
app.use("/api/memberships", require("./routes/memberships"));
app.use("/api/staff", require("./routes/staff"));
app.use("/api/payments", require("./routes/payments"));
app.use("/api/coupons", require("./routes/coupons"));
app.use("/api/gift-cards", require("./routes/giftCards"));
app.use("/api/shipping-regions", require("./routes/shippingRegions"));
app.use("/api/shop", require("./routes/shop"));
app.use("/api/orders", require("./routes/orders"));
app.use("/api/cancellations", require("./routes/cancellations"));
app.use("/api/notices", require("./routes/notices"));
app.use("/api/admin", require("./routes/admin"));
app.use("/api/uploads", require("./routes/uploads"));
app.use("/api/reviews", require("./routes/reviews"));
app.use("/api/referrals", require("./routes/referrals"));
app.use("/api/loyalty", require("./routes/loyalty"));
app.use("/api/schedule", require("./routes/schedule"));
app.use("/api/enquiries", require("./routes/enquiries"));
app.use("/api/email-logs", require("./routes/emailLogs"));
app.use("/api/dashboard", require("./routes/dashboard"));
app.use("/api/sessions", require("./routes/sessions"));
app.use("/api/blog", require("./routes/blog"));
app.use("/api/campaign", require("./routes/campaign"));
app.use("/api/pretreatment", require("./routes/pretreatment"));
app.use("/api/specialist-portal", require("./routes/specialistPortal"));
app.use("/api/treatment-forms", require("./routes/treatmentForms"));

// Basic error handler
// Unexpected errors: Prisma "not found", "still linked" and "too long" become 404, 409 and 400; anything else
// is a 500. Errors are described through safeLog (Prisma and JSON-parse errors can contain request data).
app.use(require("./lib/errorHandler").errorHandler);

const port = process.env.PORT || 4000;
app.listen(port, () => {
  console.log(`Spa platform API running on http://localhost:${port}`);
  require("./lib/campaignJob").start(); // the weekly email campaign (does nothing while its switch is off)
  require("./lib/reminderJob").start(); // appointment reminders: 2 weeks, 1 week, 1 day and 3 hours before
});
