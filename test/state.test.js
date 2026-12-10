// Run with: node --test
// The rules that decide which request reaches a real person when you click ✕, Cancel or Decline.
const test = require('node:test');
const assert = require('node:assert');
const { meetingState, dropPlan, takesTime } = require('../src/state.js');

const now = new Date('2026-12-12T10:00:00Z');
const later = new Date('2026-12-12T12:00:00Z');
const earlier = new Date('2026-12-12T08:00:00Z');

test('a request they sent you is incoming and pending', () => {
  const s = meetingState({ status: 'PENDING', myStatus: 'PENDING', iOrganized: false, end: later }, now);
  assert.deepStrictEqual([s.pending, s.incoming, s.confirmed, s.gone, s.over], [true, true, false, false, false]);
});

test('a request you sent is pending but not incoming', () => {
  const s = meetingState({ status: 'PENDING', myStatus: 'GOING', iOrganized: true, end: later }, now);
  assert.deepStrictEqual([s.pending, s.incoming, s.confirmed], [true, false, false]);
});

test('accepted by both is confirmed', () => {
  const s = meetingState({ status: 'CONFIRMED', myStatus: 'GOING', iOrganized: false, end: later }, now);
  assert.deepStrictEqual([s.confirmed, s.pending, s.gone, s.blocksTime], [true, false, false, true]);
});

test('cancelled, declined and not going are all gone, in either spelling', () => {
  for (const m of [{ status: 'CANCELED' }, { status: 'CANCELLED' }, { status: 'DECLINED' }, { status: 'CONFIRMED', myStatus: 'NOT_GOING' }, { status: 'PENDING', myStatus: 'DECLINED' }]) {
    const s = meetingState(m, now);
    assert.strictEqual(s.gone, true, JSON.stringify(m));
    assert.strictEqual(s.pending, false, JSON.stringify(m));
    assert.strictEqual(s.confirmed, false, JSON.stringify(m));
    assert.strictEqual(s.blocksTime, false, JSON.stringify(m));
    assert.strictEqual(dropPlan(m, true, now), null, JSON.stringify(m));
  }
});

test('over means the end has passed', () => {
  assert.strictEqual(meetingState({ status: 'CONFIRMED', end: earlier }, now).over, true);
  assert.strictEqual(meetingState({ status: 'CONFIRMED', end: later }, now).over, false);
  assert.strictEqual(meetingState({ status: 'CONFIRMED' }, now).over, false);
});

test('an agenda item (status only) reads the same way', () => {
  assert.strictEqual(meetingState({ kind: 'meeting', status: 'PENDING' }).pending, true);
  assert.strictEqual(takesTime({ kind: 'meeting', status: 'CANCELED' }), false);
  assert.strictEqual(takesTime({ kind: 'meeting', status: 'PENDING' }), true);
  assert.strictEqual(takesTime({ kind: 'session' }), true);
});

test('dropping their request declines it as a request when Swapcard still lists it', () => {
  const m = { status: 'PENDING', myStatus: 'PENDING', iOrganized: false };
  assert.strictEqual(dropPlan(m, true, now).act, 'declineRequest');
  assert.strictEqual(dropPlan(m, false, now).act, 'notGoing');
  assert.strictEqual(dropPlan(m, true, now).verb, 'decline');
});

test('dropping your own request or your own meeting cancels it for everyone', () => {
  assert.deepStrictEqual([dropPlan({ status: 'PENDING', iOrganized: true }, false, now).act, dropPlan({ status: 'PENDING', iOrganized: true }, false, now).label], ['cancel', 'Cancel request']);
  assert.deepStrictEqual([dropPlan({ status: 'CONFIRMED', myStatus: 'GOING', iOrganized: true }, false, now).act, dropPlan({ status: 'CONFIRMED', iOrganized: true }, false, now).label], ['cancel', 'Cancel meeting']);
});

test('dropping a confirmed meeting someone else set up only takes you out, never cancels it', () => {
  const p = dropPlan({ status: 'CONFIRMED', myStatus: 'GOING', iOrganized: false }, true, now);
  assert.deepStrictEqual([p.act, p.label], ['notGoing', 'Decline meeting']);
});

test('missing input does not throw', () => {
  assert.strictEqual(meetingState(null).gone, false);
  assert.strictEqual(meetingState({}).confirmed, true);
});
