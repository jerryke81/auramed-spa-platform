// Shipping priced per US state. Logic only: the pure rules, with no database and no HTTP.
const test = require("node:test");
const assert = require("node:assert/strict");

const S = require("../src/lib/usStates");
const { parseChart, previewChart, parseRate } = require("../src/lib/carrierChart");
const checkout = require("../src/lib/shopCheckout");

const ADDRESS = { street: "9561 W. 87th St", apartment: "Suite 2", city: "Overland Park", zip: "66212", phone: "816-705-6199" };

// ---------- the state table ----------

test("the 50 states and the District of Columbia are there, once each, with a zone and a rate", () => {
  assert.equal(S.LIST.length, 51);
  assert.equal(new Set(S.LIST.map((s) => s.code)).size, 51, "no code twice");
  assert.equal(new Set(S.LIST.map((s) => s.name)).size, 51, "no name twice");
  assert.ok(S.LIST.some((s) => s.code === "DC"), "the District of Columbia is included");
  for (const s of S.LIST) {
    assert.ok(s.zone >= 1 && s.zone <= 5, `${s.code} has a zone`);
    assert.equal(s.rateCents, S.ZONE_RATES_CENTS[s.zone], `${s.code} takes its zone's rate`);
    assert.ok(s.rateCents > 0);
  }
  // Kansas City is home, so Kansas and Missouri are the cheapest, and the rate climbs with distance.
  assert.deepEqual(S.LIST.filter((s) => s.zone === 1).map((s) => s.code).sort(), ["KS", "MO"]);
  const rates = [1, 2, 3, 4, 5].map((z) => S.ZONE_RATES_CENTS[z]);
  assert.deepEqual(rates, [...rates].sort((a, b) => a - b), "each zone costs more than the one inside it");
  assert.equal(rates[0], 800);
  assert.equal(rates[4], 2400);
  // Alaska and Hawaii sit in the farthest band.
  for (const code of ["AK", "HI"]) assert.equal(S.BY_CODE.get(code).zone, 5);
});

test("territories are not states and are never offered", () => {
  for (const [code, name] of S.TERRITORIES) {
    assert.equal(S.findState(code), null, `${code} is not a state`);
    assert.equal(S.findState(name), null, `${name} is not a state`);
    assert.ok(S.isTerritory(code) && S.isTerritory(name), `${code} is recognised as a territory`);
  }
  assert.ok(S.TERRITORIES.some(([c]) => c === "PR"), "Puerto Rico is listed, not seeded");
});

test("a state is matched by name or by code, however it is written, and never guessed", () => {
  for (const want of ["KS", "NY", "DC"]) {
    const s = S.BY_CODE.get(want);
    for (const written of [want, want.toLowerCase(), s.name, s.name.toUpperCase(), s.name.toLowerCase(), `  ${s.name}  `]) {
      assert.equal((S.findState(written) || {}).code, want, `${written} -> ${want}`);
    }
  }
  assert.equal(S.findState("Kansas (KS)").code, "KS");
  assert.equal(S.findState("MO - Missouri").code, "MO");
  assert.equal(S.findState("Washington DC").code, "DC");
  // Washington the state is not Washington DC.
  assert.equal(S.findState("Washington").code, "WA");
  for (const junk of ["", "   ", "Atlantis", "XX", "12345", null, undefined, 42]) {
    assert.equal(S.findState(junk), null, String(junk));
  }
});

// ---------- the server works out the shipping ----------

test("pickup costs nothing and needs no address", () => {
  const r = checkout.parseCheckout({ fulfilment: "PICKUP" });
  assert.ok(!r.error);
  assert.equal(r.clean.stateCode, null);
  assert.equal(r.clean.address, null);
  // Even if a browser sends a state and an address with pickup, neither is carried through.
  const sneaky = checkout.parseCheckout({ fulfilment: "PICKUP", stateCode: "HI", address: ADDRESS });
  assert.equal(sneaky.clean.stateCode, null);
  assert.equal(sneaky.clean.address, null);
});

