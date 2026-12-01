// Customer email templates: confirmation, decline, reminder (plus a test email).
// Inline CSS only, single column, mobile friendly. Every dynamic value goes
// through esc() before it reaches the HTML.

const { TZ } = require("./clinicTime");

// ONE place for the clinic details used in every email.
const CLINIC = {
  name: "Suzanne Gunn FNP",
  brand: "AuraMed Spa & Wellness",
  addressLines: ["9561 W. 87th St", "Overland Park, KS 66212"],
  phone: "(816) 705-6199",
  hours: ["Tuesday to Thursday: 1 PM to 7 PM", "Friday: 10 AM to 6 PM"],
  timeZone: TZ, // same America/Chicago constant the booking and dashboard code use
  timeZoneLabel: "Central Time",
};

const GREEN = "#1c2b24";
const GOLD = "#d4af37";

function esc(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Multi-line text (e.g. treatment requirements): escape first, then keep line breaks.
function escMultiline(value) {
  return esc(value).replace(/\r?\n/g, "<br>");
}

function siteBase() {
  return (process.env.SITE_URL || process.env.CLIENT_ORIGIN || "").replace(/\/+$/, "");
}

// Bookings store requestedDatetime as a UTC instant (the server converts the
// form's clinic-local date and time with clinicLocalToUtc). The clinic runs on Central Time,
// so format in that zone, e.g. "Tuesday, December 3, 2026" and "2:00 PM CST".
function formatWhen(date) {
  const d = new Date(date);
  const day = new Intl.DateTimeFormat("en-US", {
    timeZone: CLINIC.timeZone, weekday: "long", year: "numeric", month: "long", day: "numeric",
  }).format(d);
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone: CLINIC.timeZone, hour: "numeric", minute: "2-digit", timeZoneName: "short",
  }).format(d);
  return { day, time, full: `${day} at ${time} (${CLINIC.timeZoneLabel})` };
}

function firstName(name) {
  const n = String(name || "").trim().split(/\s+/)[0];
  return n || "there";
}

function row(label, valueHtml) {
  return `<tr>
    <td style="padding:6px 12px 6px 0;color:#6b7a72;font-size:14px;vertical-align:top;white-space:nowrap;">${label}</td>
    <td style="padding:6px 0;color:${GREEN};font-size:15px;font-weight:600;vertical-align:top;">${valueHtml}</td>
  </tr>`;
}

function detailsTable(b) {
  const when = formatWhen(b.requestedDatetime);
  const rows = [
    row("Treatment", esc(b.treatmentName || "Your treatment")),
    row("Date", esc(when.day)),
    row("Time", `${esc(when.time)} <span style="font-weight:400;color:#6b7a72;">(${esc(CLINIC.timeZoneLabel)})</span>`),
  ];
  if (b.specialistName) rows.push(row("With", esc(b.specialistName)));
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:18px 0;border-left:3px solid ${GOLD};width:100%;"><tbody>${rows.join("")}</tbody></table>`;
}

function clinicBlock() {
  return `<div style="background:#f6f3ea;border-radius:8px;padding:16px 18px;margin-top:22px;font-size:14px;line-height:1.6;color:${GREEN};">
    <strong>${esc(CLINIC.name)}</strong><br>
    ${CLINIC.addressLines.map(esc).join("<br>")}<br>
    <a href="tel:${esc(CLINIC.phone.replace(/[^\d+]/g, ""))}" style="color:${GREEN};">${esc(CLINIC.phone)}</a><br>
    <span style="color:#6b7a72;">${CLINIC.hours.map(esc).join("<br>")}</span>
  </div>`;
}

