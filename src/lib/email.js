const prisma = require("./prisma");

// Single entry point for every customer email. It never throws: a Brevo
// failure, a timeout or a logging problem must never break the booking flow.
// Every attempt is recorded in EmailLog as SENT, FAILED or SKIPPED.

const TIMEOUT_MS = 10000;

function cut(text, max) {
  const s = String(text == null ? "" : text);
  return s.length > max ? s.slice(0, max) : s;
}

async function writeLog({ bookingId, to, type, subject, status, providerMessageId, error, sentById }) {
  try {
    await prisma.emailLog.create({
      data: {
        bookingId: bookingId || null,
        toEmail: cut(to, 191),
        type,
        subject: cut(subject, 191),
        status,
        providerMessageId: providerMessageId ? cut(providerMessageId, 191) : null,
        error: error ? cut(error, 2000) : null,
        sentById: sentById || null,
      },
    });
  } catch (err) {
    console.error("[email] could not write EmailLog row:", err.message);
  }
}

async function sendEmail({ to, toName, subject, html, type, bookingId, sentById, skipReason, headers }) {
  const log = (status, extra = {}) =>
    writeLog({ bookingId, to, type, subject, status, sentById, ...extra });

  try {
    // Read config at call time so a restarted process always sees current values.
    const enabled = String(process.env.EMAIL_ENABLED || "").toLowerCase() === "true";
    const apiKey = process.env.BREVO_API_KEY;
    const fromEmail = process.env.MAIL_FROM_EMAIL;
    // BREVO_API_URL is optional and only exists so tests can point at a local mock.
    const url = process.env.BREVO_API_URL || "https://api.brevo.com/v3/smtp/email";

    if (!to) {
      await log("SKIPPED", { error: skipReason || "No email address on this booking." });
      return { status: "SKIPPED", reason: "no-recipient" };
    }
    if (!enabled) {
      await log("SKIPPED", { error: "EMAIL_ENABLED is not true." });
      return { status: "SKIPPED", reason: "disabled" };
    }
    if (!apiKey || !fromEmail) {
      await log("SKIPPED", { error: !apiKey ? "BREVO_API_KEY is not set." : "MAIL_FROM_EMAIL is not set." });
      return { status: "SKIPPED", reason: "not-configured" };
    }

    // MAIL_TEST_RECIPIENT is for testing a live site safely: when set, every email goes to
    // that one address instead of the real recipient (the original is noted in the subject).
    const override = (process.env.MAIL_TEST_RECIPIENT || "").trim();
    const realTo = to;
    if (override) { to = override; subject = `[TEST for ${realTo}] ${subject}`; }

    const payload = {
      sender: { email: fromEmail, name: process.env.MAIL_FROM_NAME || undefined },
      to: [{ email: to, name: toName || undefined }],
      subject,
      htmlContent: html,
    };
    if (process.env.MAIL_REPLY_TO) payload.replyTo = { email: process.env.MAIL_REPLY_TO };
    // Extra mail headers (campaign emails carry List-Unsubscribe so mail apps can show an unsubscribe button).
    if (headers && Object.keys(headers).length) payload.headers = headers;

    let res;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "api-key": apiKey, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      const timedOut = err && (err.name === "TimeoutError" || err.name === "AbortError");
      const msg = timedOut
        ? `Brevo did not respond within ${TIMEOUT_MS / 1000} seconds.`
        : `Network error: ${err.message}`;
      await log("FAILED", { error: msg });
      return { status: "FAILED", error: msg };
    }

    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const msg = `Brevo returned ${res.status}: ${(body && (body.message || body.code)) || res.statusText || "error"}`;
      await log("FAILED", { error: msg });
      return { status: "FAILED", error: msg };
    }

    const messageId = body && body.messageId;
    await log("SENT", { providerMessageId: messageId });
    return { status: "SENT", providerMessageId: messageId };
  } catch (err) {
    // Last resort: nothing in here may ever throw into the caller.
    console.error("[email] unexpected error:", err.message);
    try { await log("FAILED", { error: `Unexpected error: ${err.message}` }); } catch (_) { /* ignore */ }
    return { status: "FAILED", error: err.message };
  }
}

module.exports = { sendEmail };
