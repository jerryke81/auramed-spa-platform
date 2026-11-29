// A tiny in-memory stand-in for the Prisma client, just enough for the route tests.
// No database, no network. Supports the where/select/include shapes the code uses.
const path = require("node:path");

// Column defaults the real schema applies.
const DEFAULTS = { shippingRegion: { isActive: true } , payment: { status: "PENDING", refundedCents: 0, currency: "USD", provider: "paypal" }, coupon: { isActive: true }, cancellationRequest: { status: "PENDING", refundCents: 0, depositCents: 0 }, notice: { audience: "ADMINS" }, enquiry: { status: "NEW" }, campaignRun: { status: "RUNNING", sentCount: 0, failedCount: 0 }, clientReferral: { status: "UNMATCHED" }, blogPost: { isPublished: false, updatedAt: new Date() }, booking: { status: "PENDING", rescheduleCount: 0 }, adminUser: { isActive: true, mustChangePassword: false }, passwordResetToken: { usedAt: null }, order: { status: "pending" }, membership: { status: "PENDING", paymentMethod: "MANUAL" } };

// Columns the real schema declares unique (a duplicate create fails with P2002, like the database).
const UNIQUE = {
  cancellationRequest: ["openKey"], paymentRefund: ["requestKey", "paypalRefundId"], paymentEvent: ["eventId"],
  payment: ["bookingId", "membershipId", "captureId", "orderId"], coupon: ["code"], giftCard: ["code", "paymentId"], shippingRegion: ["name"],
};

let seq = 0;
const newId = (p) => `${p}_${++seq}`;

function cmp(value, cond) {
  if (cond && typeof cond === "object" && !(cond instanceof Date)) {
    if ("in" in cond) return cond.in.includes(value);
    if ("notIn" in cond) return !cond.notIn.includes(value);
    if ("lte" in cond) return value != null && new Date(value) <= new Date(cond.lte);
    if ("not" in cond) return cond.not === null ? value != null : value !== cond.not;
    if ("gt" in cond) return value != null && new Date(value) > new Date(cond.gt);
    if ("gte" in cond) return value != null && new Date(value) >= new Date(cond.gte);
    if ("lt" in cond) return value != null && new Date(value) < new Date(cond.lt);
  }
  if (cond instanceof Date) return value != null && new Date(value).getTime() === cond.getTime();
  if (cond === null) return value == null; // a missing field counts as null, like the database
  return value === cond;
}
function matches(row, where = {}) {
  return Object.entries(where).every(([k, v]) => {
    if (k === "NOT") return !matches(row, v);
    if (k === "OR") return v.some((w) => matches(row, w));
    if (k === "tier_months") return row.tier === v.tier && row.months === v.months;
    return cmp(row[k], v);
  });
}
function project(row, select) {
  if (!select) return { ...row };
  const out = {};
  for (const [k, on] of Object.entries(select)) if (on) out[k] = row[k];
  return out;
}

