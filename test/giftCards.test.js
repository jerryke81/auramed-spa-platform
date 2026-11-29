// Gift cards: the eight fixed cards, one per purchase through PayPal, an unguessable code created only after payment, the emails,
// the spa recording a redemption (never more than the balance), and who can do what. PayPal and Brevo are mocked.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const H = require("./helpers/payHarness");
const { db, pp, ctl, call, SUPER, STAFF, CLIENT, reset, settle, webhook } = H;
const gc = require("../src/lib/giftCards");

test.before(H.listen);
test.after(H.close);

const CODE_RE = /^[2-9A-HJ-NP-Z]{4}(-[2-9A-HJ-NP-Z]{4}){3}$/;
const REC = { recipientName: "Wanjiru Kamau", recipientEmail: "wanjiru@example.test", recipientPhone: "+254 700 000 111" };
const buy = (over = {}, token = CLIENT()) => call("POST", "/api/gift-cards/purchase", { token, body: { amountUsd: "100", ...REC, ...over } });
// A paid gift card, set up the real way (start, then PayPal return).
async function bought(amountUsd = "100") {
  const r = await buy({ amountUsd });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  const orderId = [...pp.orders.keys()].pop();
  const ret = await call("GET", "/api/gift-cards/return?token=" + orderId);
  await settle();
  return { r, orderId, ret, card: db.giftCard[db.giftCard.length - 1] };
}

// ---------- the eight cards ----------

test("exactly eight cards are offered: $50, $100, $250, $700, $1,000, $3,000, $5,000, $10,000", async () => {
  reset();
  const r = await call("GET", "/api/gift-cards/catalog");
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.cards.map((c) => c.amountUsd), ["50", "100", "250", "700", "1000", "3000", "5000", "10000"]);
  assert.deepEqual(r.json.cards.map((c) => c.label), ["$50", "$100", "$250", "$700", "$1,000", "$3,000", "$5,000", "$10,000"]);
  assert.equal(gc.CATALOG_USD.length, 8);
});

test("only one of the eight amounts can be bought: anything else is refused and the server sets the price", async () => {
  reset();
  for (const bad of ["75", "49.99", "5000.5", "0", "-100", "", "abc", "100; DROP", "1e3", "100000", null, undefined, [100], { a: 1 }]) {
    const r = await buy({ amountUsd: bad });
    assert.equal(r.status, 400, "amount " + JSON.stringify(bad));
    assert.match(r.json.error, /one of the gift card amounts/);
  }
  assert.equal(pp.orders.size, 0);
  assert.equal(db.payment.length, 0);
  // browser-supplied prices and quantities are ignored: one card, at the catalogue price
  const r = await buy({ amountUsd: 250, amountCents: 1, priceUsd: "1.00", quantity: 5, cards: [50, 50] });
  assert.equal(r.status, 201);
  assert.equal(pp.orders.get("ORD-1").amount, "250.00");
  assert.equal(db.payment[0].amountCents, 25000);
  assert.equal(db.payment[0].kind, "GIFT_CARD");
});

test("the recipient's name, email and phone are all required and checked", async () => {
  reset();
  for (const over of [{ recipientName: "" }, { recipientName: "x".repeat(121) }, { recipientEmail: "nope" }, { recipientEmail: "" }, { recipientPhone: "" }, { recipientPhone: "call me" }, { recipientPhone: "12" }]) {
    const r = await buy(over);
    assert.equal(r.status, 400, JSON.stringify(over));
  }
  assert.equal(db.payment.length, 0);
});

test("buying needs a logged-in client; coupons cannot be used on gift cards", async () => {
  reset();
  assert.equal((await buy({}, null)).status, 401);
  assert.equal((await buy({}, SUPER())).status, 403);
  assert.equal((await buy({}, STAFF())).status, 403);
  db.coupon.push({ id: "k1", code: "SAVE20", percent: 20, isActive: true });
  const r = await buy({ couponCode: "SAVE20" });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /Coupons cannot be used on gift cards/);
  assert.equal(db.coupon[0].reservedUntil, undefined, "the coupon was not touched");
  assert.equal(pp.orders.size, 0);
  assert.equal((await buy({ couponCode: "   " })).status, 201, "a blank coupon field is simply no coupon");
});

test("with payments off, or without PayPal credentials, gift cards cannot be bought", async () => {
  reset({ payments: false });
  assert.equal((await buy()).status, 404);
  assert.equal(pp.calls.length, 0);
  process.env.PAYMENTS_ENABLED = "true"; delete process.env.PAYPAL_CLIENT_SECRET;
  assert.equal((await buy()).status, 503);
});

