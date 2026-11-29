// Percentage coupons: Super Admin management, and "a code can be used once in total" at booking.
const test = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helpers/payHarness");
const { db, pp, call, SUPER, STAFF, CLIENT, reset, requestBody, payDeposit } = H;
const coupons = require("../src/lib/coupons");

test.before(H.listen);
test.after(H.close);

const NOT_USABLE = "That code is not valid or has already been used.";
const quote = (code, token = CLIENT()) => call("POST", "/api/payments/quote", { token, body: { treatmentId: "t1", couponCode: code } });
const start = (code, token = CLIENT()) => call("POST", "/api/payments/deposit/start", { token, body: requestBody({ couponCode: code }) });

// ---------- management (Super Admin only) ----------

test("the Super Admin creates, lists, edits and deactivates coupons; codes are kept in upper case", async () => {
  reset();
  const made = await call("POST", "/api/coupons", { token: SUPER(), body: { code: "  spring-10 ", percent: 10 } });
  assert.equal(made.status, 201);
  assert.deepEqual([made.json.code, made.json.percent, made.json.isActive, made.json.status], ["SPRING-10", 10, true, "ACTIVE"]);
  const id = made.json.id;
  const edited = await call("PATCH", `/api/coupons/${id}`, { token: SUPER(), body: { percent: 15, code: "SPRING-15" } });
  assert.deepEqual([edited.status, edited.json.code, edited.json.percent], [200, "SPRING-15", 15]);
  const off = await call("PATCH", `/api/coupons/${id}`, { token: SUPER(), body: { isActive: false } });
  assert.deepEqual([off.json.isActive, off.json.status], [false, "INACTIVE"]);
  const on = await call("PATCH", `/api/coupons/${id}`, { token: SUPER(), body: { isActive: true } });
  assert.equal(on.json.status, "ACTIVE");
  const list = await call("GET", "/api/coupons", { token: SUPER() });
  assert.equal(list.json.length, 1);
  assert.equal(list.json[0].code, "SPRING-15");
});

test("coupon input is validated: code shape, whole percentage 1 to 100, no duplicates, no empty edits", async () => {
  reset();
  const post = (body) => call("POST", "/api/coupons", { token: SUPER(), body });
  assert.equal((await post({ code: "ab", percent: 10 })).status, 400);
  assert.equal((await post({ code: "has space", percent: 10 })).status, 400);
  assert.equal((await post({ code: "OK-CODE", percent: 0 })).status, 400);
  assert.equal((await post({ code: "OK-CODE", percent: 101 })).status, 400);
  assert.equal((await post({ code: "OK-CODE", percent: 12.5 })).status, 400);
  assert.equal((await post({ code: "OK-CODE", percent: "abc" })).status, 400);
  assert.equal((await post({ code: "OK-CODE", percent: 100 })).status, 201);
  assert.equal((await post({ code: "ok-code", percent: 5 })).status, 409, "the same code in any case is a duplicate");
  const id = db.coupon[0].id;
  assert.equal((await call("PATCH", `/api/coupons/${id}`, { token: SUPER(), body: {} })).status, 400);
  assert.equal((await call("PATCH", `/api/coupons/${id}`, { token: SUPER(), body: { isActive: "yes" } })).status, 400);
  assert.equal((await call("PATCH", "/api/coupons/nope", { token: SUPER(), body: { isActive: false } })).status, 404);
  await post({ code: "OTHER", percent: 5 });
  assert.equal((await call("PATCH", `/api/coupons/${id}`, { token: SUPER(), body: { code: "other" } })).status, 409);
});

test("only the Super Admin can manage coupons: Staff, clients and logged-out callers are refused", async () => {
  reset();
  db.coupon.push({ id: "k1", code: "SAVE20", percent: 20, isActive: true });
  for (const token of [STAFF(), CLIENT(), H.tok("sp1", "SPECIALIST"), undefined]) {
    const want = token ? 403 : 401;
    assert.equal((await call("GET", "/api/coupons", { token })).status, want);
    assert.equal((await call("POST", "/api/coupons", { token, body: { code: "NEWONE", percent: 5 } })).status, want);
    assert.equal((await call("PATCH", "/api/coupons/k1", { token, body: { isActive: false } })).status, want);
  }
  assert.equal(db.coupon.length, 1);
  assert.equal(db.coupon[0].isActive, true);
});

// ---------- applying a coupon ----------

