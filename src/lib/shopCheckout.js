// Shop checkout. The client chooses Delivery or Pickup, may apply a coupon, and pays through PayPal. Every amount is worked out
// here from the products' current prices, the chosen active region's rate and the coupon; nothing from the browser is trusted.
// The paid order is created only AFTER the payment is captured (same shared machinery as deposits and gift cards), with its items,
// the prices at purchase time, shipping, coupon and totals copied onto it, so later changes never alter it.
// No tax lines anywhere. Coupons take their percentage off the items only, not off shipping.
const prisma = require("./prisma");
const paypal = require("./paypal");
const coupons = require("./coupons");
const op = require("./onlinePayments");
const { sendEmail } = require("./email");
const { orderConfirmationEmail } = require("./emailTemplates");
const { createNotice } = require("./notices");
const { describeError } = require("./safeLog");
const { paymentsEnabled, toCents, percentOf, usd } = require("./paymentRules");

const FULFILMENTS = ["DELIVERY", "PICKUP"];
const PHONE_RE = /^[0-9+()\-.\s]{5,40}$/;
const STATUSES = { DELIVERY: ["NEW", "SHIPPED", "COMPLETED"], PICKUP: ["NEW", "READY_FOR_PICKUP", "COMPLETED"] };

// The states a client may choose from: only active ones. Shipping is priced per state from
// Kansas City, so a row without a stateCode is an older free-text region and is not offered.
async function activeRegions() {
  const rows = await prisma.shippingRegion.findMany({ where: { isActive: true }, orderBy: { name: "asc" } });
  return rows
    .filter((r) => !!r.stateCode)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((r) => ({ id: r.id, stateCode: r.stateCode, name: r.name, rateUsd: usd(r.rateCents) }));
}

async function loadCart(memberId) {
  const cart = await prisma.order.findFirst({ where: { memberId, status: "pending" } });
  if (!cart) return { cart: null, items: [] };
  const full = await prisma.order.findUnique({ where: { id: cart.id }, include: { items: { include: { product: true } } } });
  return { cart, items: full.items };
}

// Clear messages for anything in the cart that cannot be bought. A removed product, one that is sold out, or one with
// fewer units left than the client wants. product.stock null means stock is not tracked (always available).
function issueOf(line) {
  const p = line.product;
  if (!p) return { issue: "REMOVED", message: "One of the items in your cart is no longer available. Please remove it to continue." };
  if (p.stock != null && p.stock <= 0) return { issue: "OUT_OF_STOCK", message: `${p.name} is out of stock. Please remove it from your cart to continue.` };
  if (p.stock != null && line.quantity > p.stock) return { issue: "LOW_STOCK", available: p.stock, message: `We only have ${p.stock} of ${p.name} left. Please lower the quantity to continue.` };
  return null;
}

function cartProblems(items) {
  return items.map((l) => { const i = issueOf(l); return i ? { itemId: l.id, productId: l.productId, ...i } : null; }).filter(Boolean);
}

const lineCents = (l) => toCents(l.product.priceUsd) * l.quantity;

// Pickup is free and needs nothing. Delivery needs a state and an address. The state is a
// 2-letter code; the browser also used to send a regionId and that still works, but the rate is
// NEVER taken from the browser either way: price() looks it up.
function parseCheckout(b) {
  b = b || {};
  const fulfilment = String(b.fulfilment || "").toUpperCase();
  if (!FULFILMENTS.includes(fulfilment)) return { error: "Please choose Delivery or Pickup." };
  if (fulfilment === "PICKUP") return { clean: { fulfilment, stateCode: null, regionId: null, address: null } };

  const stateCode = typeof b.stateCode === "string" ? b.stateCode.trim().toUpperCase() : "";
  const regionId = typeof b.regionId === "string" ? b.regionId : "";
  if (!stateCode && !regionId) return { error: "Please choose your state from the list." };
  if (stateCode && !/^[A-Z]{2}$/.test(stateCode)) return { error: "Please choose your state from the list." };

  const a = b.address && typeof b.address === "object" ? b.address : {};
  const text = (v) => (typeof v === "string" ? v.trim() : "");
  const street = text(a.street);
  const apartment = text(a.apartment);
  const town = text(a.town) || text(a.city);
  const postalCode = text(a.postalCode) || text(a.zip);
  const phone = text(a.phone);

  if (!street) return { error: "Please enter your street address." };
  if (street.length > 200) return { error: "The street address is too long." };
  if (apartment.length > 120) return { error: "The apartment or suite is too long." };
  if (!town) return { error: "Please enter your city." };
  if (town.length > 120) return { error: "The city is too long." };
  if (!postalCode) return { error: "Please enter your ZIP code." };
  if (!/^\d{5}(-\d{4})?$/.test(postalCode)) return { error: "Please enter a ZIP code as 5 digits, for example 66212." };
  if (!PHONE_RE.test(phone)) return { error: "Please enter a phone number we can reach you on." };

  return { clean: { fulfilment, stateCode: stateCode || null, regionId, address: { street, apartment, town, postalCode, phone } } };
}

