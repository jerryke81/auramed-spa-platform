// Shipping regions, shop checkout and the admin Orders page. PayPal and Brevo are mocked (test/helpers/payHarness.js):
// no network, no real mail, no real money.
const test = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helpers/payHarness");
const { db, pp, ctl, call, SUPER, STAFF, CLIENT, reset, settle, webhook } = H;

test.before(H.listen);
test.after(H.close);

const ADDRESS = { street: "9561 W. 87th St", apartment: "Suite 2", city: "Overland Park", zip: "66212", phone: "816-705-6199" };
// What the API gives back for that address: the stored names, plus the state it was priced from.
const addressAsStored = (stateCode) => ({
  street: ADDRESS.street, apartment: ADDRESS.apartment, town: ADDRESS.city,
  postalCode: ADDRESS.zip, stateCode, phone: ADDRESS.phone,
});

function seed(opts) {
  reset(opts);
  db.product.push(
    { id: "p1", name: "Vitamin C Serum", priceUsd: 45, stock: null, images: "[]" },   // stock not counted
    { id: "p2", name: "Rose Cleanser", priceUsd: 19.99, stock: 3, images: "[]" },
    { id: "p3", name: "Night Cream", priceUsd: 10, stock: 0, images: "[]" },          // sold out
  );
  // Shipping is priced per US state from Kansas City. r3 is an older free-text region, kept but
  // inactive, which is exactly what the migration does to the ones that are not states.
  db.shippingRegion.push(
    { id: "r1", name: "Kansas", stateCode: "KS", zone: 1, rateCents: 750, isActive: true },
    { id: "r2", name: "California", stateCode: "CA", zone: 5, rateCents: 1500, isActive: true },
    { id: "r3", name: "Hawaii", stateCode: "HI", zone: 5, rateCents: 400, isActive: false },
    { id: "r4", name: "Old Route", stateCode: null, zone: null, rateCents: 400, isActive: false },
  );
}
const add = (productId, quantity = 1, token = CLIENT()) => call("POST", "/api/products/cart/add", { token, body: { productId, quantity } });
const cart = (token = CLIENT()) => call("GET", "/api/products/cart", { token });
const delivery = (over = {}) => ({ fulfilment: "DELIVERY", stateCode: "KS", address: ADDRESS, ...over });
const start = (body, token = CLIENT()) => call("POST", "/api/shop/checkout/start", { token, body });
const quote = (body, token = CLIENT()) => call("POST", "/api/shop/checkout/quote", { token, body });
// A paid order, the real way: cart, start, PayPal return.
async function paidOrder(body = delivery(), fill = async () => { await add("p1", 2); await add("p2", 1); }) {
  await fill();
  const s = await start(body);
  assert.equal(s.status, 201, JSON.stringify(s.json));
  const orderId = [...pp.orders.keys()].pop();
  const ret = await call("GET", "/api/shop/checkout/return?token=" + orderId);
  await settle();
  const placed = db.order.filter((o) => o.status !== "pending");
  return { s, ret, order: placed[placed.length - 1], orderId };
}

// ---------- shipping regions ----------

test("the Super Admin adds, edits and deactivates regions; rates are dollars with up to two decimals", async () => {
  seed();
  db.shippingRegion.length = 0;
  const made = await call("POST", "/api/shipping-regions", { token: SUPER(), body: { name: "  Kisumu ", rateUsd: "7.5" } });
  assert.equal(made.status, 201);
  assert.deepEqual([made.json.name, made.json.rateUsd, made.json.isActive], ["Kisumu", "7.50", true]);
  assert.equal(db.shippingRegion[0].rateCents, 750);
  const id = made.json.id;
  const edit = await call("PATCH", `/api/shipping-regions/${id}`, { token: SUPER(), body: { name: "Kisumu City", rateUsd: 9 } });
  assert.deepEqual([edit.status, edit.json.name, edit.json.rateUsd], [200, "Kisumu City", "9.00"]);
  const off = await call("PATCH", `/api/shipping-regions/${id}`, { token: SUPER(), body: { isActive: false } });
  assert.equal(off.json.isActive, false);
  assert.equal(db.shippingRegion.length, 1, "deactivating never deletes");
  const free = await call("POST", "/api/shipping-regions", { token: SUPER(), body: { name: "Local pickup zone", rateUsd: "0" } });
  assert.equal(free.status, 201, "a free region is allowed");
});

