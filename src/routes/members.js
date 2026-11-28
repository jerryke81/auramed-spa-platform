// Backwards-compatible alias: /api/members/register, /login and /me still work for
// older pages and bookmarks. They are the client-account routes in account.js.
// The admin client list moved to /api/clients, the membership admin to /api/memberships.
module.exports = require("./account");