// Works out everything the client will pay. -> { error: {status, body} } | { items, region, coupon, totals, clean }
async function price(memberId, body) {
  const parsed = parseCheckout(body);
  if (parsed.error) return { error: { status: 400, body: { error: parsed.error } } };
  const { items } = await loadCart(memberId);
  if (!items.length) return { error: { status: 409, body: { error: "Your cart is empty.", code: "EMPTY_CART" } } };
  const problems = cartProblems(items);
  if (problems.length) {
    return { error: { status: 409, body: { error: "Some items in your cart need your attention before you can check out.", code: "CART_PROBLEMS", problems } } };
  }

  let region = null;
  if (parsed.clean.fulfilment === "DELIVERY") {
    // THE RATE COMES FROM HERE, never from the request. The browser says which state; the
    // amount charged is this row's rateCents.
    const r = parsed.clean.stateCode
      ? await prisma.shippingRegion.findUnique({ where: { stateCode: parsed.clean.stateCode } })
      : await prisma.shippingRegion.findUnique({ where: { id: parsed.clean.regionId } });
    // A state that is missing, switched off, or not a state at all is refused, whatever was sent.
    if (!r || !r.isActive) {
      return { error: { status: 400, body: { error: "We are not delivering to that state at the moment. Please choose another state, or choose pickup.", code: "REGION" } } };
    }
    region = { id: r.id, stateCode: r.stateCode || null, name: r.name, rateCents: r.rateCents };
  }
  let coupon = null;
  if (body && body.couponCode && String(body.couponCode).trim()) {
    const found = await coupons.peek(body.couponCode);
    if (found.error) return { error: { status: 400, body: { error: found.error, code: "COUPON" } } };
    coupon = found.coupon;
  }

  const lines = items.map((l) => ({ productId: l.productId, name: l.product.name, quantity: l.quantity, unitCents: toCents(l.product.priceUsd) }));
  const subtotalCents = items.reduce((s, l) => s + lineCents(l), 0);
  const discountCents = coupon ? percentOf(subtotalCents, coupon.percent) : 0;
  const shippingCents = region ? region.rateCents : 0;
  const totalCents = subtotalCents - discountCents + shippingCents;
  return { lines, region, coupon, clean: parsed.clean, totals: { subtotalCents, discountCents, shippingCents, totalCents } };
}

const totalsView = (t) => ({ subtotalUsd: usd(t.subtotalCents), discountUsd: usd(t.discountCents), shippingUsd: usd(t.shippingCents), totalUsd: usd(t.totalCents) });
const linesView = (lines) => lines.map((l) => ({ name: l.name, quantity: l.quantity, unitUsd: usd(l.unitCents), lineUsd: usd(l.unitCents * l.quantity) }));

// -> { error } | { items, ...totals, coupon, region }
async function quote(memberId, body) {
  if (!paymentsEnabled()) return { error: { status: 404, body: { error: "Online checkout is not available just now." } } };
  const p = await price(memberId, body);
  if (p.error) return p;
  return {
    items: linesView(p.lines), ...totalsView(p.totals), fulfilment: p.clean.fulfilment,
    region: p.region ? { id: p.region.id, stateCode: p.region.stateCode, name: p.region.name, rateUsd: usd(p.region.rateCents) } : null,
    coupon: p.coupon ? { code: p.coupon.code, percent: p.coupon.percent } : null,
  };
}