test("region input is validated: name, rate, duplicates, empty edits, unknown ids", async () => {
  seed();
  const post = (body) => call("POST", "/api/shipping-regions", { token: SUPER(), body });
  assert.equal((await post({ name: "", rateUsd: "5" })).status, 400);
  assert.equal((await post({ name: "x".repeat(121), rateUsd: "5" })).status, 400);
  for (const bad of ["", "abc", "-1", "7.555", "1,5", "5 dollars", null, undefined, "1e2", "9999999"]) assert.equal((await post({ name: "New place", rateUsd: bad })).status, 400, "rate " + JSON.stringify(bad));
  assert.equal((await post({ name: "Kansas", rateUsd: "5" })).status, 409, "duplicate name");
  assert.equal((await call("PATCH", "/api/shipping-regions/r1", { token: SUPER(), body: {} })).status, 400);
  assert.equal((await call("PATCH", "/api/shipping-regions/r1", { token: SUPER(), body: { name: "California" } })).status, 409);
  assert.equal((await call("PATCH", "/api/shipping-regions/r1", { token: SUPER(), body: { isActive: "yes" } })).status, 400);
  assert.equal((await call("PATCH", "/api/shipping-regions/nope", { token: SUPER(), body: { isActive: false } })).status, 404);
  assert.equal(db.shippingRegion.find((r) => r.id === "r1").name, "Kansas");
});

test("Staff can only view the regions; clients, specialists and logged-out callers cannot use the admin table", async () => {
  seed();
  const view = await call("GET", "/api/shipping-regions", { token: STAFF() });
  assert.equal(view.status, 200);
  assert.equal(view.json.canEdit, false);
  assert.equal(view.json.regions.length, 4, "Staff see inactive ones too, marked as such");
  assert.equal(view.json.regions.find((r) => r.id === "r3").isActive, false);
  assert.equal((await call("GET", "/api/shipping-regions", { token: SUPER() })).json.canEdit, true);
  assert.equal((await call("POST", "/api/shipping-regions", { token: STAFF(), body: { name: "X", rateUsd: "1" } })).status, 403);
  assert.equal((await call("PATCH", "/api/shipping-regions/r1", { token: STAFF(), body: { rateUsd: "1" } })).status, 403);
  assert.equal(db.shippingRegion.length, 4);
  assert.equal(db.shippingRegion[0].rateCents, 750);
  for (const [token, want] of [[CLIENT(), 403], [H.tok("sp1", "SPECIALIST"), 403], [null, 401]]) {
    assert.equal((await call("GET", "/api/shipping-regions", { token })).status, want);
    assert.equal((await call("POST", "/api/shipping-regions", { token, body: { name: "X", rateUsd: "1" } })).status, want);
  }
});

test("the checkout dropdown lists only ACTIVE regions, with their rates, and updates when one is deactivated", async () => {
  seed();
  const r = await call("GET", "/api/shop/regions", { token: CLIENT() });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.regions, [{ id: "r2", stateCode: "CA", name: "California", rateUsd: "15.00" }, { id: "r1", stateCode: "KS", name: "Kansas", rateUsd: "7.50" }]);
  assert.ok(!r.text.includes("Old Route"), "an inactive region is never offered");
  await call("PATCH", "/api/shipping-regions/r2", { token: SUPER(), body: { isActive: false } });
  assert.deepEqual((await call("GET", "/api/shop/regions", { token: CLIENT() })).json.regions.map((x) => x.name), ["Kansas"]);
  assert.equal((await call("GET", "/api/shop/regions")).status, 401);
  assert.equal((await call("GET", "/api/shop/regions", { token: STAFF() })).status, 403);
});

test("delivery needs a region from that list and a full address; an inactive, unknown or missing region is refused", async () => {
  seed();
  await add("p1");
  for (const [over, label] of [
    [{ stateCode: "HI" }, "inactive state"], [{ stateCode: "ZZ" }, "unknown state"], [{ stateCode: "" }, "no state"], [{ stateCode: undefined }, "state missing"],
    [{ stateCode: { code: "KS" } }, "state as an object"],
  ]) {
    const r = await start(delivery(over));
    assert.equal(r.status, 400, label);
    assert.match(r.json.error, /state/i, label);
  }
  for (const address of [undefined, null, {}, { ...ADDRESS, street: "" }, { ...ADDRESS, city: "  " }, { ...ADDRESS, zip: "" }, { ...ADDRESS, zip: "ABCDE" }, { ...ADDRESS, phone: "" }, { ...ADDRESS, phone: "call me" }, { ...ADDRESS, street: "x".repeat(201) }, { ...ADDRESS, city: "x".repeat(121) }]) {
    assert.equal((await start(delivery({ address }))).status, 400, JSON.stringify(address));
  }
  assert.equal((await start({ fulfilment: "COURIER" })).status, 400);
  assert.equal((await start({})).status, 400);
  assert.equal(db.payment.length, 0);
  assert.equal(pp.orders.size, 0);
});

