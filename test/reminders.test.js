// Reminder timing, the no-duplicate rule, the skip rules, and "thank you once per booking".
// Logic only: these call the pure decision functions, with no database and no email.
const test = require("node:test");
const assert = require("node:assert/strict");

const R = require("../src/lib/reminders");
const { shouldSendThankYou } = require("../src/lib/thankYou");

const HOUR = 3600e3;
const DAY = 24 * HOUR;

// A confirmed booking that starts `msAhead` from `now`, booked and confirmed `bookedAgo` before now.
function booking({ now, msAhead, bookedAgo = 60 * DAY, confirmedAgo = null, status = "CONFIRMED" }) {
  const t = now.getTime();
  return {
    id: "b1",
    status,
    requestedDatetime: new Date(t + msAhead),
    createdAt: new Date(t - bookedAgo),
    confirmedAt: confirmedAgo === null ? new Date(t - bookedAgo) : new Date(t - confirmedAgo),
  };
}

const NOW = new Date("2026-12-01T15:00:00Z");

test("the four offsets are two weeks, one week, one day and three hours, longest first", () => {
  assert.deepEqual(R.OFFSET_KEYS, ["TWO_WEEKS", "ONE_WEEK", "ONE_DAY", "THREE_HOURS"]);
  assert.deepEqual(R.OFFSETS.map((o) => o.ms), [14 * DAY, 7 * DAY, 1 * DAY, 3 * HOUR]);
  assert.equal(R.LONGEST_MS, 14 * DAY);
  // Each one becomes due exactly that far before the start.
  const start = new Date("2026-12-20T18:00:00Z");
  assert.deepEqual(R.dueAtFor(start, 14 * DAY), new Date("2026-12-06T18:00:00Z"));
  assert.deepEqual(R.dueAtFor(start, 7 * DAY), new Date("2026-12-13T18:00:00Z"));
  assert.deepEqual(R.dueAtFor(start, 1 * DAY), new Date("2026-12-19T18:00:00Z"));
  assert.deepEqual(R.dueAtFor(start, 3 * HOUR), new Date("2026-12-20T15:00:00Z"));
});

test("each reminder fires only once its moment has arrived, and not a minute before", () => {
  // Booked well in advance, so every offset is allowed in principle.
  const far = (msAhead) => booking({ now: NOW, msAhead, bookedAgo: 90 * DAY });

  // 20 days out: nothing is due yet.
  assert.deepEqual(R.dueOffsets(far(20 * DAY), NOW), []);
  // A minute before the two-week mark: still nothing.
  assert.deepEqual(R.dueOffsets(far(14 * DAY + 60e3), NOW), []);
  // Exactly at the two-week mark: that one is due.
  assert.deepEqual(R.dueOffsets(far(14 * DAY), NOW), ["TWO_WEEKS"]);
  // Just inside two weeks: still only the two-week one.
  assert.deepEqual(R.dueOffsets(far(13 * DAY), NOW), ["TWO_WEEKS"]);
  // Exactly one week out, with nothing sent yet: both overdue ones come back, longest first.
  assert.deepEqual(R.dueOffsets(far(7 * DAY), NOW), ["TWO_WEEKS", "ONE_WEEK"]);
  // One day out: three of them.
  assert.deepEqual(R.dueOffsets(far(1 * DAY), NOW), ["TWO_WEEKS", "ONE_WEEK", "ONE_DAY"]);
  // Three hours out: all four.
  assert.deepEqual(R.dueOffsets(far(3 * HOUR), NOW), ["TWO_WEEKS", "ONE_WEEK", "ONE_DAY", "THREE_HOURS"]);
});

test("a reminder already recorded is never sent again", () => {
  const b = booking({ now: NOW, msAhead: 3 * HOUR, bookedAgo: 90 * DAY });
  // With the first three recorded, only the three-hour one is left.
  assert.deepEqual(R.dueOffsets(b, NOW, ["TWO_WEEKS", "ONE_WEEK", "ONE_DAY"]), ["THREE_HOURS"]);
  // With all four recorded, nothing at all.
  assert.deepEqual(R.dueOffsets(b, NOW, R.OFFSET_KEYS), []);
  // Order of the record does not matter, and an unknown key is ignored.
  assert.deepEqual(R.dueOffsets(b, NOW, ["THREE_HOURS", "ONE_DAY", "SOMETHING_ELSE", "ONE_WEEK", "TWO_WEEKS"]), []);
  // Running the same moment twice sends nothing the second time, which is what the job relies on.
  const first = R.dueOffsets(b, NOW, []);
  assert.deepEqual(R.dueOffsets(b, NOW, first), []);
});

test("a reminder whose moment passed before the booking was made is skipped for good", () => {
  // The example from the brief: booked two days ahead gets the one-day and three-hour ones only.
  const twoDays = booking({ now: NOW, msAhead: 2 * DAY, bookedAgo: 1 * HOUR });
  assert.deepEqual(R.dueOffsets(twoDays, NOW), [], "nothing is due the moment it is booked");

  // A day later, the one-day reminder falls due. The two-week and one-week ones never do.
  const dayLater = new Date(NOW.getTime() + 1 * DAY);
  assert.deepEqual(R.dueOffsets(twoDays, dayLater), ["ONE_DAY"]);
  // Three hours before the start, the last one joins it.
  const nearly = new Date(NOW.getTime() + 2 * DAY - 3 * HOUR);
  assert.deepEqual(R.dueOffsets(twoDays, nearly, ["ONE_DAY"]), ["THREE_HOURS"]);
  // At no point does either of the long ones appear.
  for (const at of [NOW, dayLater, nearly, new Date(NOW.getTime() + 2 * DAY - 60e3)]) {
    const due = R.dueOffsets(twoDays, at);
    assert.ok(!due.includes("TWO_WEEKS"), "two-week reminder must never fire");
    assert.ok(!due.includes("ONE_WEEK"), "one-week reminder must never fire");
  }

  // Booked one hour ahead: even the three-hour reminder is already past, so nothing is sent.
  const soon = booking({ now: NOW, msAhead: 1 * HOUR, bookedAgo: 5 * 60e3 });
  assert.deepEqual(R.dueOffsets(soon, NOW), []);
});

