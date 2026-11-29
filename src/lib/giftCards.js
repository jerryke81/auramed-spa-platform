// Gift cards. Exactly eight fixed amounts, one card per purchase, bought by a logged-in client through PayPal. The card (and its
// code) exists only AFTER the payment is captured; the recipient is emailed the code and the buyer a short receipt. The spa records
// a redemption by entering the amount used, which lowers the remaining balance and can never take it below zero.
// Coupons do not apply to gift cards. A gift card is not used for online payments: it is redeemed at the spa.
const crypto = require("crypto");
const prisma = require("./prisma");
const paypal = require("./paypal");
const op = require("./onlinePayments");
const { sendEmail } = require("./email");
const { giftCardEmail, giftCardReceiptEmail } = require("./emailTemplates");
const { createNotice } = require("./notices");
const { describeError } = require("./safeLog");
const { paymentsEnabled, usd } = require("./paymentRules");

const CATALOG_USD = [50, 100, 250, 700, 1000, 3000, 5000, 10000]; // the only amounts that can be bought
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^[0-9+()\-.\s]{5,40}$/;

// 32 symbols with no 0, O, 1 or I, so a code read aloud or from a screenshot is hard to get wrong.
const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

// 16 random symbols from crypto.randomInt (a secure source), 5 bits each: 80 bits, far beyond guessing. Shown as XXXX-XXXX-XXXX-XXXX.
function generateCode() {
  let raw = "";
  for (let i = 0; i < 16; i++) raw += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return raw.match(/.{4}/g).join("-");
}

// Search and entry: letters and numbers only, upper case, so "abcd efgh" finds ABCD-EFGH-...
const normalizeCode = (v) => String(v == null ? "" : v).replace(/[^A-Za-z0-9]/g, "").toUpperCase();

const catalog = () => CATALOG_USD.map((n) => ({ amountUsd: String(n), label: "$" + n.toLocaleString("en-US") }));

function parseRecipient(b) {
  const name = typeof b.recipientName === "string" ? b.recipientName.trim() : "";
  const email = typeof b.recipientEmail === "string" ? b.recipientEmail.trim() : "";
  const phone = typeof b.recipientPhone === "string" ? b.recipientPhone.trim() : "";
  if (!name) return { error: "Please enter the recipient's name." };
  if (name.length > 120) return { error: "The recipient's name is too long." };
  if (!EMAIL_RE.test(email) || email.length > 191) return { error: "Please enter a valid email address for the recipient." };
  if (!PHONE_RE.test(phone)) return { error: "Please enter a valid phone number for the recipient." };
  return { clean: { recipientName: name, recipientEmail: email, recipientPhone: phone } };
}

// The amount comes from our table: the browser only says which card, and a value that is not one of the eight is refused.
function cardCents(amountUsd) {
  const n = typeof amountUsd === "number" ? amountUsd : typeof amountUsd === "string" && /^\d{1,5}$/.test(amountUsd.trim()) ? Number(amountUsd.trim()) : NaN;
  return CATALOG_USD.includes(n) ? n * 100 : null;
}

// -> { error: {status, body} } | { approvalUrl }
async function startPurchase(memberId, body, req) {
  const b = body || {};
  if (!paymentsEnabled()) return { error: { status: 404, body: { error: "Gift cards cannot be bought online just now." } } };
  if (!paypal.configured()) return { error: { status: 503, body: { error: "We cannot take payments just now. Please try again later or call us." } } };
  if (b.couponCode != null && String(b.couponCode).trim() !== "") return { error: { status: 400, body: { error: "Coupons cannot be used on gift cards." } } };
  const cents = cardCents(b.amountUsd);
  if (cents == null) return { error: { status: 400, body: { error: "Please choose one of the gift card amounts." } } };
  const rec = parseRecipient(b);
  if (rec.error) return { error: { status: 400, body: { error: rec.error } } };
  const started = await op.startPayment({
    kind: "GIFT_CARD", memberId, amountCents: cents, description: `AuraMed gift card, $${cents / 100}`,
    draft: rec.clean, priceCents: cents, discountCents: 0, coupon: null,
    returnPath: "/api/gift-cards/return", cancelPath: "/api/gift-cards/cancel", req,
  });
  if (started.error) return started;
  return { approvalUrl: started.approvalUrl, amountUsd: usd(cents) };
}