test("pickup needs no region and no address, and charges no shipping", async () => {
  seed();
  await add("p1");
  const q = await quote({ fulfilment: "PICKUP" });
  assert.equal(q.status, 200);
  assert.deepEqual([q.json.subtotalUsd, q.json.shippingUsd, q.json.totalUsd, q.json.region], ["45.00", "0.00", "45.00", null]);
  const q2 = await quote({ fulfilment: "PICKUP", stateCode: "CA", address: ADDRESS });
  assert.equal(q2.json.shippingUsd, "0.00", "a region sent with a pickup is ignored");
});

// ---------- totals ----------

test("totals are worked out on the server to the cent: items, coupon on the items only, shipping from the chosen region", async () => {
  seed();
  await add("p1", 2); await add("p2", 1); // 90.00 + 19.99
  const d = await quote(delivery());
  assert.deepEqual([d.json.subtotalUsd, d.json.discountUsd, d.json.shippingUsd, d.json.totalUsd], ["109.99", "0.00", "7.50", "117.49"]);
  assert.deepEqual(d.json.items.map((i) => [i.name, i.quantity, i.unitUsd, i.lineUsd]), [["Vitamin C Serum", 2, "45.00", "90.00"], ["Rose Cleanser", 1, "19.99", "19.99"]]);
  assert.equal((await quote(delivery({ stateCode: "CA" }))).json.totalUsd, "124.99");
  assert.equal((await quote({ fulfilment: "PICKUP" })).json.totalUsd, "109.99");
  db.coupon.push({ id: "k1", code: "SAVE10", percent: 10, isActive: true });
  const c = await quote(delivery({ couponCode: "save10" }));
  assert.deepEqual([c.json.discountUsd, c.json.shippingUsd, c.json.totalUsd], ["11.00", "7.50", "106.49"]);
  assert.deepEqual(c.json.coupon, { code: "SAVE10", percent: 10 });
  assert.ok(!JSON.stringify(c.json).toLowerCase().includes("tax"), "no tax lines");
  assert.equal(db.coupon[0].reservedUntil, undefined, "a quote does not use the coupon");
});

test("the amount PayPal is asked for is the server's total, whatever the browser sends", async () => {
  seed();
  await add("p1", 2); await add("p2", 1);
  const s = await start(delivery({ totalUsd: "0.01", totalCents: 1, subtotalUsd: "1", shippingUsd: "0", amount: "0.01", items: [{ productId: "p1", quantity: 1, unitUsd: "0.01" }], priceUsd: "0.01" }));
  assert.equal(s.status, 201);
  assert.equal(pp.orders.get("ORD-1").amount, "117.49");
  assert.equal(pp.orders.get("ORD-1").currency, "USD");
  assert.equal(db.payment[0].amountCents, 11749);
  assert.equal(db.payment[0].kind, "ORDER");
  assert.equal(s.json.totalUsd, "117.49");
  assert.ok(s.json.approvalUrl.startsWith("https://paypal.test/"));
  assert.equal(db.order.filter((o) => o.status !== "pending").length, 0, "no order exists until it is paid");
});

// ---------- paying places the order ----------

test("a paid order is saved with its items and prices at purchase time, shipping, coupon and totals; stock and cart follow", async () => {
  seed();
  db.coupon.push({ id: "k1", code: "SAVE10", percent: 10, isActive: true });
  const { ret, order } = await paidOrder(delivery({ couponCode: "SAVE10" }));
  assert.equal(ret.location, "/cart.html?order=paid");
  assert.ok(order);
  assert.deepEqual([order.status, order.fulfilment, order.memberId], ["NEW", "DELIVERY", "c1"]);
  assert.deepEqual([order.subtotalCents, order.discountCents, order.shippingCents, order.totalCents], [10999, 1100, 750, 10649]);
  assert.deepEqual([order.shippingRegionId, order.shippingRegionName, order.couponId, order.couponCode], ["r1", "Kansas", "k1", "SAVE10"]);
  assert.deepEqual([order.shipStreet, order.shipApartment, order.shipTown, order.shipPostalCode, order.shipStateCode, order.shipPhone],
    [ADDRESS.street, ADDRESS.apartment, ADDRESS.city, ADDRESS.zip, "KS", ADDRESS.phone], "the order keeps the state, the address and what was charged");
  assert.ok(order.placedAt);
  const lines = db.orderItem.filter((i) => i.orderId === order.id);
  assert.deepEqual(lines.map((i) => [i.productName, i.quantity, i.unitCents]), [["Vitamin C Serum", 2, 4500], ["Rose Cleanser", 1, 1999]]);
  const pay = db.payment[0];
  assert.deepEqual([pay.status, pay.orderId, pay.amountCents, pay.draft, pay.captureId], ["PAID", order.id, 10649, null, "CAP-1"]);
  assert.equal(db.product.find((p) => p.id === "p2").stock, 2, "stock went down by what was bought");
  assert.equal(db.product.find((p) => p.id === "p1").stock, null, "an uncounted product stays uncounted");
  assert.deepEqual((await cart()).json.items, [], "the paid items left the cart");
  const k = db.coupon[0];
  assert.deepEqual([!!k.redeemedAt, k.redeemedById, k.redeemedForType, k.redeemedForId], [true, "c1", "ORDER", order.id]);
});