// ---------- paying creates the card ----------

test("nothing exists until PayPal confirms: then one card is made, with an unguessable code, and both emails go out", async () => {
  reset();
  const r = await buy();
  assert.equal(r.status, 201);
  assert.equal(pp.orders.get("ORD-1").amount, "100.00");
  assert.equal(pp.orders.get("ORD-1").customId, db.payment[0].id);
  assert.equal(db.giftCard.length, 0, "no card, and no code, before the payment");
  assert.ok(db.payment[0].draft.includes("Wanjiru"), "the recipient is held only while the buyer pays");

  const ret = await call("GET", "/api/gift-cards/return?token=ORD-1");
  assert.equal(ret.location, "/gift-cards.html?purchase=paid");
  await settle();
  assert.equal(db.giftCard.length, 1);
  const c = db.giftCard[0];
  assert.match(c.code, CODE_RE);
  assert.deepEqual([c.amountCents, c.remainingCents, c.buyerId, c.paymentId], [10000, 10000, "c1", db.payment[0].id]);
  assert.deepEqual([c.recipientName, c.recipientEmail, c.recipientPhone], [REC.recipientName, REC.recipientEmail, REC.recipientPhone]);
  assert.deepEqual([db.payment[0].status, db.payment[0].draft, db.payment[0].amountCents], ["PAID", null, 10000]);
  assert.equal(c.emailStatus, "SENT");

  // the recipient's gift card email: code, amount, clinic block, house style
  const toRecipient = pp.emails.filter((e) => e.to[0].email === REC.recipientEmail);
  assert.equal(toRecipient.length, 1);
  assert.equal(toRecipient[0].subject, "A gift card for you from AuraMed");
  assert.ok(toRecipient[0].htmlContent.includes(c.code));
  assert.match(toRecipient[0].htmlContent, /\$100\.00/);
  assert.match(toRecipient[0].htmlContent, /Amina Otieno/, "says who sent it");
  assert.match(toRecipient[0].htmlContent, /Suzanne Gunn FNP/, "the clinic block");
  assert.ok(!/[!—]/.test(toRecipient[0].htmlContent.replace(/<[^>]+>/g, " ").replace(c.code, "")), "no exclamation marks or em-dashes");
  // the buyer's short receipt: no code
  const toBuyer = pp.emails.filter((e) => e.to[0].email === "amina@example.test");
  assert.equal(toBuyer.length, 1);
  assert.equal(toBuyer[0].subject, "Your AuraMed gift card receipt");
  assert.ok(!toBuyer[0].htmlContent.includes(c.code), "the receipt does not repeat the code");
  assert.match(toBuyer[0].htmlContent, /\$100/);
  assert.match(toBuyer[0].htmlContent, /Wanjiru Kamau/);
  // logged as GIFT_CARD
  assert.deepEqual(db.emailLog.map((l) => l.type).sort(), ["GIFT_CARD", "GIFT_CARD_RECEIPT"]);
  assert.ok(db.emailLog.every((l) => l.status === "SENT"));
});

test("the return page, repeats and both webhooks together make ONE card and send ONE email to the recipient", async () => {
  reset();
  await buy();
  await Promise.all([
    call("GET", "/api/gift-cards/return?token=ORD-1"), call("GET", "/api/gift-cards/return?token=ORD-1"),
    webhook("CHECKOUT.ORDER.APPROVED", { id: "ORD-1" }),
    webhook("PAYMENT.CAPTURE.COMPLETED", { id: "CAP-1", supplementary_data: { related_ids: { order_id: "ORD-1" } } }),
  ]);
  await call("GET", "/api/gift-cards/return?token=ORD-1");
  await settle();
  assert.equal(db.giftCard.length, 1);
  assert.equal(pp.emails.filter((e) => e.to[0].email === REC.recipientEmail).length, 1);
  assert.equal(pp.calls.filter((c) => c.path.endsWith("/capture")).every((c) => c.requestId === `capture-${db.payment[0].id}`), true);
});

