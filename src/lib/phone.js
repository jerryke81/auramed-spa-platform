// Phone numbers typed in different formats ("+1 (913) 555-0101", "913.555.0101", "1-913-555-0101") must match.
// normalizePhone keeps digits only, drops a leading international "00" (when a country code follows),
// and drops a leading US/Canada "1" in front of a 10-digit number. Two numbers match when they are equal, or when both have at least 10 digits and
// their last 10 digits are equal (so "+1 913 555 0101" matches "913 555 0101").
// Limit: a local-format number with a leading zero does not match its international form (0722... vs 254722...);
// those end up unmatched and staff match them by hand.
function normalizePhone(raw) {
  let d = String(raw == null ? "" : raw).replace(/\D/g, "");
  // "00" is the international dialling prefix only when a country code (1 to 9) follows it. A number that
  // genuinely starts 000 is left alone, so the same number typed with or without "+1" normalises the same way.
  d = d.replace(/^00(?=[1-9])/, "");
  if (d.length === 11 && d.startsWith("1")) d = d.slice(1);
  return d;
}

function phonesMatch(a, b) {
  const x = normalizePhone(a), y = normalizePhone(b);
  if (!x || !y) return false;
  if (x === y) return true;
  return x.length >= 10 && y.length >= 10 && x.slice(-10) === y.slice(-10);
}

// A phone number worth recording: at least 7 digits and not absurdly long.
const isUsablePhone = (raw) => { const n = normalizePhone(raw); return n.length >= 7 && n.length <= 15; };

module.exports = { normalizePhone, phonesMatch, isUsablePhone };
