// Password rules and reset-token helpers. Passwords and tokens are never logged.
const bcrypt = require("bcryptjs");
const crypto = require("crypto");

const MIN_PASSWORD_LENGTH = 10;
const RESET_TOKEN_TTL_MS = 60 * 60 * 1000; // reset links last one hour

// Returns an error message to show the user, or null when the password is acceptable.
function passwordProblem(pw) {
  if (typeof pw !== "string" || pw.length < MIN_PASSWORD_LENGTH) {
    return `Please choose a password of at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  if (pw.length > 200) return "That password is too long.";
  return null;
}

const hashPassword = (pw) => bcrypt.hash(pw, 10);
const checkPassword = (pw, hash) => bcrypt.compare(pw, hash);

// The emailed token is random; only its SHA-256 hash is stored.
function newResetToken() {
  const token = crypto.randomBytes(32).toString("hex");
  return { token, tokenHash: hashToken(token) };
}
function hashToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

module.exports = {
  MIN_PASSWORD_LENGTH, RESET_TOKEN_TTL_MS, passwordProblem, hashPassword, checkPassword, newResetToken, hashToken,
};