// The logo in the email header. The header is dark green, so it is the inverted (white) file.
// Mail clients cannot follow a relative path, so this needs the absolute site address: without
// one (a local run with no SITE_URL) it falls back to the wordmark this always used.
function brandMark() {
  const base = siteBase();
  if (!base) {
    return `<div style="color:${GOLD};font-size:20px;letter-spacing:3px;font-weight:700;">AURAMED</div>
      <div style="color:#d9e0dc;font-size:12px;letter-spacing:1px;margin-top:2px;">Spa &amp; Wellness</div>`;
  }
  return `<img src="${esc(base)}/images/footer-logo-inverted.png" alt="${esc(CLINIC.brand)}" width="200" style="display:block;width:200px;max-width:100%;height:auto;border:0;">`;
}

function layout({ preheader, heading, bodyHtml }) {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${esc(heading)}</title></head>
<body style="margin:0;padding:0;background:#ecebe4;font-family:Helvetica,Arial,sans-serif;">
<span style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ecebe4;"><tr><td align="center" style="padding:20px 10px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:10px;overflow:hidden;">
    <tr><td style="background:${GREEN};padding:22px 28px;border-bottom:3px solid ${GOLD};">${brandMark()}</td></tr>
    <tr><td style="padding:28px;color:${GREEN};font-size:15px;line-height:1.65;">
      <h1 style="margin:0 0 14px;font-size:22px;font-weight:600;color:${GREEN};">${esc(heading)}</h1>
      ${bodyHtml}
      ${clinicBlock()}
    </td></tr>
    <tr><td style="background:${GREEN};padding:14px 28px;color:#9fb0a8;font-size:12px;text-align:center;">${esc(CLINIC.brand)}</td></tr>
  </table>
</td></tr></table></body></html>`;
}

function button(href, label) {
  return `<p style="margin:22px 0 0;"><a href="${esc(href)}" style="display:inline-block;background:${GOLD};color:${GREEN};text-decoration:none;font-weight:700;padding:12px 22px;border-radius:6px;font-size:14px;">${esc(label)}</a></p>`;
}

// b: { name, treatmentName, requestedDatetime, specialistName, requirements }
function confirmationEmail(b) {
  return {
    subject: "Your appointment is confirmed",
    html: layout({
      preheader: "We look forward to seeing you.",
      heading: "Your appointment is confirmed",
      bodyHtml: `<p style="margin:0 0 8px;">Hello ${esc(firstName(b.name))},</p>
      <p style="margin:0;">Thank you for booking with us. Your appointment is confirmed, and these are the details:</p>
      ${detailsTable(b)}
      <p style="margin:0;">If you need to change anything, please call us and we will gladly help. We look forward to seeing you.</p>`,
    }),
  };
}

function declineEmail(b) {
  const link = `${siteBase()}/appointment.html`;
  const when = formatWhen(b.requestedDatetime);
  return {
    subject: "About your appointment request",
    html: layout({
      preheader: "We could not offer that time, but we would love to find another.",
      heading: "About your appointment request",
      bodyHtml: `<p style="margin:0 0 8px;">Hello ${esc(firstName(b.name))},</p>
      <p style="margin:0 0 10px;">Thank you for asking to book ${esc(b.treatmentName || "a treatment")} with us for ${esc(when.full)}. We are sorry, but we are not able to offer that time.</p>
      ${refundLine(b.refundUsd)}
      <p style="margin:0;">We would be glad to find another time that suits you. You can send us a new request whenever you like, or call us and we will help you choose.</p>
      ${button(link, "Request another time")}`,
    }),
  };
}

// b: the usual booking email data, plus two optional fields used by the automatic reminders:
//   lead    "tomorrow", "in one week" and so on, to say which reminder this is
//   subject its own subject line. Without them this is the reminder staff send by hand, unchanged.
function reminderEmail(b) {
  // Only show preparation notes when the treatment actually has some on file.
  const req = (b.requirements || "").trim();
  const prep = req
    ? `<p style="margin:16px 0 4px;font-weight:600;">Before you come</p><p style="margin:0;">${escMultiline(req)}</p>`
    : "";
  const opening = b.lead
    ? `<p style="margin:0;">Your appointment with us is ${esc(b.lead)}. Here are the details:</p>`
    : `<p style="margin:0;">This is a friendly reminder of your appointment with us:</p>`;
  return {
    subject: b.subject || "A reminder of your upcoming appointment",
    html: layout({
      preheader: "Your appointment is coming up.",
      heading: "Your appointment is coming up",
      bodyHtml: `<p style="margin:0 0 8px;">Hello ${esc(firstName(b.name))},</p>
      ${opening}
      ${detailsTable(b)}
      ${prep}
      <p style="margin:16px 0 0;">If you can no longer make it, please call us as soon as you can. We look forward to seeing you.</p>`,
    }),
  };
}

// Sent once, when a session is marked complete at checkout. d: { name, treatmentName }
function thankYouEmail(d) {
  const what = (d.treatmentName || "").trim();
  return {
    subject: "Thank you for visiting us",
    html: layout({
      preheader: `Thank you for visiting ${CLINIC.brand}.`,
      heading: "Thank you for visiting us",
      bodyHtml: `<p style="margin:0 0 8px;">Hello ${esc(firstName(d.name))},</p>
      <p style="margin:0 0 8px;">Thank you for visiting ${esc(CLINIC.brand)}${what ? ` for your ${esc(what)}` : ""}. Serving you is always a pleasure.</p>
      <p style="margin:0;">We hope you are feeling well cared for. If anything at all comes up after your visit, please call us and we will help.</p>
      <p style="margin:16px 0 0;">We look forward to welcoming you back.</p>`,
    }),
  };
}

function testEmail() {
  return {
    subject: "Test email from AuraMed",
    html: layout({
      preheader: "This is a test.",
      heading: "Test email",
      bodyHtml: `<p style="margin:0;">This is a test message. If you can read it, email sending is working.</p>`,
    }),
  };
}

// Build the template input from a booking loaded with treatment, specialist and member.
function bookingToEmailData(booking) {
  const m = booking.member;
  return {
    name: m ? `${m.firstName} ${m.lastName}` : booking.guestName,
    to: m ? m.email : booking.guestEmail,
    treatmentName: booking.treatment && booking.treatment.name,
    requirements: booking.treatment && booking.treatment.patientRequirements,
    specialistName: booking.specialist && booking.specialist.name,
    requestedDatetime: booking.requestedDatetime,
  };
}

// "27/11/2026, 3:00 PM CT" in the clinic's time zone (staff emails).
function centralStamp(date) {
  const o = {};
  for (const p of new Intl.DateTimeFormat("en-US", {
    timeZone: CLINIC.timeZone, hourCycle: "h12", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "numeric", minute: "2-digit",
  }).formatToParts(new Date(date))) o[p.type] = p.value;
  return `${o.day}/${o.month}/${o.year}, ${o.hour}:${o.minute} ${String(o.dayPeriod).toUpperCase()} CT`;
}

function staffDetails(rows) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:18px 0;border-left:3px solid ${GOLD};width:100%;"><tbody>${rows.map(([l, v]) => row(l, esc(v))).join("")}</tbody></table>`;
}