// What staff are told about an email.
function emailOutcome(result, what) {
  if (result.status === "SENT") return { status: "SENT", message: `The ${what} was emailed.` };
  if (result.status === "SKIPPED") {
    const why = { disabled: "Email is switched off on this server, so nothing was sent.", "not-configured": "Email is not set up on this server, so nothing was sent.", "no-recipient": "There is no email address on this gift card." }[result.reason] || "Nothing was sent.";
    return { status: "SKIPPED", message: `The ${what} was not emailed. ${why}` };
  }
  return { status: "FAILED", message: `The ${what} could not be emailed. ${String(result.error || "").slice(0, 300)}` };
}

// Emails the recipient their gift card (type GIFT_CARD) and records how it went on the card. Never throws.
async function sendRecipientEmail(cardId, sentById) {
  try {
    const card = await prisma.giftCard.findUnique({ where: { id: cardId } });
    if (!card) return { status: "FAILED", message: "We could not find that gift card." };
    const buyer = await prisma.member.findUnique({ where: { id: card.buyerId }, select: { firstName: true, lastName: true } });
    const { subject, html } = giftCardEmail({ recipientName: card.recipientName, buyerName: buyer ? `${buyer.firstName} ${buyer.lastName}`.trim() : "", amountUsd: usd(card.amountCents), code: card.code });
    const result = await sendEmail({ to: card.recipientEmail, toName: card.recipientName, subject, html, type: "GIFT_CARD", sentById });
    await prisma.giftCard.update({ where: { id: card.id }, data: { emailStatus: result.status, emailedAt: new Date() } });
    return emailOutcome(result, "gift card");
  } catch (err) {
    console.error("[email] GIFT_CARD:", describeError(err));
    return { status: "FAILED", message: "The gift card could not be emailed." };
  }
}

async function sendBuyerReceipt(card) {
  try {
    const buyer = await prisma.member.findUnique({ where: { id: card.buyerId }, select: { firstName: true, lastName: true, email: true } });
    if (!buyer) return;
    const { subject, html } = giftCardReceiptEmail({ buyerName: `${buyer.firstName} ${buyer.lastName}`.trim(), recipientName: card.recipientName, recipientEmail: card.recipientEmail, amountUsd: usd(card.amountCents) });
    await sendEmail({ to: buyer.email, toName: `${buyer.firstName} ${buyer.lastName}`.trim(), subject, html, type: "GIFT_CARD_RECEIPT" });
  } catch (err) {
    console.error("[email] GIFT_CARD_RECEIPT:", describeError(err));
  }
}

// The paid gift card becomes a card, once. (Called by captureAndFinish with the lock held.)
async function finishGiftCard(p) {
  let rec;
  try { rec = JSON.parse(p.draft); } catch (e) { return { fail: "its details were lost" }; }
  let card = await prisma.giftCard.findFirst({ where: { paymentId: p.id } });
  for (let attempt = 0; attempt < 6 && !card; attempt++) {
    try {
      card = await prisma.$transaction(async (tx) => {
        const created = await tx.giftCard.create({
          data: {
            code: generateCode(), amountCents: p.amountCents, remainingCents: p.amountCents, buyerId: p.memberId,
            recipientName: rec.recipientName, recipientEmail: rec.recipientEmail, recipientPhone: rec.recipientPhone, paymentId: p.id,
          },
        });
        await tx.payment.update({ where: { id: p.id }, data: { draft: null, draftExpiresAt: null } });
        return created;
      });
    } catch (err) {
      card = await prisma.giftCard.findFirst({ where: { paymentId: p.id } }); // another caller made it, or the code clashed (try a new one)
      if (!card && err && err.code !== "P2002") {
        console.error("[gift card] could not save:", describeError(err));
        await createNotice({ kind: "PAYMENT_ATTENTION", audience: "SUPER_ADMIN", title: "A gift card was paid but not created yet", body: "We will keep trying when PayPal confirms again. If it does not appear on the Gift Cards page, please check the Payments page.", link: "/admin/payments.html" });
        return { state: "PAID_PENDING" };
      }
    }
  }
  if (!card) return { state: "PAID_PENDING" };
  // Not awaited: the card exists, and an email problem must never undo or slow it. The Gift Cards page shows if the email failed.
  sendRecipientEmail(card.id).catch(() => {});
  sendBuyerReceipt(card).catch(() => {});
  return { state: "PAID", giftCardId: card.id };
}
op.registerFinisher("GIFT_CARD", finishGiftCard);

