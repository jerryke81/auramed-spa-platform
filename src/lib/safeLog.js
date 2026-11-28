// Error descriptions that are safe to print. Prisma and body-parser errors can carry the
// request data in their message (for example the arguments of a failed create, or a snippet
// of a malformed JSON body), and questionnaire answers are health data that must never
// reach the console. So for those errors only the name and code are logged.
function describeError(err) {
  if (!err) return "unknown error";
  const name = err.name || "Error";
  if (name.startsWith("PrismaClient") || err.type === "entity.parse.failed" || err.code === "P2002" || /^P\d{4}$/.test(String(err.code || ""))) {
    return `${name}${err.code ? " " + err.code : ""} (details withheld)`;
  }
  return err.stack || `${name}: ${err.message}`;
}

module.exports = { describeError };