// Staff emails. Deliberately carry no phone, email address or medical notes.
// d: { name, treatmentName, requestedDatetime, adminUrl }
function newRequestStaffEmail(d) {
  return {
    subject: "New booking request",
    html: layout({
      preheader: "A new booking request is waiting in the Booking Queue.",
      heading: "New booking request",
      bodyHtml: `<p style="margin:0;">A new booking request has come in and is waiting in the Booking Queue:</p>
      ${staffDetails([["Treatment", d.treatmentName || "Not specified"], ["Requested", centralStamp(d.requestedDatetime)], ["Customer", d.name || "Guest"]])}
      <p style="margin:0;">Please open the queue to assign a specialist and confirm or decline the request.</p>
      ${button(d.adminUrl, "Open the Booking Queue")}`,
    }),
  };
}

// d: { specialistName, customerLabel, treatmentName, requestedDatetime, scheduleUrl }
function bookingAssignedSpecialistEmail(d) {
  return {
    subject: "A confirmed booking has been assigned to you",
    html: layout({
      preheader: "A confirmed booking has been assigned to you.",
      heading: "A booking has been assigned to you",
      bodyHtml: `<p style="margin:0 0 8px;">Hello ${esc(firstName(d.specialistName))},</p>
      <p style="margin:0;">A confirmed booking has been assigned to you:</p>
      ${staffDetails([["Customer", d.customerLabel], ["Treatment", d.treatmentName || "Not specified"], ["Time", centralStamp(d.requestedDatetime)]])}
      <p style="margin:0;">You can see your full day on the schedule.</p>
      ${button(d.scheduleUrl, "Open the schedule")}`,
    }),
  };
}

