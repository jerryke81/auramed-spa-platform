// The 50 states plus the District of Columbia, each with a distance zone from Kansas City and
// the flat rate that goes with that zone.
//
// THE RATES ARE ESTIMATES. They are not from UPS, FedEx, DHL or any other carrier, and they are
// not quotes. They exist so the shop has a sensible starting point, and every seeded row is
// labelled "Estimate, replace with carrier rate" in the admin so nobody mistakes them for real
// pricing. Replace them with a carrier chart (admin > Shipping Regions > Paste carrier chart).
//
// Zones are straight-line distance bands from Kansas City, nothing more:
//   1  Kansas and Missouri themselves
//   2  the states next to them
//   3  the next band out
//   4  the eastern seaboard, the south east and the mountain west
//   5  Alaska, Hawaii, the Pacific coast and the far north east
//
// Territories are deliberately NOT here: Puerto Rico, the U.S. Virgin Islands, Guam, American
// Samoa, the Northern Mariana Islands and the military post offices (AA, AE, AP) each need their
// own carrier treatment and were not asked for. See ZONE_NOTE and TERRITORIES below.

const RATE_NOTE = "Estimate, replace with carrier rate";

// zone -> flat rate in cents
const ZONE_RATES_CENTS = {
  1: 800,   // $8.00
  2: 1100,  // $11.00
  3: 1500,  // $15.00
  4: 1900,  // $19.00
  5: 2400,  // $24.00
};

const ZONE_LABELS = {
  1: "Zone 1, Kansas and Missouri",
  2: "Zone 2, neighbouring states",
  3: "Zone 3, one band out",
  4: "Zone 4, eastern seaboard, south east and mountain west",
  5: "Zone 5, Alaska, Hawaii, Pacific coast and far north east",
};

// code, name, zone. 51 rows.
const STATES = [
  // Zone 1
  ["KS", "Kansas", 1],
  ["MO", "Missouri", 1],
  // Zone 2: the states bordering Kansas or Missouri
  ["NE", "Nebraska", 2],
  ["IA", "Iowa", 2],
  ["OK", "Oklahoma", 2],
  ["AR", "Arkansas", 2],
  ["IL", "Illinois", 2],
  ["CO", "Colorado", 2],
  // Zone 3
  ["MN", "Minnesota", 3],
  ["WI", "Wisconsin", 3],
  ["IN", "Indiana", 3],
  ["KY", "Kentucky", 3],
  ["TN", "Tennessee", 3],
  ["MS", "Mississippi", 3],
  ["LA", "Louisiana", 3],
  ["TX", "Texas", 3],
  ["NM", "New Mexico", 3],
  ["WY", "Wyoming", 3],
  ["SD", "South Dakota", 3],
  ["ND", "North Dakota", 3],
  ["MI", "Michigan", 3],
  ["OH", "Ohio", 3],
  // Zone 4
  ["AL", "Alabama", 4],
  ["GA", "Georgia", 4],
  ["FL", "Florida", 4],
  ["SC", "South Carolina", 4],
  ["NC", "North Carolina", 4],
  ["VA", "Virginia", 4],
  ["WV", "West Virginia", 4],
  ["PA", "Pennsylvania", 4],
  ["NY", "New York", 4],
  ["MD", "Maryland", 4],
  ["DE", "Delaware", 4],
  ["NJ", "New Jersey", 4],
  ["DC", "District of Columbia", 4],
  ["MT", "Montana", 4],
  ["ID", "Idaho", 4],
  ["UT", "Utah", 4],
  ["AZ", "Arizona", 4],
  ["NV", "Nevada", 4],
  // Zone 5
  ["AK", "Alaska", 5],
  ["HI", "Hawaii", 5],
  ["CA", "California", 5],
  ["OR", "Oregon", 5],
  ["WA", "Washington", 5],
  ["ME", "Maine", 5],
  ["NH", "New Hampshire", 5],
  ["VT", "Vermont", 5],
  ["MA", "Massachusetts", 5],
  ["RI", "Rhode Island", 5],
  ["CT", "Connecticut", 5],
];

// Not seeded, listed so it is clear they were considered rather than forgotten.
const TERRITORIES = [
  ["PR", "Puerto Rico"],
  ["VI", "U.S. Virgin Islands"],
  ["GU", "Guam"],
  ["AS", "American Samoa"],
  ["MP", "Northern Mariana Islands"],
  ["AA", "Armed Forces Americas"],
  ["AE", "Armed Forces Europe"],
  ["AP", "Armed Forces Pacific"],
];

const LIST = STATES.map(([code, name, zone]) => ({
  code,
  name,
  zone,
  rateCents: ZONE_RATES_CENTS[zone],
}));

const BY_CODE = new Map(LIST.map((s) => [s.code, s]));
const BY_NAME = new Map(LIST.map((s) => [s.name.toLowerCase(), s]));
const TERRITORY_CODES = new Set(TERRITORIES.map(([c]) => c));
const TERRITORY_NAMES = new Set(TERRITORIES.map(([, n]) => n.toLowerCase()));

// A few ways people write them, so a pasted chart does not fail on a spelling.
const ALIASES = {
  "washington dc": "DC",
  "washington, d.c.": "DC",
  "washington d.c.": "DC",
  "district of columbia (dc)": "DC",
  "d.c.": "DC",
  dc: "DC",
};

const normalise = (v) =>
  String(v == null ? "" : v)
    .replace(/ /g, " ")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();

// A state name or a 2-letter code -> the state, or null. Never guesses.
function findState(value) {
  const v = normalise(value);
  if (!v) return null;
  if (/^[a-z]{2}$/.test(v) && BY_CODE.has(v.toUpperCase())) return BY_CODE.get(v.toUpperCase());
  if (BY_NAME.has(v)) return BY_NAME.get(v);
  if (ALIASES[v]) return BY_CODE.get(ALIASES[v]) || null;
  // "Kansas (KS)" and "KS - Kansas"
  const paren = /^(.+?)\s*\(([a-z]{2})\)$/.exec(v);
  if (paren && BY_CODE.has(paren[2].toUpperCase())) return BY_CODE.get(paren[2].toUpperCase());
  const dashed = /^([a-z]{2})\s*[-–]\s*(.+)$/.exec(v);
  if (dashed && BY_CODE.has(dashed[1].toUpperCase())) return BY_CODE.get(dashed[1].toUpperCase());
  return null;
}

// Was this row a territory we deliberately do not carry? Worth saying so rather than just
// calling it unmatched.
function isTerritory(value) {
  const v = normalise(value);
  return (/^[a-z]{2}$/.test(v) && TERRITORY_CODES.has(v.toUpperCase())) || TERRITORY_NAMES.has(v);
}

module.exports = {
  RATE_NOTE, ZONE_RATES_CENTS, ZONE_LABELS, STATES, TERRITORIES,
  LIST, BY_CODE, findState, isTerritory, normalise,
};
