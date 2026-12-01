// Explicit whitelists for everything that leaves the server about a client.
// Never return a raw Member, Membership or Booking row: Member holds the
// password hash, date of birth, address and health data.
const { summarize, stateOf, daysLeft, isRetiredTier, successorOf } = require("./membership");

const money = (d) => (d == null ? null : Number(Number(d).toFixed(2)));

// Used by prisma `select` in staff-facing queries (booking queue, schedule, emails).
const MEMBER_QUEUE_FIELDS = {
  id: true, firstName: true, lastName: true, email: true, mobile: true,
};

// What a client sees about their own membership.
function membershipView(sum) {
  return {
    state: sum.state, // ACTIVE | PENDING | EXPIRED | NONE
    isMember: sum.state === "ACTIVE",
    tier: sum.tier,
    // True for a package that is no longer sold (PREMIUM, VIP). The membership itself still
    // runs to its end date: tierSuccessor is what we offer the client once it does.
    tierRetired: isRetiredTier(sum.tier),
    tierSuccessor: successorOf(sum.tier),
    startsAt: sum.startsAt,
    expiresAt: sum.expiresAt,
    daysLeft: sum.daysLeft,
    pending: sum.pending
      ? { id: sum.pending.id, tier: sum.pending.tier, months: sum.pending.months, priceUsd: money(sum.pending.priceUsd), requestedAt: sum.pending.createdAt }
      : null,
  };
}

// A client's own bookings: no specialist email, no internal fields.
function ownBookingView(b) {
  return {
    id: b.id,
    status: b.status,
    requestedDatetime: b.requestedDatetime,
    rescheduleCount: b.rescheduleCount || 0,
    // "COMPLETED" | "PENDING" | null: whether the pre-treatment questionnaire is answered. Never the answers.
    questionnaire: b.formStatus || null,
    canEditQuestionnaire: !!b.formStatus && ["PENDING", "CONFIRMED"].includes(b.status),
    canReschedule: ["PENDING", "CONFIRMED"].includes(b.status) && new Date(b.requestedDatetime) > new Date() && (b.rescheduleCount || 0) < 1,
    treatment: b.treatment ? { id: b.treatment.id, name: b.treatment.name, durationValue: b.treatment.durationValue, durationUnit: b.treatment.durationUnit } : null,
    specialist: b.specialist ? { name: b.specialist.name, photoUrl: b.specialist.photoUrl } : null,
  };
}

function selfView(member, memberships, bookings) {
  return {
    id: member.id,
    firstName: member.firstName,
    lastName: member.lastName,
    email: member.email,
    mobile: member.mobile,
    loyaltyPoints: member.loyaltyPoints,
    // The portal reads this on every page: an imported client must choose their own password
    // before they can use the account.
    mustChangePassword: member.mustChangePassword === true,
    membership: membershipView(summarize(memberships)),
    bookings: (bookings || []).map(ownBookingView),
  };
}

// Admin "Clients" list (Super Admin only).
function clientAdminRow(member, memberships) {
  const sum = summarize(memberships);
  return {
    id: member.id,
    firstName: member.firstName, lastName: member.lastName,
    email: member.email, mobile: member.mobile,
    createdAt: member.createdAt,
    membershipState: sum.state, membershipTier: sum.tier, membershipExpiresAt: sum.expiresAt,
    marketingUnsubscribedAt: member.emailUnsubscribedAt || null, // unsubscribed from campaign (marketing) email
  };
}

// What Staff and Specialists see in the Clients panel: read-only, and only name, email, phone, whether the
// person is a client or a member, and the member's tier. No dates of birth, addresses, health data or history.
function clientLimitedRow(member, memberships) {
  const sum = summarize(memberships);
  const isMember = sum.state === "ACTIVE";
  return {
    id: member.id,
    name: `${member.firstName} ${member.lastName}`.trim(),
    email: member.email, phone: member.mobile,
    status: isMember ? "MEMBER" : "CLIENT",
    tier: isMember ? sum.tier : null,
    marketingUnsubscribed: !!member.emailUnsubscribedAt,
  };
}

// Admin "Members" rows. Staff get name, tier and dates only; Super Admin also gets contact details.
function memberRow(member, m, now, isSuper) {
  const row = {
    membershipId: m.id,
    clientId: member.id,
    name: `${member.firstName} ${member.lastName}`.trim(),
    tier: m.tier,
    months: m.months,
    startsAt: m.startsAt,
    expiresAt: m.expiresAt,
    daysLeft: daysLeft(m.expiresAt, now),
    state: stateOf(m, now),
  };
  if (isSuper) {
    row.email = member.email;
    row.mobile = member.mobile;
    row.priceUsd = money(m.priceUsd);
  }
  return row;
}

function pendingRow(member, m, isSuper) {
  const row = {
    membershipId: m.id, clientId: member.id,
    name: `${member.firstName} ${member.lastName}`.trim(),
    tier: m.tier, months: m.months, priceUsd: money(m.priceUsd),
    paymentMethod: m.paymentMethod, requestedAt: m.createdAt,
  };
  if (isSuper) { row.email = member.email; row.mobile = member.mobile; }
  return row;
}

function auditView(a) {
  return {
    id: a.id, action: a.action, actorType: a.actorType, actorId: a.actorId,
    oldStatus: a.oldStatus, newStatus: a.newStatus, oldTier: a.oldTier, newTier: a.newTier,
    oldExpiresAt: a.oldExpiresAt, newExpiresAt: a.newExpiresAt, note: a.note, createdAt: a.createdAt,
  };
}

module.exports = {
  MEMBER_QUEUE_FIELDS, money,
  membershipView, ownBookingView, selfView, clientAdminRow, clientLimitedRow, memberRow, pendingRow, auditView,
};