test("confirming late does not release the reminders whose moments have already gone", () => {
  // Requested 30 days ahead but only confirmed 10 days before the start: the two-week reminder
  // was due while it was still an unconfirmed request, so it is skipped.
  const b = {
    id: "b2", status: "CONFIRMED",
    requestedDatetime: new Date(NOW.getTime() + 10 * DAY),
    createdAt: new Date(NOW.getTime() - 20 * DAY),
    confirmedAt: new Date(NOW.getTime()),
  };
  assert.deepEqual(R.dueOffsets(b, NOW), [], "nothing fires the instant it is confirmed");
  const atOneWeek = new Date(NOW.getTime() + 3 * DAY);
  assert.deepEqual(R.dueOffsets(b, atOneWeek), ["ONE_WEEK"], "only the ones still ahead at confirmation");
  // eligibleFrom is the later of the two timestamps.
  assert.deepEqual(R.eligibleFrom(b), new Date(NOW.getTime()));
  assert.deepEqual(
    R.eligibleFrom({ createdAt: new Date("2026-11-01T00:00:00Z"), confirmedAt: null }),
    new Date("2026-11-01T00:00:00Z"),
    "no confirmation time falls back to when it was created"
  );
});

test("only confirmed bookings get reminders, and never once the appointment has started", () => {
  for (const status of ["CANCELLED", "DECLINED", "PENDING", "COMPLETED"]) {
    const b = booking({ now: NOW, msAhead: 1 * DAY, bookedAgo: 90 * DAY, status });
    assert.deepEqual(R.dueOffsets(b, NOW), [], `${status} must get nothing`);
  }
  // Confirmed, same timing: this one does.
  assert.ok(R.dueOffsets(booking({ now: NOW, msAhead: 1 * DAY, bookedAgo: 90 * DAY }), NOW).length > 0);

  // At or after the start time, nothing goes out, however much is unsent.
  const started = booking({ now: NOW, msAhead: 0, bookedAgo: 90 * DAY });
  assert.deepEqual(R.dueOffsets(started, NOW), []);
  const past = booking({ now: NOW, msAhead: -30 * 60e3, bookedAgo: 90 * DAY });
  assert.deepEqual(R.dueOffsets(past, NOW), []);
  // A minute before the start, the three-hour reminder can still go.
  const justBefore = booking({ now: NOW, msAhead: 60e3, bookedAgo: 90 * DAY });
  assert.ok(R.dueOffsets(justBefore, NOW).includes("THREE_HOURS"));
});

test("bad or missing input is ignored rather than throwing", () => {
  assert.deepEqual(R.dueOffsets(null, NOW), []);
  assert.deepEqual(R.dueOffsets(undefined, NOW), []);
  assert.deepEqual(R.dueOffsets({ status: "CONFIRMED", requestedDatetime: "not a date", createdAt: NOW }, NOW), []);
  assert.equal(R.offsetOf("NOPE"), null);
  assert.equal(R.offsetOf("ONE_DAY").ms, 1 * DAY);
});

// ---- the thank-you note ----

test("the thank-you goes out once per booking", () => {
  const done = { id: "b1", status: "COMPLETED" };
  // Nothing sent yet: send it.
  assert.deepEqual(shouldSendThankYou(done, []), { send: true, reason: null });
  // Already sent: never again, however many times the booking is marked complete.
  assert.deepEqual(shouldSendThankYou(done, [{ type: "THANK_YOU", status: "SENT" }]), { send: false, reason: "already-sent" });
  assert.deepEqual(
    shouldSendThankYou(done, [{ type: "THANK_YOU", status: "SENT" }, { type: "THANK_YOU", status: "SENT" }]),
    { send: false, reason: "already-sent" }
  );
  // Other emails on the same booking do not count as a thank-you.
  assert.equal(shouldSendThankYou(done, [{ type: "REVIEW_REQUEST", status: "SENT" }, { type: "REMINDER", status: "SENT" }]).send, true);
  // An attempt that failed or was skipped does not block a later one.
  assert.equal(shouldSendThankYou(done, [{ type: "THANK_YOU", status: "FAILED" }]).send, true);
  assert.equal(shouldSendThankYou(done, [{ type: "THANK_YOU", status: "SKIPPED" }]).send, true);
  // But once one of those later attempts succeeds, it is closed.
  assert.equal(shouldSendThankYou(done, [{ type: "THANK_YOU", status: "FAILED" }, { type: "THANK_YOU", status: "SENT" }]).send, false);
});

test("the thank-you is only for a completed booking", () => {
  for (const status of ["CONFIRMED", "PENDING", "CANCELLED", "DECLINED"]) {
    assert.deepEqual(shouldSendThankYou({ id: "b1", status }, []), { send: false, reason: "not-complete" });
  }
  assert.equal(shouldSendThankYou(null, []).send, false);
  assert.equal(shouldSendThankYou(undefined, []).send, false);
  // A missing log list is treated as nothing sent yet.
  assert.equal(shouldSendThankYou({ id: "b1", status: "COMPLETED" }).send, true);
});