test("a coupon takes its percentage off the treatment price and the deposit is 25% of what is left", async () => {
  reset();
  db.coupon.push({ id: "k1", code: "SAVE20", percent: 20, isActive: true });
  const q = await quote(" save20 ");
  assert.equal(q.status, 200);
  assert.deepEqual([q.json.priceUsd, q.json.discountUsd, q.json.depositUsd, q.json.balanceUsd], ["120.00", "24.00", "24.00", "72.00"]);
  assert.deepEqual(q.json.coupon, { code: "SAVE20", percent: 20 });
  assert.equal(db.coupon[0].reservedUntil, undefined, "quoting does not use the coupon up");
  const s = await start("SAVE20");
  assert.equal(s.json.depositUsd, "24.00");
  assert.equal(pp.orders.get("ORD-1").amount, "24.00");
  assert.equal(db.payment[0].discountCents, 2400);
  assert.equal(db.payment[0].priceCents, 12000);
});

test("an unknown, inactive, used or malformed code all get the same answer, so codes cannot be guessed", async () => {
  reset();
  db.coupon.push({ id: "k1", code: "OFF", percent: 10, isActive: false });
  db.coupon.push({ id: "k2", code: "SPENT", percent: 10, isActive: true, redeemedAt: new Date(), redeemedById: "c2" });
  for (const code of ["NOPE", "OFF", "SPENT", "x", "a b", "'; DROP"]) {
    const r = await quote(code);
    assert.equal(r.status, 400, code);
    assert.equal(r.json.error, NOT_USABLE, code);
  }
  assert.equal((await start("SPENT")).status, 400);
  assert.equal(db.payment.length, 0, "a bad code starts no payment");
  assert.equal((await quote("")).status, 200, "an empty code just means no coupon");
});

// ---------- once in total ----------

test("a coupon is used once in total: after one client pays with it, nobody (including them) can use it again, and we record who and where", async () => {
  reset();
  db.coupon.push({ id: "k1", code: "ONCE", percent: 50, isActive: true });
  const { booking } = await payDeposit({ couponCode: "ONCE" });
  const c = db.coupon[0];
  assert.ok(c.redeemedAt);
  assert.deepEqual([c.redeemedById, c.redeemedForType, c.redeemedForId], ["c1", "BOOKING", booking.id]);
  assert.equal(c.reservedUntil, null);
  assert.equal(db.payment[0].couponId, "k1");
  assert.equal(db.payment[0].amountCents, 1500, "50% off 120.00 is 60.00, and the deposit is 15.00");
  assert.equal((await start("ONCE", CLIENT("c2"))).status, 400, "another client");
  assert.equal((await start("ONCE", CLIENT("c1"))).status, 400, "the same client");
  assert.equal((await quote("once", CLIENT("c2"))).json.error, NOT_USABLE);
  const list = await call("GET", "/api/coupons", { token: SUPER() });
  assert.deepEqual([list.json[0].status, list.json[0].usedBy, list.json[0].usedFor], ["USED", "Amina Otieno", { type: "BOOKING", id: booking.id }]);
  // a used coupon cannot be quietly changed
  assert.equal((await call("PATCH", "/api/coupons/k1", { token: SUPER(), body: { percent: 1 } })).status, 409);
  assert.equal(db.coupon[0].percent, 50);
});

test("two clients racing for the same code: exactly one gets it and only one PayPal order is made", async () => {
  reset();
  db.coupon.push({ id: "k1", code: "RACE", percent: 10, isActive: true });
  const [a, b] = await Promise.all([start("RACE", CLIENT("c1")), start("RACE", CLIENT("c2"))]);
  assert.deepEqual([a.status, b.status].sort(), [201, 400]);
  assert.equal(db.payment.filter((p) => p.status === "PENDING").length, 1, "no second payment is left waiting");
  assert.equal(pp.orders.size, 1);
});

test("the claim itself is atomic: two reservations that both passed the look-up still give the code to only one", async () => {
  reset();
  db.coupon.push({ id: "k1", code: "ATOM", percent: 10, isActive: true });
  const results = await Promise.all([coupons.reserve("ATOM", "pay-1"), coupons.reserve("ATOM", "pay-2"), coupons.reserve("ATOM", "pay-3")]);
  assert.equal(results.filter((r) => r.coupon).length, 1);
  assert.equal(results.filter((r) => r.error === NOT_USABLE).length, 2);
  assert.equal(db.coupon[0].reservedByPaymentId, results.findIndex((r) => r.coupon) === 0 ? "pay-1" : results.findIndex((r) => r.coupon) === 1 ? "pay-2" : "pay-3");
  // and only the holder can spend it
  const holder = db.coupon[0].reservedByPaymentId;
  assert.equal(await coupons.redeem("k1", holder === "pay-1" ? "pay-2" : "pay-1", { memberId: "c1", forType: "BOOKING", forId: "b" }), false);
  assert.equal(await coupons.redeem("k1", holder, { memberId: "c1", forType: "BOOKING", forId: "b" }), true);
  assert.equal(await coupons.redeem("k1", holder, { memberId: "c2", forType: "BOOKING", forId: "b2" }), false, "a second redemption of the same code is refused");
  assert.equal(db.coupon[0].redeemedById, "c1");
});

