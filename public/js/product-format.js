/**
 * Shared product formatting for every page that lists or shows a product:
 * the shop grid, the product page and the admin product table.
 *
 *   ProductFormat.shortDescription(text)  cuts a listing description to 25 words and adds an ellipsis.
 *                                         The full text is only ever shown on the product's own page.
 *   ProductFormat.measurement(product)    "50 ml" from the optional size and unit, or "" when
 *                                         neither has been set. Falls back to the older
 *                                         weightValue/weightUnit pair for products saved before
 *                                         the measurement fields existed.
 *   ProductFormat.UNITS                   the unit list, in the order the admin dropdown shows it.
 */
(function (root) {
  // Stored code, the short form shown to clients, and the full name used in the admin dropdown.
  var UNITS = [
    { code: "mg", short: "mg", label: "Milligram" },
    { code: "g", short: "g", label: "Gram" },
    { code: "kg", short: "kg", label: "Kilogram" },
    { code: "t", short: "t", label: "Tonne" },
    { code: "lb", short: "lb", label: "Pound" },
    { code: "ml", short: "ml", label: "Millilitre" },
    { code: "l", short: "l", label: "Litre" },
  ];

  var WORD_LIMIT = 25;

  // The three units the older weightUnit column used, mapped onto the new codes.
  var LEGACY_UNITS = { KG: "kg", LITER: "l", GRAMS: "g" };

  function unitOf(code) {
    if (code == null) return null;
    var want = String(code).trim().toLowerCase();
    for (var i = 0; i < UNITS.length; i++) if (UNITS[i].code === want) return UNITS[i];
    return null;
  }

  // Trailing zeros are dropped, so 50 shows as "50" and 1.5 as "1.5".
  function number(value) {
    var n = typeof value === "number" ? value : parseFloat(value);
    if (!isFinite(n)) return null;
    return String(Math.round(n * 1000) / 1000);
  }

  function measurement(product) {
    var p = product || {};
    var size = p.sizeValue, code = p.unit;
    if (size == null || String(size).trim() === "" || !unitOf(code)) {
      // Nothing saved in the measurement fields: fall back to the older weight columns.
      size = p.weightValue;
      code = LEGACY_UNITS[String(p.weightUnit || "").toUpperCase()] || p.weightUnit;
    }
    var unit = unitOf(code);
    var n = number(size);
    if (n === null || !unit) return "";
    return n + " " + unit.short;
  }

  // 25 words at most. Whitespace is collapsed first so a line break does not count as a word.
  function shortDescription(text, limit) {
    var max = limit == null ? WORD_LIMIT : limit;
    var words = String(text == null ? "" : text).replace(/\s+/g, " ").trim();
    if (!words) return "";
    var parts = words.split(" ");
    if (parts.length <= max) return words;
    return parts.slice(0, max).join(" ") + "...";
  }

  root.ProductFormat = {
    UNITS: UNITS,
    WORD_LIMIT: WORD_LIMIT,
    LEGACY_UNITS: LEGACY_UNITS,
    unitOf: unitOf,
    measurement: measurement,
    shortDescription: shortDescription,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = root.ProductFormat;
})(typeof window !== "undefined" ? window : globalThis);