const captureGiftCard = (orderId) => op.captureAndFinish(orderId, "GIFT_CARD");

// ---------- the spa records a redemption ----------

// Strict amount: dollars with up to two decimals, greater than zero. -> cents or null
function parseAmount(v) {
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : "";
  const m = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const cents = Number(m[1]) * 100 + Number((m[2] || "").padEnd(2, "0") || 0);
  return cents > 0 ? cents : null;
}

// -> { error: {status, body} } | { card }
async function redeem(cardId, amount, adminId) {
  const cents = parseAmount(amount);
  if (cents == null) return { error: { status: 400, body: { error: "Please enter the amount used, greater than zero, with up to two decimals." } } };
  const card = await prisma.giftCard.findUnique({ where: { id: cardId } });
  if (!card) return { error: { status: 404, body: { error: "We could not find that gift card." } } };
  const tooMuch = { error: { status: 409, body: { error: `That is more than the remaining balance of $${usd(card.remainingCents)}.`, code: "OVER_BALANCE" } } };
  if (cents > card.remainingCents) return tooMuch;
  let ok = false;
  await prisma.$transaction(async (tx) => {
    // Atomic: the balance only goes down if it still covers the amount, so two people cannot spend the same money.
    const { count } = await tx.giftCard.updateMany({ where: { id: card.id, remainingCents: { gte: cents } }, data: { remainingCents: { decrement: cents } } });
    if (!count) return;
    ok = true;
    await tx.giftCardRedemption.create({ data: { giftCardId: card.id, amountCents: cents, byAdminId: adminId || null } });
  });
  if (!ok) {
    const now = await prisma.giftCard.findUnique({ where: { id: card.id } });
    return { error: { status: 409, body: { error: `That is more than the remaining balance of $${usd(now.remainingCents)}.`, code: "OVER_BALANCE" } } };
  }
  return { card: await prisma.giftCard.findUnique({ where: { id: card.id } }) };
}

// ---------- what staff see ----------

function adminView(c, buyerName) {
  return {
    id: c.id, code: c.code, amountUsd: usd(c.amountCents), remainingUsd: usd(c.remainingCents),
    status: c.remainingCents > 0 ? "ACTIVE" : "USED",
    recipientName: c.recipientName, recipientEmail: c.recipientEmail, recipientPhone: c.recipientPhone,
    buyer: buyerName || null, purchasedAt: new Date(c.purchasedAt).toISOString(),
    emailStatus: c.emailStatus || null, emailedAt: c.emailedAt ? new Date(c.emailedAt).toISOString() : null,
  };
}

async function listCards(q) {
  const rows = await prisma.giftCard.findMany({ orderBy: { purchasedAt: "desc" }, take: 1000 });
  const needle = normalizeCode(q);
  const hit = needle ? rows.filter((c) => normalizeCode(c.code).includes(needle)) : rows;
  const buyerIds = [...new Set(hit.map((c) => c.buyerId))];
  const buyers = buyerIds.length ? await prisma.member.findMany({ where: { id: { in: buyerIds } }, select: { id: true, firstName: true, lastName: true } }) : [];
  const nameOf = new Map(buyers.map((m) => [m.id, `${m.firstName} ${m.lastName}`.trim()]));
  return hit.map((c) => adminView(c, nameOf.get(c.buyerId)));
}

module.exports = {
  CATALOG_USD, ALPHABET, generateCode, normalizeCode, catalog, cardCents, parseRecipient, parseAmount,
  startPurchase, captureGiftCard, sendRecipientEmail, redeem, adminView, listCards, emailOutcome,
};