// Password reset link (admin, staff and specialist logins). d: { name, resetUrl, minutes }
function passwordResetEmail(d) {
  return {
    subject: "Reset your AuraMed password",
    html: layout({
      preheader: "Use this link to choose a new password.",
      heading: "Reset your password",
      bodyHtml: `<p style="margin:0 0 8px;">Hello ${esc(firstName(d.name))},</p>
      <p style="margin:0;">We received a request to reset the password for your AuraMed login. The link below works once and expires in ${esc(d.minutes || 60)} minutes.</p>
      ${button(d.resetUrl, "Choose a new password")}
      <p style="margin:18px 0 0;color:#6b7a72;font-size:13px;">If you did not ask for this, you can ignore this email and your password will stay the same.</p>`,
    }),
  };
}

// "How was your visit?" after a session is marked complete. d: { name, treatmentName, requestedDatetime, reviewUrl, days }
function reviewRequestEmail(d) {
  const when = formatWhen(d.requestedDatetime);
  return {
    subject: "How was your visit?",
    html: layout({
      preheader: "We would love to hear how your visit went.",
      heading: "How was your visit?",
      bodyHtml: `<p style="margin:0 0 8px;">Hello ${esc(firstName(d.name))},</p>
      <p style="margin:0 0 10px;">Thank you for visiting us for ${esc(d.treatmentName || "your treatment")} on ${esc(when.day)}. We hope you were well looked after.</p>
      <p style="margin:0;">Your feedback helps us care for you and for everyone who visits us. It takes about a minute.</p>
      ${button(d.reviewUrl, "Share your feedback")}
      <p style="margin:18px 0 0;color:#6b7a72;font-size:13px;">This link is just for you and works once. It stays open for ${esc(d.days || 30)} days.</p>`,
    }),
  };
}

// The inactive-client campaign. d: { subject, bodyHtml, signatureHtml, unsubscribeUrl }. The clinic's address block is
// added by layout() (required in marketing email) and every copy carries an unsubscribe link.
function campaignEmail(d) {
  return {
    subject: d.subject,
    html: layout({
      preheader: d.subject,
      heading: d.subject,
      bodyHtml: `${d.bodyHtml}
      ${d.signatureHtml ? `<div style="margin-top:22px;">${d.signatureHtml}</div>` : ""}
      <p style="margin:26px 0 0;color:#6b7a72;font-size:12px;line-height:1.6;">You are receiving this email because you have an account with ${esc(CLINIC.brand)}.
      If you would rather not hear from us about visits and offers, you can <a href="${esc(d.unsubscribeUrl)}" style="color:#6b7a72;text-decoration:underline;">unsubscribe here</a>.
      You will still receive emails about your appointments.</p>`,
    }),
  };
}