test("later price and region changes never alter a placed order", async () => {
  seed();
  const { order } = await paidOrder();
  db.product.find((p) => p.id === "p1").priceUsd = 999;
  db.product.find((p) => p.id === "p1").name = "Renamed";
  await call("PATCH", "/api/shipping-regions/r1", { token: SUPER(), body: { rateUsd: "50", name: "Kansas (revised)" } });
  const view = await call("GET", `/api/orders/${order.id}`, { token: SUPER() });
  assert.deepEqual([view.json.subtotalUsd, view.json.shippingUsd, view.json.totalUsd, view.json.region], ["109.99", "7.50", "117.49", "Kansas"]);
  assert.deepEqual(view.json.items.map((i) => [i.name, i.unitUsd]), [["Vitamin C Serum", "45.00"], ["Rose Cleanser", "19.99"]]);
});

test("the client is emailed a confirmation and the clinic team a notification, and both are logged", async () => {
  seed();
  await paidOrder();
  const toClient = pp.emails.filter((e) => e.to[0].email === "amina@example.test");
  assert.equal(toClient.length, 1);
  assert.equal(toClient[0].subject, "Your AuraMed order is confirmed");
  const html = toClient[0].htmlContent;
  for (const want of ["Vitamin C Serum", "x 2", "Rose Cleanser", "$109.99", "$7.50", "$117.49", "9561 W. 87th St", "Overland Park", "Suzanne Gunn FNP"]) assert.ok(html.includes(want), "client email has " + want);
  assert.ok(!/\btax\b/i.test(html.replace(/<[^>]+>/g, " ")), "no tax lines");
  // the same recipients as a new booking request: every Super Admin and Staff login
  const staff = pp.emails.filter((e) => e.subject === "A new shop order has been placed");
  assert.deepEqual(staff.map((e) => e.to[0].email).sort(), ["admin@example.test", "staff@example.test"]);
  assert.match(staff[0].htmlContent, /Amina Otieno/);
  assert.match(staff[0].htmlContent, /Vitamin C Serum x 2/);
  assert.match(staff[0].htmlContent, /Delivery, Kansas/);
  assert.ok(!/\$\d/.test(staff[0].htmlContent), "no amounts in the staff email");
  assert.deepEqual(db.emailLog.map((l) => l.type).sort(), ["NEW_ORDER_STAFF", "NEW_ORDER_STAFF", "ORDER_CONFIRMATION"]);
});

test("a pickup order says so in the confirmation, with no shipping charge", async () => {
  seed();
  const { order } = await paidOrder({ fulfilment: "PICKUP" });
  assert.deepEqual([order.fulfilment, order.shippingCents, order.shippingRegionName, order.shipStreet, order.totalCents], ["PICKUP", 0, null, null, 10999]);
  const mail = pp.emails.find((e) => e.subject === "Your AuraMed order is confirmed");
  assert.match(mail.htmlContent, /collect your order from the spa/);
  assert.match(mail.htmlContent, /No charge/);
  assert.equal(pp.orders.get("ORD-1").amount, "109.99");
});