test("a declined payment, a closed PayPal page, or a wrong captured amount make no card", async () => {
  reset();
  await buy();
  ctl.failCapture = true;
  assert.equal((await call("GET", "/api/gift-cards/return?token=ORD-1")).location, "/gift-cards.html?purchase=failed");
  assert.equal(db.giftCard.length, 0);
  assert.equal(db.payment[0].status, "PENDING");
  ctl.failCapture = false;
  assert.equal((await call("GET", "/api/gift-cards/cancel?token=ORD-1")).location, "/gift-cards.html?purchase=cancelled");
  assert.equal(db.payment[0].status, "EXPIRED");
  assert.equal(db.payment[0].draft, null, "the recipient's details are dropped");
  assert.equal((await call("GET", "/api/gift-cards/return?token=ORD-1")).location, "/gift-cards.html?purchase=failed");
  assert.equal(db.giftCard.length, 0);

  await buy();
  ctl.captureAmount = "1.00";
  await call("GET", "/api/gift-cards/return?token=ORD-2");
  assert.equal(db.giftCard.length, 0);
  assert.equal(db.payment[1].status, "REVIEW");
  assert.ok(db.notice.some((n) => n.kind === "PAYMENT_ATTENTION"));
  assert.equal((await call("GET", "/api/gift-cards/return?token=nope")).location, "/gift-cards.html?purchase=failed");
});

test("if the card cannot be made after payment, the buyer is refunded in full", async () => {
  reset();
  await buy();
  db.payment[0].draft = "{not json"; // the details were lost
  const ret = await call("GET", "/api/gift-cards/return?token=ORD-1");
  assert.equal(ret.location, "/gift-cards.html?purchase=refunded");
  assert.equal(db.giftCard.length, 0);
  assert.equal(pp.refunds.length, 1);
  assert.equal(pp.refunds[0].amount, "100.00");
  assert.equal(db.payment[0].status, "REFUNDED");
});

test("a gift card payment appears on the Payments page as a gift card", async () => {
  reset();
  await bought("250");
  const list = await call("GET", "/api/payments", { token: SUPER() });
  assert.deepEqual([list.json[0].type, list.json[0].amountUsd, list.json[0].status, list.json[0].client], ["Gift card", "250.00", "PAID", "Amina Otieno"]);
});

// ---------- codes ----------

test("codes: 16 random symbols from a 32-symbol alphabet, 5000 of them all different, evenly spread, and not derived from anything", () => {
  const seen = new Set();
  const counts = {};
  for (let i = 0; i < 5000; i++) {
    const c = gc.generateCode();
    assert.match(c, CODE_RE);
    assert.ok(!seen.has(c), "duplicate code " + c);
    seen.add(c);
    for (const ch of c.replace(/-/g, "")) counts[ch] = (counts[ch] || 0) + 1;
  }
  assert.equal(gc.ALPHABET.length, 32);
  assert.ok(!/[01IO]/.test(gc.ALPHABET), "no look-alike symbols");
  const expected = (5000 * 16) / 32;
  assert.equal(Object.keys(counts).length, 32, "every symbol is used");
  for (const [ch, n] of Object.entries(counts)) assert.ok(Math.abs(n - expected) < expected * 0.12, `symbol ${ch} used ${n} times, expected about ${expected}`);
  // 80 bits: 32^16 possible codes, so there is nothing to enumerate
  assert.equal(Math.log2(32 ** 16), 80);
  // no sequence or pattern: consecutive codes share almost nothing
  const list = [...seen].slice(0, 200);
  const shared = list.slice(1).map((c, i) => [...c].filter((ch, k) => ch === list[i][k]).length);
  assert.ok(Math.max(...shared) < 9, "consecutive codes are not alike");
});

test("a code is made from the secure random source only, so it cannot be worked out from a time, an id or an amount", async () => {
  reset();
  const { card } = await bought("100");
  const raw = card.code.replace(/-/g, "");
  for (const secret of [card.id, card.paymentId, "c1", "10000", String(Date.now()).slice(0, 8)]) assert.ok(!raw.includes(String(secret).toUpperCase().replace(/[^A-Z0-9]/g, "")) || String(secret).length < 3, "code contains " + secret);
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "../src/lib/giftCards.js"), "utf8");
  assert.match(src, /crypto\.randomInt/);
  assert.ok(!/Math\.random|Date\.now\(\).*code|cuid/.test(src.slice(src.indexOf("function generateCode"), src.indexOf("function generateCode") + 400)));
});

test("a clash with an existing code is retried with a new one, so every card has its own code", async () => {
  reset();
  db.giftCard.push({ id: "g0", code: "2222-2222-2222-2222", amountCents: 5000, remainingCents: 5000, buyerId: "c2", recipientName: "x", recipientEmail: "x@example.test", recipientPhone: "12345", purchasedAt: new Date() });
  await buy();
  const real = crypto.randomInt;
  let calls = 0;
  crypto.randomInt = (n) => (calls++ < 16 ? 0 : real(n)); // the first code is all "2": a clash
  try { await call("GET", "/api/gift-cards/return?token=ORD-1"); } finally { crypto.randomInt = real; }
  await settle();
  assert.equal(db.giftCard.length, 2);
  assert.notEqual(db.giftCard[1].code, "2222-2222-2222-2222");
  assert.match(db.giftCard[1].code, CODE_RE);
});

