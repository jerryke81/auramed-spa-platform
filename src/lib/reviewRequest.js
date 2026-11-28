// "How was your visit?" email, sent when a booking is marked complete.
//  - The button opens the existing review form for THAT booking (/leave-review.html?token=...).
//  - The link works once (one review per booking) and expires 30 days after the request is sent.
//  - Sent through sendEmail (type REVIEW_REQUEST), so EMAIL_ENABLED is respected and every attempt is logged.
//  - It never throws: completing a booking must never fail or wait because of an email.
// Who publishes reviews is unchanged: a submitted review stays unpublished until the Super Admin approves it.
const crypto = require("crypto");
const prisma = require("./prisma");
const { sendEmail } = require("./email");
const { bookingToEmailData, reviewRequestEmail } = require("./emailTemplates");
const { describeError } = require("./safeLog");

const REVIEW_LINK_DAYS = 30;
const SITE = () => (process.env.SITE_URL || process.env.CLIENT_ORIGIN || "https://auramedspaandwellness.com").replace(/\/+$/, "");

async function sendReviewRequest(bookingId, sentById) {
  try {
    const booking = await prisma.booking.findUnique({
      where: { id: bookingId },
      include: { treatment: true, specialist: true, member: { select: { firstName: true, lastName: true, email: true } } },
    });
    if (!booking || booking.status !== "COMPLETED") return { status: "SKIPPED", reason: "not-complete" };

    let review = await prisma.review.findUnique({ where: { bookingId } });
    if (review && review.submittedAt) return { status: "SKIPPED", reason: "already-reviewed" }; // one review per booking
    const expiresAt = new Date(Date.now() + REVIEW_LINK_DAYS * 86400e3);
    if (review) review = await prisma.review.update({ where: { id: review.id }, data: { expiresAt } });
    else review = await prisma.review.create({ data: { bookingId, token: crypto.randomBytes(20).toString("hex"), expiresAt } });

    const data = bookingToEmailData(booking);
    const { subject, html } = reviewRequestEmail({
      name: data.name, treatmentName: data.treatmentName, requestedDatetime: data.requestedDatetime,
      reviewUrl: `${SITE()}/leave-review.html?token=${review.token}`, days: REVIEW_LINK_DAYS,
    });
    return await sendEmail({ to: data.to, toName: data.name, subject, html, type: "REVIEW_REQUEST", bookingId, sentById });
  } catch (err) {
    console.error("[email] REVIEW_REQUEST could not be prepared:", describeError(err));
    return { status: "FAILED", error: "could not prepare" };
  }
}

module.exports = { sendReviewRequest, REVIEW_LINK_DAYS };