test("the return page, repeats and both webhooks together place ONE order and take the stock once", async () => {
  seed();
  await add("p2", 2);
  await start({ fulfilment: "PICKUP" });
  await Promise.all([
    call("GET", "/api/shop/checkout/return?token=ORD-1"), call("GET", "/api/shop/checkout/return?token=ORD-1"),
    webhook("CHECKOUT.ORDER.APPROVED", { id: "ORD-1" }),
    webhook("PAYMENT.CAPTURE.COMPLETED", { id: "CAP-1", supplementary_data: { related_ids: { order_id: "ORD-1" } } }),
  ]);
  await call("GET", "/api/shop/checkout/return?token=ORD-1");
  await settle();
  assert.equal(db.order.filter((o) => o.status !== "pending").length, 1);
  assert.equal(db.product.find((p) => p.id === "p2").stock, 1, "3 - 2, taken once");
  assert.equal(pp.emails.filter((e) => e.subject === "Your AuraMed order is confirmed").length, 1);
  assert.equal(db.payment.length, 1);
});

test("a declined payment, a closed PayPal page and a wrong captured amount place no order and leave the cart alone", async () => {
  seed();
  await add("p1", 1);
  await start({ fulfilment: "PICKUP" });
  ctl.failCapture = true;
  assert.equal((await call("GET", "/api/shop/checkout/return?token=ORD-1")).location, "/cart.html?order=failed");
  ctl.failCapture = false;
  assert.equal((await call("GET", "/api/shop/checkout/cancel?token=ORD-1")).location, "/cart.html?order=cancelled");
  assert.equal(db.payment[0].status, "EXPIRED");
  assert.equal(db.payment[0].draft, null, "the address is dropped");
  await start({ fulfilment: "PICKUP" });
  ctl.captureAmount = "1.00";
  await call("GET", "/api/shop/checkout/return?token=ORD-2");
  assert.equal(db.payment[1].status, "REVIEW");
  assert.equal(db.order.filter((o) => o.status !== "pending").length, 0);
  assert.equal((await cart()).json.items.length, 1, "the cart is exactly as it was");
});

test("with a 100% coupon on a pickup order there is nothing to pay: the order is placed at once, without PayPal", async () => {
  seed();
  db.coupon.push({ id: "k1", code: "FREE", percent: 100, isActive: true });
  await add("p1", 1);
  const s = await start({ fulfilment: "PICKUP", couponCode: "FREE" });
  assert.equal(s.status, 201);
  assert.equal(s.json.mode, "NO_PAYMENT");
  assert.equal(pp.orders.size, 0);
  assert.equal(db.payment.length, 0);
  const o = db.order.find((x) => x.status === "NEW");
  assert.deepEqual([o.totalCents, o.couponCode], [0, "FREE"]);
  assert.deepEqual([db.coupon[0].redeemedForType, db.coupon[0].redeemedForId], ["ORDER", o.id]);
  assert.deepEqual((await cart()).json.items, []);
});

// ---------- the coupon on an order ----------

test("a coupon on an order is single use: spent once the order is paid, held while paying, freed if the payment fails", async () => {
  seed();
  db.coupon.push({ id: "k1", code: "ONCE", percent: 20, isActive: true });
  await add("p1", 1);
  await start({ fulfilment: "PICKUP", couponCode: "ONCE" });
  assert.ok(db.coupon[0].reservedUntil, "held while the client is paying");
  await add("p1", 1, CLIENT("c2"));
  assert.equal((await start({ fulfilment: "PICKUP", couponCode: "ONCE" }, CLIENT("c2"))).status, 400, "someone else cannot take it while it is held");
  await call("GET", "/api/shop/checkout/cancel?token=ORD-1");
  assert.equal(db.coupon[0].reservedUntil, null, "freed again");
  await start({ fulfilment: "PICKUP", couponCode: "ONCE" });
  await call("GET", "/api/shop/checkout/return?token=ORD-2");
  assert.ok(db.coupon[0].redeemedAt);
  await add("p1", 1);
  const again = await quote({ fulfilment: "PICKUP", couponCode: "ONCE" });
  assert.equal(again.status, 400);
  assert.match(again.json.error, /not valid or has already been used/);
});

// ---------- stock and cart problems ----------

test("an out-of-stock product cannot be added, with a clear message", async () => {
  seed();
  const r = await add("p3");
  assert.equal(r.status, 409);
  assert.equal(r.json.code, "OUT_OF_STOCK");
  assert.match(r.json.error, /Night Cream is out of stock/);
  assert.equal((await cart()).json.items.length, 0);
});