// Creates the placed order inside a transaction: stock is taken (atomically, only if enough is left), the order and its items
// are written with their prices, and the paid items leave the cart. Throws SoldOut if anything cannot be had any more.
class SoldOut extends Error {}
async function createPlacedOrder(tx, memberId, d, extra) {
  for (const it of d.items) {
    const prod = await tx.product.findUnique({ where: { id: it.productId } });
    if (!prod) throw new SoldOut(`${it.name} is no longer available`);
    if (prod.stock != null) {
      const { count } = await tx.product.updateMany({ where: { id: it.productId, stock: { gte: it.quantity } }, data: { stock: { decrement: it.quantity } } });
      if (!count) throw new SoldOut(`${it.name} sold out`);
    }
  }
  const placed = await tx.order.create({
    data: {
      memberId, status: "NEW", placedAt: new Date(), fulfilment: d.fulfilment,
      shippingRegionId: d.region ? d.region.id : null, shippingRegionName: d.region ? d.region.name : null,
      shippingCents: d.shippingCents, subtotalCents: d.subtotalCents, discountCents: d.discountCents, totalCents: d.totalCents,
      couponId: extra.couponId || null, couponCode: d.couponCode || null,
      shipStreet: d.address ? d.address.street : null,
      shipApartment: d.address ? d.address.apartment || null : null,
      shipTown: d.address ? d.address.town : null,
      shipPostalCode: d.address ? d.address.postalCode : null,
      shipStateCode: d.region ? d.region.stateCode : null,
      shipPhone: d.address ? d.address.phone : null,
    },
  });
  for (const it of d.items) {
    await tx.orderItem.create({ data: { orderId: placed.id, productId: it.productId, quantity: it.quantity, unitCents: it.unitCents, productName: it.name } });
  }
  // The paid items leave the open cart (anything added while the client was paying stays).
  const cart = await tx.order.findFirst({ where: { memberId, status: "pending" } });
  if (cart) {
    for (const it of d.items) {
      const line = await tx.orderItem.findFirst({ where: { orderId: cart.id, productId: it.productId } });
      if (!line) continue;
      if (line.quantity <= it.quantity) await tx.orderItem.delete({ where: { id: line.id } });
      else await tx.orderItem.update({ where: { id: line.id }, data: { quantity: line.quantity - it.quantity } });
    }
  }
  return placed;
}

const draftOf = (p) => ({
  fulfilment: p.clean.fulfilment, region: p.region, address: p.clean.address,
  items: p.lines, subtotalCents: p.totals.subtotalCents, discountCents: p.totals.discountCents, shippingCents: p.totals.shippingCents,
  totalCents: p.totals.totalCents, couponCode: p.coupon ? p.coupon.code : null,
});

// -> { error } | { mode: "PAYPAL", approvalUrl, ...totals } | { mode: "NO_PAYMENT", orderId, ...totals }
async function startCheckout(memberId, body, req) {
  if (!paymentsEnabled()) return { error: { status: 404, body: { error: "Online checkout is not available just now." } } };
  if (!paypal.configured()) return { error: { status: 503, body: { error: "We cannot take payments just now. Please try again later or call us." } } };
  const p = await price(memberId, body);
  if (p.error) return p;
  const view = { items: linesView(p.lines), ...totalsView(p.totals) };

  // Nothing to pay (for example a 100% coupon on a pickup order): the order is placed straight away.
  if (p.totals.totalCents <= 0) {
    const holder = `noorder:${memberId}:${Date.now()}`;
    if (p.coupon) {
      const r = await coupons.reserve(p.coupon.code, holder);
      if (r.error) return { error: { status: 400, body: { error: r.error, code: "COUPON" } } };
    }
    try {
      const placed = await prisma.$transaction(async (tx) => {
        const order = await createPlacedOrder(tx, memberId, draftOf(p), { couponId: p.coupon ? p.coupon.id : null });
        if (p.coupon) await coupons.redeem(p.coupon.id, holder, { memberId, forType: "ORDER", forId: order.id }, tx);
        return order;
      });
      notifyOrder(placed.id).catch(() => {});
      return { mode: "NO_PAYMENT", orderId: placed.id, ...view };
    } catch (err) {
      if (p.coupon) await coupons.release(p.coupon.id, holder);
      if (err instanceof SoldOut) return { error: { status: 409, body: { error: "One of the items in your cart has just sold out. Please check your cart and try again.", code: "SOLD_OUT" } } };
      throw err;
    }
  }

  const started = await op.startPayment({
    kind: "ORDER", memberId, amountCents: p.totals.totalCents, description: "AuraMed shop order",
    draft: draftOf(p), priceCents: p.totals.subtotalCents, discountCents: p.totals.discountCents, coupon: p.coupon,
    returnPath: "/api/shop/checkout/return", cancelPath: "/api/shop/checkout/cancel", req,
  });
  if (started.error) return started;
  return { mode: "PAYPAL", approvalUrl: started.approvalUrl, ...view };
}