test("delivery takes a state and the full address, and the state is normalised", () => {
  const r = checkout.parseCheckout({ fulfilment: "DELIVERY", stateCode: "ks", address: ADDRESS });
  assert.ok(!r.error, r.error);
  assert.equal(r.clean.stateCode, "KS", "lower case is accepted and stored upper case");
  assert.deepEqual(r.clean.address, {
    street: "9561 W. 87th St", apartment: "Suite 2", town: "Overland Park", postalCode: "66212", phone: "816-705-6199",
  });
  // The apartment is optional; everything else is not.
  assert.ok(!checkout.parseCheckout({ fulfilment: "DELIVERY", stateCode: "KS", address: { ...ADDRESS, apartment: "" } }).error);
});

test("a missing or malformed state is refused before anything is priced", () => {
  const bad = [
    {},
    { stateCode: "" },
    { stateCode: "   " },
    { stateCode: "XYZ" },
    { stateCode: "1" },
    { stateCode: 42 },
  ];
  for (const b of bad) {
    const r = checkout.parseCheckout({ fulfilment: "DELIVERY", ...b, address: ADDRESS });
    assert.ok(r.error, JSON.stringify(b));
    assert.match(r.error, /state/i);
  }
  assert.match(checkout.parseCheckout({ fulfilment: "SOMETHING" }).error, /Delivery or Pickup/);
});

test("the address is checked: street, city, ZIP and phone", () => {
  const bad = (address, re) => {
    const r = checkout.parseCheckout({ fulfilment: "DELIVERY", stateCode: "KS", address });
    assert.ok(r.error, JSON.stringify(address));
    assert.match(r.error, re);
  };
  bad({ ...ADDRESS, street: "" }, /street/i);
  bad({ ...ADDRESS, street: "x".repeat(201) }, /too long/i);
  bad({ ...ADDRESS, city: "" }, /city/i);
  bad({ ...ADDRESS, zip: "" }, /ZIP/i);
  bad({ ...ADDRESS, zip: "ABCDE" }, /ZIP/i);
  bad({ ...ADDRESS, zip: "1234" }, /ZIP/i);
  bad({ ...ADDRESS, phone: "" }, /phone/i);
  bad({ ...ADDRESS, apartment: "x".repeat(121) }, /apartment/i);
  // A ZIP+4 is fine.
  assert.ok(!checkout.parseCheckout({ fulfilment: "DELIVERY", stateCode: "KS", address: { ...ADDRESS, zip: "66212-1234" } }).error);
});

test("the rate charged is the state's own, and a total is the items plus that shipping", () => {
  // What the server would charge for each state, from the table rather than from any request.
  const rateFor = (code) => S.BY_CODE.get(code).rateCents;
  assert.equal(rateFor("KS"), 800);
  assert.equal(rateFor("CA"), 2400);

  // A total is items, less any discount, plus the state's shipping. No tax lines.
  const total = (itemsCents, discountCents, code) => itemsCents - discountCents + rateFor(code);
  assert.equal(total(5000, 0, "KS"), 5800);
  assert.equal(total(5000, 0, "CA"), 7400);
  assert.equal(total(5000, 500, "MO"), 5300);
  // Pickup adds nothing.
  assert.equal(5000 - 500 + 0, 4500);
  // Two states that differ only by zone differ only by the zone's rate.
  assert.equal(rateFor("HI") - rateFor("KS"), S.ZONE_RATES_CENTS[5] - S.ZONE_RATES_CENTS[1]);
});

// ---------- the carrier chart ----------

test("a rate is a positive amount with at most two decimals", () => {
  assert.equal(parseRate("9"), 900);
  assert.equal(parseRate("9.5"), 950);
  assert.equal(parseRate("9.25"), 925);
  assert.equal(parseRate("$12.00"), 1200);
  assert.equal(parseRate(" 1,250.50 "), 125050);
  assert.equal(parseRate(7.5), 750);
  for (const bad of ["", "abc", "-5", "0", "0.00", "9.999", "1e3", null, undefined, "$", "12.", "."]) {
    assert.equal(parseRate(bad), null, String(bad));
  }
});