// Customer email when an appointment moves. d: { name, treatmentName, specialistName, oldDatetime, newDatetime }
// d: { name }. Sent once, when a client creates an account.
// A staff reply to a website enquiry. d: { name, replyText, originalMessage, originalAt }. The reply and the quoted
// original are both escaped (the reply is typed by staff, the original came from the public form).
function enquiryReplyEmail(d) {
  const quoted = d.originalMessage
    ? `<div style="margin:20px 0 0;padding:12px 16px;border-left:3px solid ${GOLD};background:#f6f3ea;color:#6b7a72;font-size:13px;line-height:1.55;">
        <div style="margin-bottom:6px;">Your message${d.originalAt ? " of " + esc(formatWhen(d.originalAt).day) : ""}:</div>${escMultiline(d.originalMessage)}</div>`
    : "";
  return {
    subject: "Re: your enquiry to AuraMed",
    html: layout({
      preheader: "A reply to your enquiry.",
      heading: "Thank you for getting in touch",
      bodyHtml: `<p style="margin:0 0 12px;">Hello ${esc(firstName(d.name))},</p>
      <div style="margin:0;">${escMultiline(d.replyText)}</div>
      ${quoted}
      <p style="margin:18px 0 0;color:#6b7a72;font-size:13px;">You can reply to this email and it will reach our team.</p>`,
    }),
  };
}

// ---- Payments (deposits, cancellations, memberships) ----

// "Your deposit of $30.00 has been refunded in full." Used by the decline email when a deposit was paid.
function refundLine(refundUsd) {
  return refundUsd
    ? `<p style="margin:0 0 10px;">We have refunded your deposit of $${esc(refundUsd)} in full. PayPal will return it to the account or card you paid with, and it can take a few days to appear.</p>`
    : "";
}

// A client's cancellation has been confirmed. d: { name, treatmentName, requestedDatetime, refundUsd (string or null), feeUsd }
function cancellationConfirmedEmail(d) {
  const when = formatWhen(d.requestedDatetime);
  const money = d.refundUsd
    ? `<p style="margin:0 0 10px;">We have refunded $${esc(d.refundUsd)} to the account or card you paid your deposit with. That is your deposit less our ${esc(d.feePercent || 10)} percent cancellation fee of $${esc(d.feeUsd)}. PayPal can take a few days to show it.</p>`
    : `<p style="margin:0 0 10px;">No deposit was paid for this appointment, so there is nothing to refund.</p>`;
  return {
    subject: "Your appointment has been cancelled",
    html: layout({
      preheader: "We have cancelled your appointment.",
      heading: "Your appointment has been cancelled",
      bodyHtml: `<p style="margin:0 0 8px;">Hello ${esc(firstName(d.name))},</p>
      <p style="margin:0 0 10px;">As you asked, we have cancelled your ${esc(d.treatmentName || "appointment")} on ${esc(when.full)}.</p>
      ${money}
      <p style="margin:0;">We would be glad to see you another time. You can send us a new request whenever you like.</p>
      ${button(`${siteBase()}/appointment.html`, "Request a new time")}`,
    }),
  };
}

// We could not cancel it. d: { name, treatmentName, requestedDatetime }
function cancellationRejectedEmail(d) {
  const when = formatWhen(d.requestedDatetime);
  return {
    subject: "About your cancellation request",
    html: layout({
      preheader: "Your appointment is still booked.",
      heading: "About your cancellation request",
      bodyHtml: `<p style="margin:0 0 8px;">Hello ${esc(firstName(d.name))},</p>
      <p style="margin:0 0 10px;">Thank you for letting us know. We are not able to cancel your ${esc(d.treatmentName || "appointment")} on ${esc(when.full)}, so it is still booked.</p>
      <p style="margin:0;">If you would like to talk it through, please call us and we will gladly help.</p>`,
    }),
  };
}

// To the Super Admin when a client asks to cancel. d: { name, treatmentName, requestedDatetime, refundUsd, adminUrl }
function cancellationRequestAdminEmail(d) {
  return {
    subject: "A client has asked to cancel an appointment",
    html: layout({
      preheader: "A cancellation request is waiting for you.",
      heading: "Cancellation request",
      bodyHtml: `<p style="margin:0 0 8px;">A client has asked to cancel an appointment. Nothing has been cancelled yet.</p>
      ${staffDetails([["Client", d.name], ["Treatment", d.treatmentName || "Not set"], ["Appointment", centralStamp(d.requestedDatetime)], ["Refund if you confirm", d.refundUsd ? "$" + d.refundUsd : "No deposit was paid"]])}
      ${button(d.adminUrl, "Review the request")}`,
    }),
  };
}

