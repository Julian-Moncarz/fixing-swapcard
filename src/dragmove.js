// Drag a confirmed 1:1 on the Schedule calendar to another time. Dragging shows the slots you and
// the other person are both free in; dropping on one asks once ("Move meeting with … to …?")
// and only then reschedules it, because the other person is told. Stock Swapcard needs the
// meeting page, a Reschedule button and its slot list for the same thing.
(() => {
  const CC = window.CalmerCard;
  if (!CC || CC.dragMove) return;
  const { h, sc, ui } = CC;

  const isCalendarPage = () => CC.route().page === 'my-schedule' && !!document.querySelector(sc('styles__ColumnsWrapper'));
  const columns = () => CC.$$(sc('styles__ColumnContainer'), document.querySelector(sc('styles__ColumnsWrapper')) || document);
  const pxPerMin = () => {
    const tops = CC.$$(sc('hour-line__Line')).map((l) => parseFloat(l.style.top)).filter((x) => !isNaN(x)).sort((a, b) => a - b);
    for (let i = 1; i < tops.length; i++) if (tops[i] - tops[i - 1] > 10) return (tops[i] - tops[i - 1]) / 60;
    return 2;
  };

  let drag = null;        // the drag in progress
  let pop = null;         // the "Move meeting?" question, while it is up
  let swallowUntil = 0;   // the click that ends a drag must not open the meeting
  let escaped = false;    // Escape ended a drag while the button was still down
  let sending = false;    // the move is on its way and can no longer be taken back

  const tip = h('div', { class: 'cc-mv-tip', hidden: true });
  const cleanup = () => {
    CC.$$('.cc-mv-layer').forEach((l) => l.remove());
    tip.hidden = true;
    document.documentElement.classList.remove('cc-moving');
    if (pop) { pop.remove(); pop = null; }
  };
  const cancel = () => { drag = null; cleanup(); };

  const say = (text, e) => {
    if (!tip.isConnected) document.body.append(tip);
    tip.textContent = text;
    tip.hidden = false;
    if (e) { tip.style.left = e.clientX + 14 + 'px'; tip.style.top = e.clientY + 16 + 'px'; }
  };

  // Look the meeting up and draw every slot it could move to.
  const start = async (d, e) => {
    document.documentElement.classList.add('cc-moving');
    (window.getSelection && window.getSelection() || { removeAllRanges() {} }).removeAllRanges();
    say('Finding times you’re both free…', e);
    try {
      const m = await CC.data.meeting(d.id);
      if (drag !== d) return;
      const other = m.others[0];
      // Moving a group meeting moves everyone, and only one person's free time is checked here.
      if (m.others.length > 1) { d.state = 'no'; say('A group meeting can’t be moved from here. Open it to reschedule.'); return; }
      const confirmed = !(m.status === 'PENDING' || m.myStatus === 'PENDING') && !/CANCEL|DECLIN/.test(m.status || '') && !/DECLIN|NOT_GOING/.test(m.myStatus || '');
      if (!other || !confirmed) { d.state = 'no'; say(confirmed ? 'This meeting can’t be moved from here.' : 'Only a confirmed meeting can be moved.'); return; }
      if (m.end <= CC.now()) { d.state = 'no'; say('This meeting is already over.'); return; }
      const slots = (await CC.data.mutualSlots([other.id])).filter((s) => s.end > CC.now() && +s.start !== +m.start);
      if (drag !== d) return;
      d.meeting = m;
      d.targets = [];
      const ppm = pxPerMin();
      columns().forEach((col) => {
        const key = col.dataset.ccDayKey;
        if (!key) return;
        const layer = h('div', { class: 'cc-mv-layer' });
        for (const s of slots.filter((x) => ui.dayKey(x.start) === key)) {
          const el = h('div', { class: 'cc-mv-target', style: { top: ui.minutes(s.start) * ppm + 'px', height: Math.max(10, ((s.end - s.start) / 60000) * ppm - 2) + 'px' } });
          layer.append(el);
          d.targets.push({ slot: s, el, col });
        }
        col.append(layer);
      });
      d.state = 'ready';
      say(d.targets.length ? 'Drop on a time you’re both free' : `No other time works for you and ${other.firstName || 'them'} on these days.`);
    } catch (err) {
      if (drag === d) { d.state = 'no'; say('Couldn’t load free times: ' + (err.message || err)); }
    }
  };

  // The target under the pointer (or the nearest one in that column, within a slot's reach).
  const targetAt = (d, e) => {
    let best = null, bestD = Infinity;
    for (const t of d.targets || []) {
      const cr = t.col.getBoundingClientRect();
      if (e.clientX < cr.left || e.clientX > cr.right) continue;
      const r = t.el.getBoundingClientRect();
      const dist = e.clientY < r.top ? r.top - e.clientY : e.clientY > r.bottom ? e.clientY - r.bottom : 0;
      if (dist < bestD) { bestD = dist; best = t; }
    }
    return bestD <= 24 ? best : null;
  };

  const onDown = (e) => {
    if (e.button !== 0 || !isCalendarPage() || pop) return;
    if (e.target.closest('.cc-own-x, button, input')) return;
    const block = e.target.closest(sc('timeline-block__BlockWrapper'));
    const a = block && block.querySelector('a[href*="/meeting/"]');
    const id = a && (a.getAttribute('href').match(/\/meeting\/([^/?#]+)/) || [])[1];
    if (!id) return;
    drag = { id, x0: e.clientX, y0: e.clientY, moved: false, state: 'idle', targets: [], hot: null };
  };

  const onMove = (e) => {
    const d = drag;
    if (!d) return;
    if (!(e.buttons & 1)) { cancel(); return; }
    if (!d.moved) {
      if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 8) return;
      d.moved = true;
      start(d, e);
    }
    tip.style.left = e.clientX + 14 + 'px';
    tip.style.top = e.clientY + 16 + 'px';
    if (d.state !== 'ready') return;
    const t = targetAt(d, e);
    if (t === d.hot) return;
    if (d.hot) d.hot.el.classList.remove('cc-mv-hot');
    d.hot = t;
    if (t) { t.el.classList.add('cc-mv-hot'); say(`Move to ${ui.day(t.slot.start)} ${ui.range(t.slot.start, t.slot.end)}`); }
    else say('Drop on a time you’re both free');
  };

  const onUp = (e) => {
    if (escaped) { escaped = false; swallowUntil = Date.now() + 400; }
    const d = drag;
    if (!d) return;
    drag = null;
    if (!d.moved) return; // a plain click: the meeting opens as usual
    swallowUntil = Date.now() + 400;
    const t = d.state === 'ready' ? targetAt(d, e) : null;
    if (!t) { cleanup(); return; }
    // Keep only the chosen slot on screen while the question is up.
    CC.$$('.cc-mv-target').forEach((el) => { if (el !== t.el) el.remove(); });
    t.el.classList.add('cc-mv-hot');
    tip.hidden = true;
    ask(d.meeting, t.slot, e);
  };

  const ask = (m, slot, e) => {
    const other = m.others[0];
    const first = other.firstName || 'them';
    const when = `${ui.day(slot.start)} ${ui.range(slot.start, slot.end)}`;
    let place = null;
    const where = h('div', { class: 'cc-muted cc-small' }, 'Checking for a free spot…');
    const move = ui.button('Move meeting', {
      variant: 'primary',
      onClick: async () => {
        if (!place || sending) return;
        // From here the move can't be taken back, so the question stays up until it lands.
        sending = true;
        try {
          await CC.data.rescheduleMeeting({ meetingId: m.id, slotId: slot.id, placeId: place.id, description: m.description || '' });
          ui.toast(`Meeting with ${first} moved to ${when}` + (place.name ? `, at ${place.name}` : ''), 'success', 8000);
        } catch (err) {
          ui.toast('Couldn’t move the meeting: ' + (err.message || err), 'error', 6000);
        }
        sending = false;
        cleanup();
      },
    });
    move.disabled = true;
    const mine = pop = h('div', { class: 'cc-mv-pop', role: 'dialog', 'aria-label': 'Move meeting' },
      h('div', null, `Move your meeting with ${first} to ${when}?`),
      where,
      h('div', { class: 'cc-muted cc-small' }, `${first} will be told about the new time.`),
      h('div', { class: 'cc-row' }, move, ui.button('Cancel', { variant: 'ghost', onClick: async () => { if (!sending) cleanup(); } })));
    document.body.append(pop);
    const w = 300;
    pop.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, e.clientX - w / 2)) + 'px';
    pop.style.top = Math.max(8, Math.min(window.innerHeight - 170, e.clientY + 12)) + 'px';
    // Say where it will be before asking: the same spot if it is free then, otherwise the
    // first free one, named so the move never changes the place unseen.
    CC.data.places(slot.id, [other.id]).catch((err) => { CC.warn('places', err); return []; }).then((places) => {
      if (pop !== mine) return;
      place = places.find((p) => p.name === m.place) || places[0] || null;
      if (!place) { where.textContent = 'No meeting spot is free at that time. Pick another time.'; return; }
      where.textContent = place.name === m.place ? `Same place: ${place.name}.` : `New place: ${place.name || 'unnamed spot'}` + (m.place ? ` (${m.place} isn’t free then).` : '.');
      move.disabled = false;
    });
  };

  document.addEventListener('mousedown', (e) => {
    // A click anywhere else takes the question down without moving anything.
    if (pop && !sending && !e.target.closest('.cc-mv-pop')) cleanup();
    onDown(e);
  }, true);
  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
  document.addEventListener('keydown', (e) => { if (e.key !== 'Escape' || sending || !(drag || pop)) return; if (drag && drag.moved) escaped = true; cancel(); });
  // The browser's own link drag would take over the gesture.
  document.addEventListener('dragstart', (e) => { if (drag) e.preventDefault(); }, true);
  window.addEventListener('click', (e) => {
    if (Date.now() < swallowUntil) { swallowUntil = 0; e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  CC.on('route', () => { if (!sending) cancel(); });

  CC.dragMove = { cancel };
})();