test("the cart flags items that went out of stock, are low, or were removed, each with a clear message, and checkout is refused", async () => {
  seed();
  await add("p1", 1); await add("p2", 3);
  await add("p1", 1);
  db.product.find((p) => p.id === "p2").stock = 2;           // fewer left than in the cart
  const c1 = (await cart()).json;
  const low = c1.items.find((i) => i.product.id === "p2");
  assert.deepEqual([low.issue, low.available], ["LOW_STOCK", 2]);
  assert.equal(low.message, "We only have 2 of Rose Cleanser left. Please lower the quantity to continue.");
  assert.equal(c1.items.find((i) => i.product.id === "p1").issue, null);

  const s = await start({ fulfilment: "PICKUP" });
  assert.equal(s.status, 409);
  assert.equal(s.json.code, "CART_PROBLEMS");
  assert.equal(s.json.problems.length, 1);
  assert.equal(s.json.problems[0].issue, "LOW_STOCK");
  assert.ok(s.json.problems[0].itemId);

  db.product.find((p) => p.id === "p2").stock = 0;
  const out = (await start({ fulfilment: "PICKUP" })).json.problems[0];
  assert.equal(out.issue, "OUT_OF_STOCK");
  assert.equal(out.message, "Rose Cleanser is out of stock. Please remove it from your cart to continue.");

  db.product.splice(db.product.findIndex((p) => p.id === "p2"), 1); // the product was removed from the shop
  const gone = (await start({ fulfilment: "PICKUP" })).json.problems[0];
  assert.equal(gone.issue, "REMOVED");
  assert.match(gone.message, /no longer available/);
  const view = (await cart()).json.items.find((i) => i.issue === "REMOVED");
  assert.equal(view.product, null, "the cart still loads");
  assert.match(view.message, /no longer available/);
  assert.equal(db.payment.length, 0);
  assert.equal(pp.orders.size, 0);

  // removing the problem items lets the client carry on
  await call("DELETE", `/api/products/cart/items/${view.id}`, { token: CLIENT() });
  assert.equal((await start({ fulfilment: "PICKUP" })).status, 201);
});

test("an empty cart cannot be checked out", async () => {
  seed();
  const r = await start({ fulfilment: "PICKUP" });
  assert.equal(r.status, 409);
  assert.equal(r.json.code, "EMPTY_CART");
});

test("if an item sells out while the client is paying, the payment is refunded in full, no order is made and no stock is taken", async () => {
  seed();
  await add("p1", 1); await add("p2", 3);
  await start(delivery());
  db.product.find((p) => p.id === "p2").stock = 1; // someone else bought most of it meanwhile
  const ret = await call("GET", "/api/shop/checkout/return?token=ORD-1");
  assert.equal(ret.location, "/cart.html?order=refunded");
  assert.equal(db.order.filter((o) => o.status !== "pending").length, 0);
  assert.equal(pp.refunds.length, 1);
  assert.equal(pp.refunds[0].amount, usdOf(db.payment[0].amountCents));
  assert.equal(db.payment[0].status, "REFUNDED");
  assert.equal(db.product.find((p) => p.id === "p2").stock, 1, "nothing was taken");
  assert.ok(db.notice.some((n) => n.kind === "PAYMENT_ATTENTION"));
  assert.equal((await cart()).json.items.length, 2, "the cart is untouched so they can adjust it");
});
const usdOf = (c) => `${Math.floor(c / 100)}.${String(c % 100).padStart(2, "0")}`;

test("stock is taken atomically: two clients buying the last unit cannot both get it", async () => {
  seed();
  db.product.find((p) => p.id === "p2").stock = 1;
  await add("p2", 1, CLIENT("c1")); await add("p2", 1, CLIENT("c2"));
  await start({ fulfilment: "PICKUP" }, CLIENT("c1"));
  await start({ fulfilment: "PICKUP" }, CLIENT("c2"));
  await Promise.all([call("GET", "/api/shop/checkout/return?token=ORD-1"), call("GET", "/api/shop/checkout/return?token=ORD-2")]);
  assert.equal(db.order.filter((o) => o.status === "NEW").length, 1, "one order");
  assert.equal(db.product.find((p) => p.id === "p2").stock, 0, "never below zero");
  assert.equal(pp.refunds.length, 1, "the other client is refunded");
});

// ---------- the switch and login ----------

test("with payments off the cart works as before and there is no checkout", async () => {
  seed({ payments: false });
  assert.equal((await call("GET", "/api/shop/config")).json.checkout, false);
  assert.equal((await add("p1", 2)).status, 201);
  assert.equal((await cart()).json.subtotalUsd, 90);
  assert.equal((await quote({ fulfilment: "PICKUP" })).status, 404);
  assert.equal((await start({ fulfilment: "PICKUP" })).status, 404);
  assert.equal(pp.calls.length, 0);
  assert.equal(db.order.filter((o) => o.status !== "pending").length, 0);
  process.env.PAYMENTS_ENABLED = "true";
  assert.equal((await call("GET", "/api/shop/config")).json.checkout, true);
  delete process.env.PAYPAL_CLIENT_SECRET;
  assert.equal((await call("GET", "/api/shop/config")).json.checkout, false);
  assert.equal((await start({ fulfilment: "PICKUP" })).status, 503);
});

