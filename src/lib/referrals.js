// Referrals by name and phone (replaces referral codes).
//  - A client says who referred them (name and phone) at registration, or on the booking page before their
//    first appointment.
//  - The phone number is matched, in any format, to exactly one existing client: that client is the referrer
//    and the referral is PENDING. No match, several matches, or the client's own number: it is UNMATCHED with
//    a reason, and staff fix it on the Referrals page.
//  - When the referred client's FIRST appointment is confirmed, a PENDING referral becomes EARNED: the
//    referrer is owed the existing reward (10% off, applied by hand and then marked REDEEMED). Amounts and the
//    manual redemption are unchanged from the code-based system.
const prisma = require("./prisma");
const { normalizePhone, phonesMatch, isUsablePhone } = require("./phone");

const MAX_NAME = 100;
const COUNTED = ["CONFIRMED", "COMPLETED"]; // a booking that has been confirmed at some point

// Checks what the client typed. Returns { name, phone } or { error }. Messages never echo the input.
function parseReferredBy(input) {
  const b = input && typeof input === "object" ? input : {};
  const name = typeof b.name === "string" ? b.name.trim() : "";
  const phone = typeof b.phone === "string" ? b.phone.trim() : "";
  if (!name || !phone) return { error: "Please give both the name and the phone number of the person who referred you, or leave both empty." };
  if (name.length > MAX_NAME) return { error: `The referrer's name can be up to ${MAX_NAME} characters.` };
  if (!isUsablePhone(phone) || phone.length > 40) return { error: "Please enter the referrer's phone number, with the area code." };
  return { name, phone };
}

// Which client does this phone number belong to? Returns { referrerId } or { note } (why not).
async function matchReferrer(phone, refereeId, db = prisma) {
  const members = await db.member.findMany({ select: { id: true, mobile: true } });
  const own = members.find((m) => m.id === refereeId);
  if (own && phonesMatch(own.mobile, phone)) return { note: "That is the referred client's own phone number." };
  const hits = members.filter((m) => m.id !== refereeId && phonesMatch(m.mobile, phone));
  if (hits.length === 1) return { referrerId: hits[0].id };
  return { note: hits.length ? "More than one client has this phone number." : "No client has this phone number." };
}

// Has this client already had an appointment confirmed? (excluding one booking, when given)
async function hasConfirmedBooking(memberId, exceptBookingId, db = prisma) {
  const rows = await db.booking.findMany({
    where: { memberId, status: { in: COUNTED }, ...(exceptBookingId ? { id: { not: exceptBookingId } } : {}) },
    select: { id: true },
  });
  return rows.length > 0;
}

// Records the referral. Returns { referral } or { error: "ALREADY" | "TOO_LATE" } (input is checked by parseReferredBy first).
async function recordReferral(refereeId, { name, phone }, db = prisma) {
  if (await db.clientReferral.findUnique({ where: { refereeId } })) return { error: "ALREADY" };
  if (await hasConfirmedBooking(refereeId, null, db)) return { error: "TOO_LATE" };
  const m = await matchReferrer(phone, refereeId, db);
  const referral = await db.clientReferral.create({
    data: {
      refereeId, referrerName: name, referrerPhone: phone, referrerPhoneNorm: normalizePhone(phone),
      referrerId: m.referrerId || null, status: m.referrerId ? "PENDING" : "UNMATCHED", note: m.note || null,
    },
  });
  return { referral };
}

// Called when a booking has just been confirmed (PENDING -> CONFIRMED). If it is the referred client's first
// confirmed appointment and the referral is matched, the referrer has earned the reward.
async function earnOnConfirm(booking, db = prisma) {
  const referral = await db.clientReferral.findUnique({ where: { refereeId: booking.memberId } });
  if (!referral || referral.status !== "PENDING" || !referral.referrerId) return null;
  if (await hasConfirmedBooking(booking.memberId, booking.id, db)) return null; // not their first appointment
  const { count } = await db.clientReferral.updateMany({
    where: { id: referral.id, status: "PENDING" },
    data: { status: "EARNED", earnedBookingId: booking.id, earnedAt: new Date() },
  });
  return count ? referral.id : null;
}

// Staff pick the right client for an unmatched (or wrong) referral. If the referred client has already had an
// appointment confirmed, the reward is earned straight away; otherwise it waits for that first confirmation.
async function setReferrer(referralId, referrerId, adminId, db = prisma) {
  const referral = await db.clientReferral.findUnique({ where: { id: referralId } });
  if (!referral) return { error: "NOT_FOUND" };
  if (["EARNED", "REDEEMED"].includes(referral.status)) return { error: "LOCKED" };
  if (referrerId === referral.refereeId) return { error: "SELF" };
  const client = await db.member.findUnique({ where: { id: referrerId }, select: { id: true } });
  if (!client) return { error: "NO_CLIENT" };
  const first = await db.booking.findMany({ where: { memberId: referral.refereeId, status: { in: COUNTED } }, orderBy: { requestedDatetime: "asc" } });
  const data = { referrerId: client.id, matchedById: adminId || null, note: null };
  if (first.length) Object.assign(data, { status: "EARNED", earnedBookingId: first[0].id, earnedAt: new Date() });
  else Object.assign(data, { status: "PENDING" });
  return { referral: await db.clientReferral.update({ where: { id: referral.id }, data }) };
}

// Staff correct what was typed (name, phone) and the system tries to match again.
async function correctDetails(referralId, input, db = prisma) {
  const referral = await db.clientReferral.findUnique({ where: { id: referralId } });
  if (!referral) return { error: "NOT_FOUND" };
  if (["EARNED", "REDEEMED"].includes(referral.status)) return { error: "LOCKED" };
  const parsed = parseReferredBy(input);
  if (parsed.error) return { error: "INVALID", message: parsed.error };
  const m = await matchReferrer(parsed.phone, referral.refereeId, db);
  const updated = await db.clientReferral.update({
    where: { id: referral.id },
    data: {
      referrerName: parsed.name, referrerPhone: parsed.phone, referrerPhoneNorm: normalizePhone(parsed.phone),
      referrerId: m.referrerId || null, status: m.referrerId ? "PENDING" : "UNMATCHED", note: m.note || null,
    },
  });
  if (m.referrerId) return setReferrer(updated.id, m.referrerId, null, db); // re-check whether it is earned already
  return { referral: updated };
}

module.exports = { parseReferredBy, matchReferrer, recordReferral, earnOnConfirm, setReferrer, correctDetails, hasConfirmedBooking };
