// The one place unexpected errors become responses. Prisma's own errors are turned into the answer a
// person expects instead of a bare 500, and nothing sensitive is ever logged (see safeLog).
const { describeError } = require("./safeLog");

// P2025: the row to update or delete does not exist.
// P2003: a link to another record blocks the change (for example deleting something still in use).
// P2000: a value is too long for its column.
function errorHandler(err, req, res, next) { // eslint-disable-line no-unused-vars
  if (err && err.type === "entity.parse.failed") return res.status(400).json({ error: "That request could not be read." });
  const code = err && err.code;
  if (code === "P2025") return res.status(404).json({ error: "We could not find that item. It may already have been deleted." });
  if (code === "P2003") return res.status(409).json({ error: "This item is still linked to other records, so it cannot be changed or deleted." });
  if (code === "P2000") return res.status(400).json({ error: "One of the values is too long. Please shorten it and try again." });
  console.error(describeError(err));
  res.status(500).json({ error: "Internal server error" });
}

module.exports = { errorHandler };