test("checkout needs a logged-in client", async () => {
  seed();
  await add("p1");
  assert.equal((await start({ fulfilment: "PICKUP" }, null)).status, 401);
  assert.equal((await quote({ fulfilment: "PICKUP" }, null)).status, 401);
  assert.equal((await start({ fulfilment: "PICKUP" }, SUPER())).status, 403);
  assert.equal((await start({ fulfilment: "PICKUP" }, STAFF())).status, 403);
  assert.equal((await start({ fulfilment: "PICKUP" }, CLIENT("c2"))).status, 409, "another client has an empty cart");
});

test("a shop order appears on the Payments page", async () => {
  seed();
  await paidOrder();
  const list = await call("GET", "/api/payments", { token: SUPER() });
  assert.deepEqual([list.json[0].type, list.json[0].amountUsd, list.json[0].status, list.json[0].requestCreated], ["Shop order", "117.49", "PAID", true]);
});

// ---------- the admin Orders page ----------

test("Super Admin and Staff list and open orders; an open cart is not an order", async () => {
  seed();
  const { order } = await paidOrder(delivery({ stateCode: "CA" }));
  await add("p1", 1); // a new open cart
  for (const token of [SUPER(), STAFF()]) {
    const list = await call("GET", "/api/orders", { token });
    assert.equal(list.status, 200);
    assert.equal(list.json.length, 1);
    const o = list.json[0];
    assert.deepEqual([o.id, o.status, o.fulfilment, o.region, o.client.name, o.client.phone], [order.id, "NEW", "DELIVERY", "California", "Amina Otieno", "555-0101"]);
    assert.deepEqual(o.address, addressAsStored("CA"));
    assert.deepEqual(o.items.map((i) => [i.name, i.quantity]), [["Vitamin C Serum", 2], ["Rose Cleanser", 1]]);
    assert.deepEqual(o.statuses, ["NEW", "SHIPPED", "COMPLETED"]);
    assert.equal((await call("GET", `/api/orders/${order.id}`, { token })).status, 200);
  }
  const cartOrder = db.order.find((o) => o.status === "pending");
  assert.equal((await call("GET", `/api/orders/${cartOrder.id}`, { token: SUPER() })).status, 404);
  assert.equal((await call("GET", "/api/orders/nope", { token: SUPER() })).status, 404);
  assert.equal((await call("GET", "/api/orders?status=NEW", { token: STAFF() })).json.length, 1);
  assert.equal((await call("GET", "/api/orders?status=SHIPPED", { token: STAFF() })).json.length, 0);
});

test("the Super Admin sees the amounts on an order; Staff see what they need to fulfil it and no payment figures", async () => {
  seed();
  db.coupon.push({ id: "k1", code: "SAVE10", percent: 10, isActive: true });
  const { order } = await paidOrder(delivery({ couponCode: "SAVE10" }));
  const sup = (await call("GET", `/api/orders/${order.id}`, { token: SUPER() })).json;
  assert.deepEqual([sup.subtotalUsd, sup.discountUsd, sup.couponCode, sup.shippingUsd, sup.totalUsd], ["109.99", "11.00", "SAVE10", "7.50", "106.49"]);
  assert.equal(sup.items[0].lineUsd, "90.00");
  const staffRes = await call("GET", `/api/orders/${order.id}`, { token: STAFF() });
  const s = staffRes.json;
  assert.deepEqual(s.items.map((i) => [i.name, i.quantity]), [["Vitamin C Serum", 2], ["Rose Cleanser", 1]]);
  assert.deepEqual(s.address, addressAsStored("KS"));
  for (const bad of ["Usd", "SAVE10", "109.99", "106.49", "7.50", "45.00", "19.99", "discount", "total", "captureId", "payment"]) assert.ok(!staffRes.text.includes(bad), "Staff response must not contain " + bad);
  const staffList = await call("GET", "/api/orders", { token: STAFF() });
  assert.ok(!staffList.text.includes("Usd"));
});