test("codes are searched without caring about case, dashes or spaces", () => {
  assert.equal(gc.normalizeCode(" abcd-efgh jklm-npqr "), "ABCDEFGHJKLMNPQR");
  assert.equal(gc.normalizeCode(null), "");
});

// ---------- the admin page ----------

test("Super Admin and Staff list gift cards with code, amount, recipient, date, status and balance, and search by code", async () => {
  reset();
  const { card } = await bought("100");
  await bought("250");
  const other = db.giftCard[1];
  for (const token of [SUPER(), STAFF()]) {
    const list = await call("GET", "/api/gift-cards", { token });
    assert.equal(list.status, 200);
    assert.equal(list.json.length, 2);
    const row = list.json.find((x) => x.id === card.id);
    assert.deepEqual([row.code, row.amountUsd, row.remainingUsd, row.status, row.recipientName, row.recipientEmail, row.recipientPhone, row.buyer], [card.code, "100.00", "100.00", "ACTIVE", REC.recipientName, REC.recipientEmail, REC.recipientPhone, "Amina Otieno"]);
    assert.ok(row.purchasedAt);
  }
  const lower = card.code.toLowerCase();
  for (const q of [card.code, lower, lower.replace(/-/g, " "), card.code.replace(/-/g, ""), card.code.slice(5, 14)]) {
    const r = await call("GET", "/api/gift-cards?q=" + encodeURIComponent(q), { token: STAFF() });
    assert.ok(r.json.some((x) => x.id === card.id), "found by " + q);
    assert.ok(!r.json.some((x) => x.id === other.id) || q.length < 6);
  }
  assert.equal((await call("GET", "/api/gift-cards?q=ZZZZZZZZ", { token: STAFF() })).json.length, 0);
});

test("only Super Admin and Staff can see gift cards: clients, specialists and logged-out callers are refused", async () => {
  reset();
  const { card } = await bought();
  for (const [token, want] of [[CLIENT(), 403], [CLIENT("c2"), 403], [H.tok("sp1", "SPECIALIST"), 403], [undefined, 401]]) {
    assert.equal((await call("GET", "/api/gift-cards", { token })).status, want);
    assert.equal((await call("GET", `/api/gift-cards/${card.id}`, { token })).status, want);
    assert.equal((await call("POST", `/api/gift-cards/${card.id}/redeem`, { token, body: { amountUsd: "10" } })).status, want);
    assert.equal((await call("POST", `/api/gift-cards/${card.id}/resend`, { token })).status, want);
  }
  assert.equal(card.remainingCents, 10000);
});

// ---------- redemption at the spa ----------

test("recording a redemption lowers the remaining balance and is logged with who did it", async () => {
  reset();
  const { card } = await bought("100");
  const r = await call("POST", `/api/gift-cards/${card.id}/redeem`, { token: STAFF(), body: { amountUsd: "30.50" } });
  assert.equal(r.status, 200);
  assert.deepEqual([r.json.remainingUsd, r.json.amountUsd, r.json.status], ["69.50", "100.00", "ACTIVE"]);
  assert.equal(card.remainingCents, 6950);
  const r2 = await call("POST", `/api/gift-cards/${card.id}/redeem`, { token: SUPER(), body: { amountUsd: 69.5 } });
  assert.deepEqual([r2.status, r2.json.remainingUsd, r2.json.status], [200, "0.00", "USED"]);
  const detail = await call("GET", `/api/gift-cards/${card.id}`, { token: STAFF() });
  assert.deepEqual(detail.json.redemptions.map((x) => [x.amountUsd, x.by]), [["69.50", "Grace Admin"], ["30.50", "Sam Staff"]]);
  assert.equal(db.giftCardRedemption.length, 2);
});

test("a redemption of more than the balance is refused, whatever the history, and the balance never goes below zero", async () => {
  reset();
  const { card } = await bought("50");
  const over = await call("POST", `/api/gift-cards/${card.id}/redeem`, { token: STAFF(), body: { amountUsd: "50.01" } });
  assert.equal(over.status, 409);
  assert.equal(over.json.code, "OVER_BALANCE");
  assert.match(over.json.error, /more than the remaining balance of \$50\.00/);
  assert.equal(card.remainingCents, 5000);
  assert.equal(db.giftCardRedemption.length, 0);
  await call("POST", `/api/gift-cards/${card.id}/redeem`, { token: STAFF(), body: { amountUsd: "50" } });
  assert.equal(card.remainingCents, 0);
  const spent = await call("POST", `/api/gift-cards/${card.id}/redeem`, { token: STAFF(), body: { amountUsd: "0.01" } });
  assert.equal(spent.status, 409);
  assert.match(spent.json.error, /remaining balance of \$0\.00/);
  assert.equal(card.remainingCents, 0);
  assert.equal(db.giftCardRedemption.length, 1);
});