function createFake(db) {
  const model = (name, extra = {}) => ({
    findUnique: async ({ where, select, include }) => {
      const r = db[name].find((x) => matches(x, where));
      return r ? decorate(name, project(r, select), include) : null;
    },
    findFirst: async ({ where, include } = {}) => {
      const r = db[name].find((x) => matches(x, where));
      return r ? decorate(name, { ...r }, include) : null;
    },
    findMany: async ({ where, select, include, orderBy, skip, take } = {}) => {
      let rows = db[name].filter((x) => matches(x, where));
      if (orderBy) {
        const [[k, dir]] = Object.entries(orderBy);
        rows = [...rows].sort((a, b) => ((typeof a[k] === "number" ? a[k] - b[k] : new Date(a[k]) - new Date(b[k]))) * (dir === "desc" ? -1 : 1));
      }
      if (skip) rows = rows.slice(skip);
      if (take != null) rows = rows.slice(0, take);
      return rows.map((r) => decorate(name, project(r, select), include));
    },
    count: async ({ where } = {}) => db[name].filter((x) => matches(x, where)).length,
    create: async ({ data }) => {
      const row = { id: newId(name), createdAt: new Date(), ...(DEFAULTS[name] || {}), ...data };
      if (name === "cancellationRequest" && !row.requestedAt) row.requestedAt = new Date(); // @default(now())
      if (name === "giftCard" && !row.purchasedAt) row.purchasedAt = new Date(); // @default(now())
      if (name === "giftCardRedemption" && !row.createdAt) row.createdAt = new Date();
      for (const col of UNIQUE[name] || []) {
        if (row[col] != null && db[name].some((x) => x[col] === row[col])) {
          throw Object.assign(new Error("Unique constraint failed on " + col), { code: "P2002" });
        }
      }
      db[name].push(row);
      return { ...row };
    },
    update: async ({ where, data }) => {
      const r = db[name].find((x) => matches(x, where));
      if (!r) throw Object.assign(new Error("not found"), { code: "P2025" });
      for (const [k, v] of Object.entries(data)) {
        r[k] = v && typeof v === "object" && "increment" in v ? r[k] + v.increment : v;
      }
      return { ...r };
    },
    updateMany: async ({ where, data }) => {
      const rows = db[name].filter((x) => matches(x, where));
      rows.forEach((r) => {
        for (const [k, v] of Object.entries(data)) {
          if (v && typeof v === "object" && !(v instanceof Date) && ("increment" in v || "decrement" in v)) r[k] = (r[k] || 0) + (v.increment || 0) - (v.decrement || 0);
          else r[k] = v;
        }
      });
      return { count: rows.length };
    },
    upsert: async ({ where, update, create }) => {
      const r = db[name].find((x) => matches(x, where));
      if (r) { Object.assign(r, update); return { ...r }; }
      const row = { id: newId(name), ...create }; db[name].push(row); return { ...row };
    },
    deleteMany: async ({ where } = {}) => {
      const keep = db[name].filter((x) => !matches(x, where));
      const count = db[name].length - keep.length;
      db[name].length = 0; db[name].push(...keep);
      return { count };
    },
    delete: async ({ where }) => {
      const i = db[name].findIndex((x) => matches(x, where));
      if (i < 0) throw Object.assign(new Error("not found"), { code: "P2025" });
      db[name].splice(i, 1);
    },
    ...extra,
  });

  // Relations the routes ask for through `include`.
  function decorate(name, row, include) {
    if (!include) return row;
    if (include.treatment) row.treatment = db.treatment.find((t) => t.id === row.treatmentId) || null;
    if (include.specialist) row.specialist = db.specialist.find((s) => s.id === row.specialistId) || null;
    if (include.member) {
      const m = db.member.find((x) => x.id === row.memberId);
      row.member = m ? project(m, include.member.select) : null;
    }
    if (include.booking) { // review -> booking, with the booking's own includes
      const b = db.booking.find((x) => x.id === row.bookingId);
      row.booking = b ? decorate("booking", { ...b }, include.booking === true ? undefined : include.booking.include) : null;
    }
    if (include.items) {
      row.items = db.orderItem.filter((i) => i.orderId === row.id).map((i) => ({
        ...i, product: db.product.find((p) => p.id === i.productId) || null,
      }));
    }
    return row;
  }

  const fake = {
    member: model("member"), membership: model("membership"), membershipAudit: model("membershipAudit"),
    membershipFee: model("membershipFee"), membershipTier: model("membershipTier"),
    booking: model("booking"), order: model("order"), orderItem: model("orderItem"),
    treatment: model("treatment"), specialist: model("specialist"), product: model("product"),
    referralCode: model("referralCode"), referral: model("referral"),
    emailLog: model("emailLog"), adminUser: model("adminUser"),
    passwordResetToken: model("passwordResetToken"), bookingRescheduleLog: model("bookingRescheduleLog"),
    treatmentSpecialist: model("treatmentSpecialist"),
    preTreatmentQuestion: model("preTreatmentQuestion"), bookingQuestionnaire: model("bookingQuestionnaire"),
    questionnaireAccessLog: model("questionnaireAccessLog"), setting: model("setting"),
    review: model("review"), loyaltyTransaction: model("loyaltyTransaction"),
    blogPost: model("blogPost"), staff: model("staff"), clientReferral: model("clientReferral"),
    enquiry: model("enquiry"), enquiryReply: model("enquiryReply"),
    shippingRegion: model("shippingRegion"), giftCard: model("giftCard"), giftCardRedemption: model("giftCardRedemption"),
    payment: model("payment"), paymentRefund: model("paymentRefund"), paymentEvent: model("paymentEvent"),
    coupon: model("coupon"), cancellationRequest: model("cancellationRequest"), notice: model("notice"), noticeRead: model("noticeRead"),
    emailCampaign: model("emailCampaign"), campaignRun: model("campaignRun"), campaignSend: model("campaignSend"),
    // Interactive transactions roll back: if the callback throws, every table is restored.
    $transaction: async (arg) => {
      if (typeof arg !== "function") return Promise.all(arg);
      const saved = Object.fromEntries(Object.entries(db).map(([k, v]) => [k, v.map((r) => ({ ...r }))]));
      try { return await arg(fake); } catch (err) {
        for (const k of Object.keys(db)) { db[k].length = 0; db[k].push(...saved[k]); }
        throw err;
      }
    },
  };
  return fake;
}

function emptyDb() {
  return {
    member: [], membership: [], membershipAudit: [], membershipFee: [], membershipTier: [],
    booking: [], order: [], orderItem: [], treatment: [], specialist: [], product: [],
    referralCode: [], referral: [], emailLog: [], adminUser: [], passwordResetToken: [], bookingRescheduleLog: [],
    treatmentSpecialist: [],
    preTreatmentQuestion: [], bookingQuestionnaire: [], questionnaireAccessLog: [], setting: [],
    review: [], loyaltyTransaction: [], blogPost: [], staff: [], clientReferral: [], emailCampaign: [], campaignRun: [], campaignSend: [], enquiry: [], enquiryReply: [], shippingRegion: [], giftCard: [], giftCardRedemption: [], payment: [], paymentRefund: [], paymentEvent: [], coupon: [], cancellationRequest: [], notice: [], noticeRead: [],
  };
}

// Install the fake as the app's prisma singleton (must run before any route is required).
function install(db) {
  const fake = createFake(db);
  const p = require.resolve(path.join("..", "..", "src", "lib", "prisma.js"));
  require.cache[p] = { id: p, filename: p, loaded: true, exports: fake };
  return fake;
}

module.exports = { emptyDb, install };