// To Super Admin and Staff when a membership is paid online. No amounts: Staff do not see finance figures.
// d: { name, tier, months, renewal, untilStamp, adminUrl }
function membershipPaidStaffEmail(d) {
  return {
    subject: d.renewal ? "A membership has been renewed" : "A new membership has been purchased",
    html: layout({
      preheader: "A membership was paid online and is now active.",
      heading: d.renewal ? "Membership renewed" : "New membership",
      bodyHtml: `<p style="margin:0 0 8px;">A client paid for a membership online, and it has been activated automatically.</p>
      ${staffDetails([["Client", d.name], ["Package", `${d.tier}, ${d.months} ${d.months === 1 ? "month" : "months"}`], ["Active until", d.untilStamp || "Not set"]])}
      ${button(d.adminUrl, "Open Members")}`,
    }),
  };
}

// ---- Gift cards and shop orders ----

// To the recipient. d: { recipientName, buyerName, amountUsd, code }
function giftCardEmail(d) {
  return {
    subject: "A gift card for you from AuraMed",
    html: layout({
      preheader: "You have been sent an AuraMed gift card.",
      heading: "A gift card for you",
      bodyHtml: `<p style="margin:0 0 8px;">Hello ${esc(firstName(d.recipientName))},</p>
      <p style="margin:0 0 10px;">${esc(d.buyerName || "Someone special")} has sent you an AuraMed gift card worth <strong>$${esc(d.amountUsd)}</strong>.</p>
      <div style="margin:18px 0;padding:16px;text-align:center;background:#f6f3ea;border:1px dashed ${GOLD};border-radius:8px;">
        <div style="font-size:12px;letter-spacing:2px;color:#6b7a72;margin-bottom:6px;">YOUR GIFT CARD CODE</div>
        <div style="font-family:Courier New,monospace;font-size:22px;font-weight:700;letter-spacing:2px;color:${GREEN};">${esc(d.code)}</div>
        <div style="font-size:13px;color:#6b7a72;margin-top:6px;">Value $${esc(d.amountUsd)}</div>
      </div>
      <p style="margin:0 0 10px;">To use it, quote this code when you visit us and our team will take the amount off your visit. Please keep the code safe, because anyone who has it can use it.</p>
      ${button(`${siteBase()}/appointment.html`, "Book an appointment")}`,
    }),
  };
}

// To the buyer: a short receipt. It does not repeat the code. d: { buyerName, recipientName, recipientEmail, amountUsd }
function giftCardReceiptEmail(d) {
  return {
    subject: "Your AuraMed gift card receipt",
    html: layout({
      preheader: "Thank you for your gift card purchase.",
      heading: "Thank you for your gift card",
      bodyHtml: `<p style="margin:0 0 8px;">Hello ${esc(firstName(d.buyerName))},</p>
      <p style="margin:0 0 10px;">Thank you. Your payment has been received and we have emailed your gift card to the recipient.</p>
      ${staffDetails([["Gift card", `$${d.amountUsd}`], ["For", d.recipientName], ["Sent to", d.recipientEmail]])}
      <p style="margin:0;color:#6b7a72;font-size:13px;">For their privacy, we have not repeated the gift card code here. If it does not arrive, please call us and we will gladly send it again.</p>`,
    }),
  };
}

function orderLinesTable(items) {
  const rows = items.map((i) => `<tr>
      <td style="padding:6px 8px 6px 0;font-size:14px;">${esc(i.name)} <span style="color:#6b7a72;">x ${esc(i.quantity)}</span></td>
      <td style="padding:6px 0;font-size:14px;text-align:right;white-space:nowrap;">$${esc(i.lineUsd)}</td></tr>`).join("");
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;margin:14px 0;border-top:1px solid #e6e2d6;border-bottom:1px solid #e6e2d6;"><tbody>${rows}</tbody></table>`;
}

