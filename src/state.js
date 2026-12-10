// Calmer Card: what state a 1:1 meeting is in, and what taking yourself out of it means.
// Every screen that asks "is this pending, gone, mine to cancel?" asks here, because the answer
// decides which request goes to a real person. Pure (no page, no network), so `node --test`
// can run it: see test/state.test.js.
(() => {
  // m: a meeting as data.js shapes it. A full meeting has { status, myStatus, iOrganized, end };
  // an agenda item only has { status, end }, which reads the same way with less to go on.
  const meetingState = (m, now = new Date()) => {
    const status = (m && m.status) || '';
    const mine = (m && m.myStatus) || '';
    const gone = /CANCEL|DECLIN/.test(status) || /DECLIN|NOT_GOING/.test(mine);
    const pending = !gone && (status === 'PENDING' || mine === 'PENDING');
    const iOrganized = !!(m && m.iOrganized);
    return {
      gone,                                   // cancelled, or someone declined
      pending,                                // asked, not answered yet
      incoming: pending && !iOrganized,       // they asked you
      iOrganized,
      confirmed: !gone && !pending,
      over: !!(m && m.end) && m.end <= now,
      blocksTime: !gone,                      // still takes up that time on your day
    };
  };

  // Taking yourself out of a meeting: which request that is, and the words for it.
  // hasRequest: Swapcard still lists their request to you (only then can it be declined as one).
  //   act 'declineRequest' answers their request, 'notGoing' sets you as not going, 'cancel'
  //   cancels the meeting for everyone.
  const dropPlan = (m, hasRequest, now = new Date()) => {
    const s = meetingState(m, now);
    if (s.gone) return null;
    if (s.incoming) return { act: hasRequest ? 'declineRequest' : 'notGoing', label: 'Decline', ask: 'Decline?', verb: 'decline', done: 'Declined' };
    if (s.pending) return { act: 'cancel', label: 'Cancel request', ask: 'Cancel request?', verb: 'cancel', done: 'Request cancelled' };
    if (s.iOrganized) return { act: 'cancel', label: 'Cancel meeting', ask: 'Cancel meeting?', verb: 'cancel', done: 'Meeting cancelled' };
    return { act: 'notGoing', label: 'Decline meeting', ask: 'Decline meeting?', verb: 'decline', done: 'Meeting declined' };
  };

  // Something on your agenda that takes up its time (a cancelled or declined meeting doesn't).
  const takesTime = (item) => !(item && item.kind === 'meeting' && meetingState(item).gone);

  if (typeof module !== 'undefined' && module.exports) module.exports = { meetingState, dropPlan, takesTime };
  const CC = typeof window !== 'undefined' && window.CalmerCard;
  if (CC && !CC.meetingState) Object.assign(CC, { meetingState, dropPlan, takesTime });
})();