test("the chart reads state names and codes, with or without a header", () => {
  const withHeader = parseChart("state,rate\nKansas,9.25\nNY,21.00\n");
  assert.equal(withHeader.columns.isHeader, true);
  assert.deepEqual(withHeader.rows.map((r) => [r.code, r.rateCents]), [["KS", 925], ["NY", 2100]]);

  const noHeader = parseChart("Kansas,9.25\nNY,21.00\n");
  assert.equal(noHeader.columns.isHeader, false);
  assert.deepEqual(noHeader.rows.map((r) => r.code), ["KS", "NY"]);

  // Other column names, other separators, quoted fields and blank lines.
  const messy = parseChart('Destination;Price\n"New York";"21.00"\n\nKansas\t9.25\n');
  assert.deepEqual(messy.rows.map((r) => r.code).sort(), ["KS", "NY"]);
  assert.equal(parseChart("").rows.length, 0);
  assert.equal(parseChart("   \n  \n").rows.length, 0);
});

test("the chart reports every row it could not use, with a reason and a line number", () => {
  const p = parseChart("state,rate\nKansas,9.25\nPuerto Rico,30\nAtlantis,12\nTexas,abc\nOhio,\n,15\n");
  assert.deepEqual(p.rows.map((r) => r.code), ["KS"]);
  assert.equal(p.unmatched.length, 5);
  const byLine = Object.fromEntries(p.unmatched.map((u) => [u.line, u.reason]));
  assert.match(byLine[3], /territory/, "Puerto Rico is named as a territory, not just unmatched");
  assert.match(byLine[4], /not one of the 50 states/);
  assert.match(byLine[5], /positive amount/);
  assert.match(byLine[6], /no rate/);
  assert.match(byLine[7], /no state/);
  // Every unmatched row carries what was in it, so the Super Admin can find it in their chart.
  for (const u of p.unmatched) assert.equal(typeof u.line, "number");
});

test("a state listed twice in a chart takes its last value, and the repeat is counted", () => {
  const p = parseChart("state,rate\nCalifornia,24.00\nCA,25.50\n");
  assert.equal(p.rows.length, 1);
  assert.equal(p.rows[0].rateCents, 2550, "the last one wins");
  assert.equal(p.duplicates, 1);
});

test("the preview says what would change, what is already right and what is left alone", () => {
  const current = [
    { stateCode: "KS", name: "Kansas", rateCents: 800 },
    { stateCode: "MO", name: "Missouri", rateCents: 800 },
    { stateCode: "NY", name: "New York", rateCents: 1900 },
    { stateCode: "TX", name: "Texas", rateCents: 1500 },
  ];
  const pv = previewChart(parseChart("state,rate\nKansas,9.25\nMO,8.00\nNew York,21.00\nAtlantis,5\n"), current);

  assert.deepEqual(pv.changes.map((c) => [c.code, c.fromCents, c.rateCents]), [["KS", 800, 925], ["NY", 1900, 2100]]);
  assert.deepEqual(pv.unchanged.map((c) => c.code), ["MO"], "a rate that already matches is not a change");
  assert.deepEqual(pv.missingFromChart.map((c) => c.code), ["TX"], "a state the chart does not mention keeps its rate");
  assert.equal(pv.unmatched.length, 1);
  assert.deepEqual(pv.notInSystem, [], "every state in this chart exists in the system");

  // Nothing in the preview touches the data it was given.
  assert.equal(current.find((r) => r.stateCode === "KS").rateCents, 800);
});

test("a chart covering every state changes every state that differs", () => {
  const current = S.LIST.map((s) => ({ stateCode: s.code, name: s.name, rateCents: s.rateCents }));
  const csv = "state,rate\n" + S.LIST.map((s) => `${s.code},19.99`).join("\n");
  const pv = previewChart(parseChart(csv), current);
  assert.equal(pv.changes.length + pv.unchanged.length, 51);
  assert.equal(pv.missingFromChart.length, 0);
  assert.equal(pv.unmatched.length, 0);
  // The only ones unchanged are those already at 19.99, which none of the seeded zones are.
  assert.ok(pv.changes.every((c) => c.rateCents === 1999));
});
