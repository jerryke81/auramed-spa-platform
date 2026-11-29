// A membership paid online. The PayPal return and the webhook both come here, any number of times, in any order.
// The amount is checked against the membership's own price (never the browser's), the payment is recorded in the
// Payments table, and the membership is activated with the same rules as "Mark paid and activate" (svc.activate):
// a same-tier renewal starts when the current one ends, and a different tier is refused while one is running.
// Super Admin and Staff then get an in-app notice and an email (no amounts: Staff do not see finance figures).
const prisma = require("./prisma");
const paypal = require("./paypal");
const svc = require("./membershipService");
const { summarize } = require("./membership");
const { createNotice, emailAdmins, SITE } = require("./notices");
const { membershipPaidStaffEmail } = require("./emailTemplates");
const { toCents, usd } = require("./paymentRules");
const { describeError } = require("./safeLog");

const ddmmyyyy = (d) => {
  const o = {};
  for (const p of new Intl.DateTimeFormat("en-GB", { timeZone: "America/Chicago", day: "2-digit", month: "2-digit", year: "numeric" }).formatToParts(new Date(d))) o[p.type] = p.value;
  return `${o.day}/${o.month}/${o.year}`;
};

async function recordPayment(m, orderId, capture) {
  const cents = toCents(m.priceUsd);
  try {
    await prisma.payment.create({
      data: {
        kind: "MEMBERSHIP", membershipId: m.id, memberId: m.memberId, provider: "paypal", status: "PAID", currency: "USD",
        amountCents: cents, amountUsd: Number(usd(cents)), providerRef: orderId, captureId: capture.id || null, capturedAt: new Date(),
      },
    });
  } catch (err) {
    // A repeat of this same payment (the return and the webhook both ran): already recorded.
  }
}

// -> { state: "ACTIVE" | "NOT_PAID" | "UNKNOWN" | "PAID_NOT_ACTIVE" | <membership status> }
async function completeMembershipPayment(orderId) {
  const m = orderId ? await prisma.membership.findUnique({ where: { paymentRef: String(orderId) } }) : null;
  if (!m) return { state: "UNKNOWN" };
  if (m.status === "ACTIVE") return { state: "ACTIVE" };
  if (m.status !== "PENDING") return { state: m.status };

  let cap;
  try {
    cap = await paypal.captureOrder(String(orderId), `capture-m-${m.id}`);
  } catch (err) {
    console.error("[membership] PayPal capture failed:", describeError(err));
    return { state: "NOT_PAID" };
  }
  if (!cap.completed) return { state: "NOT_PAID" };
  const c = cap.capture;
  if (c.currency !== "USD" || c.amountCents !== toCents(m.priceUsd)) {
    console.error("[membership] PayPal captured an unexpected amount for a membership order");
    await createNotice({ kind: "PAYMENT_ATTENTION", audience: "SUPER_ADMIN", title: "A membership payment needs checking", body: "PayPal captured an amount that does not match a membership price. The membership was not activated. Please check PayPal.", link: "/admin/members.html" });
    return { state: "NOT_PAID" };
  }

  const before = summarize(await prisma.membership.findMany({ where: { memberId: m.memberId } }));
  const renewal = before.state === "ACTIVE" && before.tier === m.tier;
  await recordPayment(m, String(orderId), c);
  const r = await svc.activate(m.id, { type: "SYSTEM", id: null }, { action: "PAID_ONLINE", note: "PayPal order " + orderId });
  if (r.error === "NOT_PENDING") return { state: "ACTIVE" }; // the other caller activated it
  if (r.error) {
    await createNotice({ kind: "PAYMENT_ATTENTION", audience: "SUPER_ADMIN", title: "A membership was paid but not activated", body: `A client paid for a membership but it could not be activated (${r.error}). Please look at it on the Members page, and refund it in PayPal if needed.`, link: "/admin/members.html" });
    return { state: "PAID_NOT_ACTIVE" };
  }

  // Winner only: tell the team.
  try {
    const member = await prisma.member.findUnique({ where: { id: m.memberId }, select: { firstName: true, lastName: true } });
    const name = member ? `${member.firstName} ${member.lastName}`.trim() : "A client";
    const until = ddmmyyyy(r.membership.expiresAt);
    const months = `${m.months} ${m.months === 1 ? "month" : "months"}`;
    await createNotice({
      kind: "MEMBERSHIP_PAID", audience: "ADMINS", title: renewal ? "Membership renewed" : "New membership",
      body: `${name}, ${m.tier}, ${months}. Active until ${until}.`, link: "/admin/members.html",
    });
    emailAdmins({ roles: ["SUPER_ADMIN", "STAFF"], type: "MEMBERSHIP_PAID", ...membershipPaidStaffEmail({ name, tier: m.tier, months: m.months, renewal, untilStamp: until, adminUrl: `${SITE()}/admin/members.html` }) }).catch(() => {});
  } catch (err) {
    console.error("[membership] could not notify the team:", describeError(err));
  }
  return { state: "ACTIVE" };
}

module.exports = { completeMembershipPayment };