// The paid order becomes an order, once. (Called by captureAndFinish with the lock held.)
async function finishOrder(p) {
  let d;
  try { d = JSON.parse(p.draft); } catch (e) { return { fail: "its details were lost" }; }
  let placed;
  try {
    placed = await prisma.$transaction(async (tx) => {
      const order = await createPlacedOrder(tx, p.memberId, d, { couponId: p.couponId });
      await tx.payment.update({ where: { id: p.id }, data: { orderId: order.id, draft: null, draftExpiresAt: null } });
      if (p.couponId) await coupons.redeem(p.couponId, p.id, { memberId: p.memberId, forType: "ORDER", forId: order.id }, tx);
      return order;
    });
  } catch (err) {
    // An item sold out while the client was paying: the whole payment goes back, in full.
    if (err instanceof SoldOut) return { fail: "an item sold out while the client was paying" };
    console.error("[order] could not save:", describeError(err));
    await createNotice({ kind: "PAYMENT_ATTENTION", audience: "SUPER_ADMIN", title: "An order was paid but is not saved yet", body: "We will keep trying when PayPal confirms again. If it does not appear on the Orders page, please check the Payments page.", link: "/admin/payments.html" });
    return { state: "PAID_PENDING" };
  }
  notifyOrder(placed.id).catch(() => {});
  return { state: "PAID", orderId: placed.id };
}
op.registerFinisher("ORDER", finishOrder);

const captureShopOrder = (orderId) => op.captureAndFinish(orderId, "ORDER");

// ---------- emails ----------

// The client's confirmation and the team's notification. Never throws.
async function notifyOrder(orderId) {
  try {
    const { notifyNewOrder } = require("./staffNotify");
    const order = await prisma.order.findUnique({ where: { id: orderId }, include: { items: true } });
    const member = await prisma.member.findUnique({ where: { id: order.memberId }, select: { firstName: true, lastName: true, email: true } });
    const items = order.items.map((i) => ({ name: i.productName, quantity: i.quantity, lineUsd: usd((i.unitCents || 0) * i.quantity) }));
    const { subject, html } = orderConfirmationEmail({
      name: `${member.firstName} ${member.lastName}`.trim(), items,
      subtotalUsd: usd(order.subtotalCents), discountUsd: usd(order.discountCents || 0), couponCode: order.couponCode,
      shippingUsd: usd(order.shippingCents || 0), totalUsd: usd(order.totalCents), fulfilment: order.fulfilment, regionName: order.shippingRegionName,
      address: { street: order.shipStreet, apartment: order.shipApartment, town: order.shipTown, postalCode: order.shipPostalCode, stateCode: order.shipStateCode, phone: order.shipPhone },
    });
    await sendEmail({ to: member.email, toName: `${member.firstName} ${member.lastName}`.trim(), subject, html, type: "ORDER_CONFIRMATION" });
    await notifyNewOrder({ clientName: `${member.firstName} ${member.lastName}`.trim(), fulfilment: order.fulfilment, regionName: order.shippingRegionName, items: order.items.map((i) => ({ name: i.productName, quantity: i.quantity })) });
  } catch (err) {
    console.error("[email] order notifications:", describeError(err));
  }
}

// ---------- the admin Orders view ----------

// Staff see what they need to prepare and hand over an order, and no payment figures (as everywhere else); the Super Admin sees amounts too.
function orderView(o, items, member, isSuper) {
  const base = {
    id: o.id, status: o.status, fulfilment: o.fulfilment, placedAt: o.placedAt ? new Date(o.placedAt).toISOString() : null,
    statuses: STATUSES[o.fulfilment] || [],
    client: member ? { name: `${member.firstName} ${member.lastName}`.trim(), email: member.email, phone: member.mobile } : null,
    region: o.shippingRegionName || null,
    state: o.shipStateCode || null,
    address: o.fulfilment === "DELIVERY"
      ? { street: o.shipStreet, apartment: o.shipApartment || null, town: o.shipTown, postalCode: o.shipPostalCode || null, stateCode: o.shipStateCode || null, phone: o.shipPhone }
      : null,
    items: items.map((i) => ({ name: i.productName, quantity: i.quantity, ...(isSuper ? { unitUsd: usd(i.unitCents || 0), lineUsd: usd((i.unitCents || 0) * i.quantity) } : {}) })),
  };
  if (isSuper) {
    Object.assign(base, { subtotalUsd: usd(o.subtotalCents || 0), discountUsd: usd(o.discountCents || 0), couponCode: o.couponCode || null, shippingUsd: usd(o.shippingCents || 0), totalUsd: usd(o.totalCents || 0) });
  }
  return base;
}

module.exports = {
  FULFILMENTS, STATUSES, activeRegions, loadCart, issueOf, cartProblems, parseCheckout, price, quote, startCheckout,
  captureShopOrder, notifyOrder, orderView,
};