test("the amount is validated: greater than zero, dollars with up to two decimals, nothing else", async () => {
  reset();
  const { card } = await bought("100");
  for (const bad of ["", "0", "0.00", "-5", "abc", "1.234", "1,000", "10 dollars", "1e2", null, undefined, {}, [10], "99999999"]) {
    const r = await call("POST", `/api/gift-cards/${card.id}/redeem`, { token: STAFF(), body: { amountUsd: bad } });
    assert.ok([400, 409].includes(r.status), "amount " + JSON.stringify(bad) + " gave " + r.status);
  }
  assert.equal(card.remainingCents, 10000);
  assert.equal(db.giftCardRedemption.length, 0);
  assert.equal(gc.parseAmount("0.1"), 10);
  assert.equal(gc.parseAmount("12.5"), 1250);
  assert.equal(gc.parseAmount("12.50"), 1250);
  assert.equal(gc.parseAmount(7), 700);
  assert.equal((await call("POST", "/api/gift-cards/nope/redeem", { token: STAFF(), body: { amountUsd: "1" } })).status, 404);
});

test("two redemptions at the same moment cannot spend the same money", async () => {
  reset();
  const { card } = await bought("100");
  const both = await Promise.all([
    call("POST", `/api/gift-cards/${card.id}/redeem`, { token: STAFF(), body: { amountUsd: "60" } }),
    call("POST", `/api/gift-cards/${card.id}/redeem`, { token: SUPER(), body: { amountUsd: "60" } }),
  ]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  assert.equal(card.remainingCents, 4000);
  assert.equal(db.giftCardRedemption.length, 1);
});

// ---------- resend ----------

test("the Super Admin can resend the email to the recipient; Staff cannot", async () => {
  reset();
  const { card } = await bought();
  pp.emails.length = 0;
  assert.equal((await call("POST", `/api/gift-cards/${card.id}/resend`, { token: STAFF() })).status, 403);
  await settle();
  assert.equal(pp.emails.length, 0, "Staff cannot trigger it");
  const r = await call("POST", `/api/gift-cards/${card.id}/resend`, { token: SUPER() });
  assert.equal(r.status, 200);
  assert.equal(r.json.email.status, "SENT");
  assert.equal(pp.emails.length, 1);
  assert.equal(pp.emails[0].to[0].email, REC.recipientEmail);
  assert.ok(pp.emails[0].htmlContent.includes(card.code));
  assert.equal(db.emailLog.filter((l) => l.type === "GIFT_CARD").length, 2, "both sends are in the Email Log");
  assert.equal((await call("POST", "/api/gift-cards/nope/resend", { token: SUPER() })).status, 404);
});

test("a failed or skipped resend is shown to the Super Admin and recorded on the card", async () => {
  reset();
  const { card } = await bought();
  ctl.brevoDown = true;
  const failed = await call("POST", `/api/gift-cards/${card.id}/resend`, { token: SUPER() });
  assert.equal(failed.json.email.status, "FAILED");
  assert.match(failed.json.email.message, /could not be emailed/);
  assert.equal(card.emailStatus, "FAILED");
  ctl.brevoDown = false;
  process.env.EMAIL_ENABLED = "false";
  const skipped = await call("POST", `/api/gift-cards/${card.id}/resend`, { token: SUPER() });
  assert.equal(skipped.json.email.status, "SKIPPED");
  assert.match(skipped.json.email.message, /switched off/);
  const list = await call("GET", "/api/gift-cards", { token: STAFF() });
  assert.equal(list.json[0].emailStatus, "SKIPPED");
});

test("a card is still created and shown when the recipient email fails, so the admin can resend it", async () => {
  reset();
  await buy();
  ctl.brevoDown = true;
  await call("GET", "/api/gift-cards/return?token=ORD-1");
  await settle();
  ctl.brevoDown = false;
  assert.equal(db.giftCard.length, 1);
  assert.equal(db.giftCard[0].emailStatus, "FAILED");
  assert.equal(db.payment[0].status, "PAID");
});
