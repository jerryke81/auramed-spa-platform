// The appointment-reminder job. Every 12 minutes it asks reminders.tick() what is due and sends
// it. The offsets, the duplicate guard and the skip rules all live in reminders.js.
// Set REMINDER_JOB=off to stop a copy of the app (a local one, for example) from sending.
const reminders = require("./reminders");
const { describeError } = require("./safeLog");

const EVERY_MS = 12 * 60 * 1000;
const FIRST_RUN_MS = 45 * 1000; // shortly after start-up, in case the app was down when one fell due

function start() {
  if (String(process.env.REMINDER_JOB || "").toLowerCase() === "off") {
    console.log("[reminders] job is off (REMINDER_JOB=off)");
    return null;
  }
  const run = () =>
    reminders
      .tick()
      .then((s) => {
        // Only say something when there was something to do, so the log stays readable.
        if (s && s.claimed) console.log(`[reminders] sent ${s.sent}, failed ${s.failed}, skipped ${s.skipped} of ${s.considered} upcoming bookings`);
      })
      .catch((err) => console.error("[reminders] job:", describeError(err)));

  const first = setTimeout(run, FIRST_RUN_MS);
  const timer = setInterval(run, EVERY_MS);
  first.unref();
  timer.unref();
  console.log(`[reminders] job started, every ${EVERY_MS / 60000} minutes`);
  return timer;
}

module.exports = { start, EVERY_MS, FIRST_RUN_MS };
