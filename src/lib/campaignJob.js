// The weekly job. Every half hour it asks the campaign whether anything is due. The campaign decides (switch on, it is
// Monday 10:00 Central or later and this week has not run, or an earlier run is unfinished), takes its lock, and sends
// up to the daily limit. Set CAMPAIGN_JOB=off to keep a copy of the app (for example a local one) from running it.
const campaign = require("./campaign");
const { describeError } = require("./safeLog");

const EVERY_MS = 30 * 60 * 1000;

function start() {
  if (String(process.env.CAMPAIGN_JOB || "").toLowerCase() === "off") return null;
  const run = () => campaign.tick().catch((err) => console.error("[campaign] weekly job:", describeError(err)));
  const first = setTimeout(run, 60 * 1000); // shortly after start-up, in case the app was down on Monday
  const timer = setInterval(run, EVERY_MS);
  first.unref(); timer.unref();
  return timer;
}

module.exports = { start, EVERY_MS };