// To the client after a paid order. No tax lines. d: { name, items:[{name, quantity, lineUsd}], subtotalUsd, discountUsd, couponCode,
//   shippingUsd, totalUsd, fulfilment, regionName, address:{street, town, phone} }
function orderConfirmationEmail(d) {
  const sums = [["Items", `$${d.subtotalUsd}`]];
  if (d.discountUsd && d.discountUsd !== "0.00") sums.push([`Coupon ${d.couponCode || ""}`.trim(), `-$${d.discountUsd}`]);
  sums.push([d.fulfilment === "DELIVERY" ? `Delivery (${d.regionName || "your region"})` : "Pickup", d.fulfilment === "DELIVERY" ? `$${d.shippingUsd}` : "No charge"]);
  sums.push(["Total paid", `$${d.totalUsd}`]);
  const where = d.fulfilment === "DELIVERY"
    ? `<p style="margin:0 0 10px;">We will deliver your order to:<br><strong>${esc(d.address.street)}, ${esc(d.address.town)}</strong><br>Phone: ${esc(d.address.phone)}</p>`
    : `<p style="margin:0 0 10px;">You chose to collect your order from the spa. We will let you know when it is ready.</p>`;
  return {
    subject: "Your AuraMed order is confirmed",
    html: layout({
      preheader: "Thank you for your order.",
      heading: "Your order is confirmed",
      bodyHtml: `<p style="margin:0 0 8px;">Hello ${esc(firstName(d.name))},</p>
      <p style="margin:0 0 6px;">Thank you for your order. We have received your payment, and these are the details:</p>
      ${orderLinesTable(d.items)}
      ${staffDetails(sums)}
      ${where}`,
    }),
  };
}

// To the clinic team when an order is paid. No amounts: Staff do not see finance figures.
// d: { clientName, fulfilment, regionName, items:[{name, quantity}], adminUrl }
function newOrderStaffEmail(d) {
  return {
    subject: "A new shop order has been placed",
    html: layout({
      preheader: "A paid shop order is waiting for you.",
      heading: "New shop order",
      bodyHtml: `<p style="margin:0 0 8px;">A client has paid for a shop order.</p>
      ${staffDetails([["Client", d.clientName], ["Fulfilment", d.fulfilment === "DELIVERY" ? `Delivery, ${d.regionName || ""}`.trim() : "Pickup at the spa"], ["Items", d.items.map((i) => `${i.name} x ${i.quantity}`).join(", ")]])}
      ${button(d.adminUrl, "Open Orders")}`,
    }),
  };
}

function welcomeEmail(d) {
  return {
    subject: "Welcome to AuraMed",
    html: layout({
      preheader: "Your account is ready.",
      heading: "Welcome to AuraMed",
      bodyHtml: `<p style="margin:0 0 8px;">Hello ${esc(firstName(d.name))},</p>
      <p style="margin:0 0 8px;">Thank you for creating your account with us. We are delighted to have you, and we look forward to caring for you.</p>
      <p style="margin:0;">When you are ready, you can choose a treatment and request a time that suits you.</p>
      ${button(`${siteBase()}/appointment.html`, "Book an appointment")}`,
    }),
  };
}

// For a client whose account the clinic created, rather than one who registered themselves, so
// it cannot reuse the WELCOME wording ("thank you for creating your account").
// d: { name, email, tempPassword, loginUrl }
// The temporary password is in the email body because that is the point of it; it is NEVER put
// in the Email Log, which stores the subject only, and never anywhere else.
function importedWelcomeEmail(d) {
  return {
    subject: `We've set up your ${CLINIC.brand} account`,
    html: layout({
      preheader: "Your account is ready. Please choose your own password.",
      heading: `We've set up your ${CLINIC.brand} account`,
      bodyHtml: `<p style="margin:0 0 8px;">Hello ${esc(firstName(d.name))},</p>
      <p style="margin:0 0 8px;">You are already one of our clients, so we have set up an online account for you. From it you can book appointments, see your visits and shop with us.</p>
      <table role="presentation" cellpadding="0" cellspacing="0" style="margin:18px 0;border-left:3px solid ${GOLD};width:100%;"><tbody>${
        row("Your login", esc(d.email)) + row("Temporary password", `<span style="font-family:monospace;font-size:15px;letter-spacing:1px;">${esc(d.tempPassword)}</span>`)
      }</tbody></table>
      <p style="margin:0;">For your security, you'll be asked to choose your own password when you first sign in.</p>
      ${button(d.loginUrl, "Log in")}`,
    }),
  };
}