test("only Super Admin and Staff can use the Orders API: clients, specialists and logged-out callers are refused", async () => {
  seed();
  const { order } = await paidOrder();
  for (const [token, want] of [[CLIENT(), 403], [CLIENT("c2"), 403], [H.tok("sp1", "SPECIALIST"), 403], [null, 401]]) {
    assert.equal((await call("GET", "/api/orders", { token })).status, want);
    assert.equal((await call("GET", `/api/orders/${order.id}`, { token })).status, want);
    assert.equal((await call("PATCH", `/api/orders/${order.id}/status`, { token, body: { status: "COMPLETED" } })).status, want);
  }
  assert.equal(db.order.find((o) => o.id === order.id).status, "NEW");
});

test("order status: a delivery order is New, Shipped or Completed; a pickup order is New, Ready for pickup or Completed", async () => {
  seed();
  const { order: del } = await paidOrder(delivery());
  const patch = (id, status, token = STAFF()) => call("PATCH", `/api/orders/${id}/status`, { token, body: { status } });
  const shipped = await patch(del.id, "SHIPPED");
  assert.deepEqual([shipped.status, shipped.json.status], [200, "SHIPPED"]);
  assert.equal(db.order.find((o) => o.id === del.id).statusUpdatedById, "s1");
  assert.ok(db.order.find((o) => o.id === del.id).statusUpdatedAt);
  assert.equal((await patch(del.id, "READY_FOR_PICKUP")).status, 400, "not for a delivery order");
  assert.equal((await patch(del.id, "PENDING")).status, 400);
  assert.equal((await patch(del.id, "pending")).status, 400);
  assert.equal((await patch(del.id, "")).status, 400);
  assert.equal((await patch(del.id, "COMPLETED", SUPER())).json.status, "COMPLETED");

  await db.product.find((p) => p.id === "p1");
  const { order: pick } = await paidOrder({ fulfilment: "PICKUP" }, async () => { await add("p1", 1); });
  assert.deepEqual((await call("GET", `/api/orders/${pick.id}`, { token: STAFF() })).json.statuses, ["NEW", "READY_FOR_PICKUP", "COMPLETED"]);
  assert.equal((await patch(pick.id, "READY_FOR_PICKUP")).json.status, "READY_FOR_PICKUP");
  assert.equal((await patch(pick.id, "SHIPPED")).status, 400, "not for a pickup order");
  assert.equal((await patch(pick.id, "COMPLETED")).json.status, "COMPLETED");
  assert.equal((await patch("nope", "COMPLETED")).status, 404);
  const cartOrder = (await add("p1")) && db.order.find((o) => o.status === "pending");
  assert.equal((await patch(cartOrder.id, "COMPLETED")).status, 404, "an open cart is not an order");
});

// ---------- product stock (admin) ----------

test("a product's stock can be set, left blank (not counted), or zero (out of stock); bad values are refused", async () => {
  seed();
  const body = { name: "New Mask", category: "Skincare", weightValue: 50, weightUnit: "GRAMS", description: "A mask.", priceUsd: 30, images: [] };
  const post = (extra) => call("POST", "/api/products", { token: SUPER(), body: { ...body, ...extra } });
  const ok = await post({ stock: 12 });
  assert.equal(ok.status, 201);
  assert.equal(db.product.find((p) => p.name === "New Mask").stock, 12);
  assert.equal((await post({ name: "B", stock: "5" })).status, 201);
  assert.equal(db.product.find((p) => p.name === "B").stock, 5);
  assert.equal((await post({ name: "C", stock: "" })).status, 201);
  assert.equal(db.product.find((p) => p.name === "C").stock, null);
  assert.equal((await post({ name: "D" })).status, 201);
  assert.equal(db.product.find((p) => p.name === "D").stock, null);
  assert.equal((await post({ name: "E", stock: 0 })).status, 201);
  assert.equal(db.product.find((p) => p.name === "E").stock, 0);
  for (const bad of [-1, "abc", 1.5, "1.5", "-3", 1e9, {}, [3]]) assert.equal((await post({ name: "Bad", stock: bad })).status, 400, "stock " + JSON.stringify(bad));
  const id = db.product.find((p) => p.name === "New Mask").id;
  const put = await call("PUT", `/api/products/${id}`, { token: SUPER(), body: { stock: 3 } });
  assert.equal(put.status, 200);
  assert.equal(db.product.find((p) => p.id === id).stock, 3);
  await call("PUT", `/api/products/${id}`, { token: SUPER(), body: { name: "Renamed" } });
  assert.equal(db.product.find((p) => p.id === id).stock, 3, "an edit that does not mention stock leaves it alone");
  assert.equal((await call("POST", "/api/products", { token: STAFF(), body: { ...body, stock: 1 } })).status, 403);
});