test("while one client is paying the coupon is held; closing PayPal frees it, and a lapsed hold frees it too", async () => {
  reset();
  db.coupon.push({ id: "k1", code: "HOLD", percent: 10, isActive: true });
  assert.equal((await start("HOLD", CLIENT("c1"))).status, 201);
  assert.equal((await start("HOLD", CLIENT("c2"))).status, 400, "held for the client who is paying");
  await call("GET", "/api/payments/deposit/cancel?token=ORD-1");
  assert.equal(db.coupon[0].reservedUntil, null);
  assert.equal((await start("HOLD", CLIENT("c2"))).status, 201, "free again");
  // the client walks away: the hold lapses by itself
  db.coupon[0].reservedUntil = new Date(Date.now() - 1000);
  const peek = await coupons.peek("HOLD");
  assert.ok(peek.coupon, "a lapsed hold does not lock the coupon forever");
});

test("a failed payment does not use up the coupon", async () => {
  reset();
  db.coupon.push({ id: "k1", code: "TRY", percent: 10, isActive: true });
  await start("TRY");
  H.ctl.failCapture = true;
  await call("GET", "/api/payments/deposit/return?token=ORD-1");
  assert.equal(db.coupon[0].redeemedAt, undefined);
  await H.webhook("PAYMENT.CAPTURE.DENIED", { supplementary_data: { related_ids: { order_id: "ORD-1" } } });
  assert.equal(db.coupon[0].reservedUntil, null);
  H.ctl.failCapture = false;
  assert.equal((await start("TRY", CLIENT("c2"))).status, 201, "someone else can still use it");
});

test("a 100% coupon leaves no deposit: the request is made at once, and the coupon is spent", async () => {
  reset();
  db.coupon.push({ id: "k1", code: "FREE", percent: 100, isActive: true });
  const r = await start("FREE");
  assert.equal(r.status, 201);
  assert.equal(r.json.mode, "NO_DEPOSIT");
  assert.equal(db.booking.length, 1);
  assert.equal(pp.orders.size, 0);
  assert.deepEqual([db.coupon[0].redeemedById, db.coupon[0].redeemedForType, db.coupon[0].redeemedForId], ["c1", "BOOKING", db.booking[0].id]);
  assert.equal((await start("FREE", CLIENT("c2"))).status, 400);
});

test("a declined request refunds the deposit but the coupon stays used (a code is used once, whatever happens next)", async () => {
  reset();
  db.coupon.push({ id: "k1", code: "ONCE", percent: 20, isActive: true });
  const { booking } = await payDeposit({ couponCode: "ONCE" });
  await call("PATCH", `/api/bookings/${booking.id}/decline`, { token: SUPER() });
  assert.equal(pp.refunds[0].amount, "24.00");
  assert.ok(db.coupon[0].redeemedAt);
  assert.equal((await quote("ONCE", CLIENT("c2"))).json.error, NOT_USABLE);
});

test("coupons do nothing while payments are off", async () => {
  reset({ payments: false });
  db.coupon.push({ id: "k1", code: "SAVE20", percent: 20, isActive: true });
  assert.equal((await quote("SAVE20")).status, 404);
  const direct = await call("POST", "/api/bookings", { token: CLIENT(), body: requestBody({ couponCode: "SAVE20" }) });
  assert.equal(direct.status, 201);
  assert.equal(db.coupon[0].redeemedAt, undefined, "an ordinary request never touches a coupon");
});

test("the coupon module itself: code normalising and percentage rules", () => {
  assert.equal(coupons.normalizeCode("  Summer_25 "), "SUMMER_25");
  assert.equal(coupons.validCode("AB"), false);
  assert.equal(coupons.validCode("A".repeat(41)), false);
  assert.equal(coupons.validCode("GOOD-1"), true);
  assert.equal(coupons.validPercent(1), true);
  assert.equal(coupons.validPercent(100), true);
  assert.equal(coupons.validPercent(0), false);
  assert.equal(coupons.validPercent(2.5), false);
});