// d: { name, treatmentName, requestedDatetime }. Only the treatment and the requested time, never health details.
function requestReceivedEmail(d) {
  return {
    subject: "We've received your request",
    html: layout({
      preheader: "We will confirm your appointment shortly.",
      heading: "We've received your request",
      bodyHtml: `<p style="margin:0 0 8px;">Hello ${esc(firstName(d.name))},</p>
      <p style="margin:0;">Thank you for your request. We have it, and these are the details you sent us:</p>
      <table role="presentation" cellpadding="0" cellspacing="0" style="margin:18px 0;border-left:3px solid ${GOLD};width:100%;"><tbody>${
        row("Treatment", esc(d.treatmentName || "Your treatment")) + row("Requested", esc(centralStamp(d.requestedDatetime)))
      }</tbody></table>
      <p style="margin:0;">We will confirm your appointment shortly, and you will receive another email from us once it is confirmed.</p>`,
    }),
  };
}

function rescheduledEmail(d) {
  const oldW = formatWhen(d.oldDatetime);
  return {
    subject: "Your appointment has been rescheduled",
    html: layout({
      preheader: "Your appointment has a new time.",
      heading: "Your appointment has been rescheduled",
      bodyHtml: `<p style="margin:0 0 8px;">Hello ${esc(firstName(d.name))},</p>
      <p style="margin:0;">Your appointment has moved. Your new time is:</p>
      ${detailsTable({ treatmentName: d.treatmentName, requestedDatetime: d.newDatetime, specialistName: d.specialistName })}
      <p style="margin:0;color:#6b7a72;">It was previously ${esc(oldW.full)}.</p>
      <p style="margin:14px 0 0;">An appointment can be rescheduled once. If this time does not work for you, please call us and we will gladly help.</p>`,
    }),
  };
}

// Staff and specialist email when an appointment moves. No phone, email or notes.
// d: { recipientName, customerLabel, treatmentName, oldDatetime, newDatetime, byLabel, scheduleUrl }
function rescheduledStaffEmail(d) {
  return {
    subject: "An appointment has been rescheduled",
    html: layout({
      preheader: "An appointment has a new time.",
      heading: "An appointment has been rescheduled",
      bodyHtml: `<p style="margin:0 0 8px;">Hello ${esc(firstName(d.recipientName))},</p>
      <p style="margin:0;">An appointment has been moved by ${esc(d.byLabel)}:</p>
      ${staffDetails([["Customer", d.customerLabel], ["Treatment", d.treatmentName || "Not specified"], ["Was", centralStamp(d.oldDatetime)], ["Now", centralStamp(d.newDatetime)]])}
      ${button(d.scheduleUrl, "Open the schedule")}`,
    }),
  };
}

module.exports = {
  CLINIC, esc, formatWhen, bookingToEmailData, centralStamp,
  confirmationEmail, declineEmail, reminderEmail, thankYouEmail, testEmail,
  newRequestStaffEmail, bookingAssignedSpecialistEmail,
  passwordResetEmail, rescheduledEmail, rescheduledStaffEmail, reviewRequestEmail,
  campaignEmail, welcomeEmail, importedWelcomeEmail, requestReceivedEmail, enquiryReplyEmail,
  cancellationConfirmedEmail, cancellationRejectedEmail, cancellationRequestAdminEmail, membershipPaidStaffEmail,
  giftCardEmail, giftCardReceiptEmail, orderConfirmationEmail, newOrderStaffEmail,
};
