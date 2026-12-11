// Calmer Card shared UI: formatting, toasts, hover cards, and the day grid used for booking.
(() => {
  const CC = window.CalmerCard;
  if (!CC || CC.ui) return;
  const { h } = CC;

  // Times show in the zone Swapcard's calendar is using: the event's by default (CC._eventTz),
  // or yours if you switched "Time zone and format" (calendar.js detects that into CC._tz).
  const tz = () => CC._tz || CC._eventTz || undefined;

  // Intl formatters are slow to build; cache them by locale, zone and options.
  const fmtCache = new Map();
  const formatter = (locale, opts) => {
    const key = locale + '|' + (opts.timeZone || '') + '|' + JSON.stringify(opts);
    if (!fmtCache.has(key)) fmtCache.set(key, new Intl.DateTimeFormat(locale, opts));
    return fmtCache.get(key);
  };
  const fmt = (d, opts) => formatter(undefined, { timeZone: tz(), ...opts }).format(d);
  const minutesIn = (d, zone) => {
    const p = formatter('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d);
    const g = (t) => +p.find((x) => x.type === t).value;
    return g('hour') * 60 + g('minute');
  };
  const ui = (CC.ui = {
    time: (d) => fmt(d, { hour: 'numeric', minute: '2-digit' }),
    day: (d) => fmt(d, { weekday: 'short', month: 'short', day: 'numeric' }),
    // YYYY-MM-DD in the display zone (en-CA formats dates as ISO).
    dayKey: (d) => formatter('en-CA', { timeZone: tz(), year: 'numeric', month: '2-digit', day: '2-digit' }).format(d),
    range: (a, b) => `${ui.time(a)} to ${ui.time(b)}`,
    // Minutes since midnight in the display zone (or a given zone).
    minutes: (d, zone = tz()) => minutesIn(d, zone),
    relative: (d) => {
      const s = (Date.now() - d.getTime()) / 1000;
      if (s < 60) return 'just now';
      if (s < 3600) return Math.floor(s / 60) + 'm ago';
      if (s < 86400) return Math.floor(s / 3600) + 'h ago';
      return ui.day(d);
    },
  });

  // ---------- toast ----------
  let toastEl;
  // action: optional { label, fn } shown as a button in the toast (e.g. Undo).
  ui.toast = (msg, kind = 'info', ms = 3500, action = null) => {
    toastEl = toastEl || document.body.appendChild(h('div', { class: 'cc-toast-wrap' }));
    const t = h('div', { class: 'cc-toast cc-toast-' + kind, role: 'status' }, msg);
    if (action) {
      const b = h('button', { type: 'button', class: 'cc-toast-action' }, action.label);
      b.addEventListener('click', () => { t.remove(); action.fn(); });
      t.append(b);
    }
    toastEl.append(t);
    setTimeout(() => t.classList.add('cc-toast-out'), ms);
    setTimeout(() => t.remove(), ms + 400);
  };

  // Two buttons that answer the same request (Accept, Decline): once one is sending, the other
  // does nothing, so a quick second click can't send both. A failure lets you try again.
  ui.once = () => {
    let busy = false;
    return (fn) => async () => { if (busy) return; busy = true; try { await fn(); } catch (e) { busy = false; throw e; } };
  };

  // Wrap an async click handler: disable the button, show errors as toasts.
  ui.action = (btn, fn, { busy = 'Working…' } = {}) => async (e) => {
    e && e.preventDefault();
    e && e.stopPropagation();
    if (btn.disabled) return;
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = busy;
    try {
      await fn();
    } catch (err) {
      CC.warn(err);
      ui.toast('Something went wrong: ' + (err.message || err), 'error', 6000);
    } finally {
      btn.disabled = false;
      if (btn.textContent === busy) btn.textContent = label;
    }
  };

  ui.button = (label, { variant = 'secondary', onClick, title } = {}) => {
    const b = h('button', { class: 'cc-btn cc-btn-' + variant, type: 'button', title });
    b.textContent = label;
    if (onClick) b.addEventListener('click', ui.action(b, onClick));
    return b;
  };

  ui.avatar = (url, name, size = 40) => {
    const initials = (name || '?').split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
    return url
      ? h('img', { class: 'cc-avatar', src: url, alt: '', width: size, height: size, style: { width: size + 'px', height: size + 'px' } })
      : h('span', { class: 'cc-avatar cc-avatar-initials', style: { width: size + 'px', height: size + 'px' } }, initials);
  };

  // ---------- hover card ----------
  let card, hideTimer;
  ui.hoverCard = (anchor, build) => {
    const show = () => {
      clearTimeout(hideTimer);
      card = card || document.body.appendChild(h('div', { class: 'cc-hovercard', role: 'tooltip' }));
      card.replaceChildren(build());
      card.style.display = 'block';
      const r = anchor.getBoundingClientRect();
      const cw = card.offsetWidth, ch = card.offsetHeight;
      let left = r.right + 8;
      if (left + cw > innerWidth - 8) left = r.left - cw - 8;
      if (left < 8) left = Math.max(8, Math.min(innerWidth - cw - 8, r.left));
      let top = Math.min(Math.max(8, r.top), innerHeight - ch - 8);
      card.style.left = left + 'px';
      card.style.top = top + 'px';
    };
    const hide = () => { hideTimer = setTimeout(() => { if (card) card.style.display = 'none'; }, 150); };
    anchor.addEventListener('mouseenter', show);
    anchor.addEventListener('mouseleave', hide);
    anchor.addEventListener('focus', show);
    anchor.addEventListener('blur', hide);
    if (!ui._cardBound) {
      ui._cardBound = true;
      document.addEventListener('mouseover', (e) => {
        if (card && card.contains(e.target)) clearTimeout(hideTimer);
      });
      document.addEventListener('mouseout', (e) => {
        if (card && card.contains(e.target) && !card.contains(e.relatedTarget)) hide();
      });
    }
  };
  ui.hideHoverCard = () => { if (card) card.style.display = 'none'; };

  // ---------- your day around one item (a proposed or booked meeting) ----------
  // focus: { start, end, title, place, id? }, kind: 'request' (dashed, proposed) or 'focus' (booked).
  // Shows ±90 minutes with a "Whole day" toggle. Returns the element.
  ui.dayAround = (focus, agenda, { kind = 'request', label = null } = {}) => {
    const wrap = h('div', { class: 'cc-daywin' });
    const key = ui.dayKey(focus.start);
    const items = agenda
      .filter((a) => a.id !== focus.id && ui.dayKey(a.start) === key)
      .concat([{ kind, start: focus.start, end: focus.end, title: focus.title, place: focus.place }]);
    const startMin = ui.minutes(focus.start);
    const endMin = startMin + (focus.end - focus.start) / 60000;
    const near = { from: Math.max(0, Math.floor((startMin - 90) / 30) * 30), to: Math.min(1440, Math.ceil((endMin + 90) / 30) * 30) };
    let whole = false;
    const draw = () => {
      const grid = ui.dayGrid({ days: [{ key, label: '' }], items, slots: [], onPick: () => {}, pxPerMin: 1.3, range: whole ? null : near });
      const toggle = h('button', { type: 'button', class: 'cc-ib-daylink' }, whole ? 'Just around this time ▴' : 'Whole day ▾');
      toggle.addEventListener('click', (e) => { e.stopPropagation(); whole = !whole; draw(); });
      CC.fill(wrap,
        h('div', { class: 'cc-ib-dayhead' }, h('span', null, label || `Your ${ui.day(focus.start)}`), toggle),
        h('div', { class: 'cc-ib-day' + (whole ? ' cc-ib-day-whole' : '') }, grid));
      if (whole) {
        const sc = wrap.querySelector('.cc-ib-day');
        const it = wrap.querySelector('.cc-grid-' + kind);
        if (sc && it) sc.scrollTop = Math.max(0, it.offsetTop - 80);
      }
    };
    draw();
    wrap.redraw = draw;
    return wrap;
  };

  // ---------- ✕ on something on your schedule ----------
  // item: { kind: 'session' | 'meeting', id, title }. opts.onDone runs after it worked.
  //  - A session is left at once, with Undo. Unless it is full: your seat would go to someone
  //    else and Undo couldn't get it back, so that asks first.
  //  - A meeting reaches another person, so the first click only says what will happen
  //    ("Cancel meeting?") and a second click does it.
  // The question goes away after 4 seconds, or when the pointer leaves the block.
  ui.dropButton = (item, opts = {}) => {
    const isSession = item.kind === 'session';
    const x = h('button', { type: 'button', class: 'cc-own-x', title: isSession ? 'Leave this session' : 'Cancel or decline this meeting', 'aria-label': (isSession ? 'Leave ' : 'Cancel or decline ') + item.title }, '✕');
    const restLabel = x.getAttribute('aria-label'), restTitle = x.title;
    // calendar.js compares this with the block's current link, since React reuses blocks.
    x.dataset.ccDropId = item.id;
    // Holding Enter or Space must not count as the second, confirming click.
    x.addEventListener('keydown', (e) => { if (e.repeat) e.preventDefault(); });
    let plan = null, armedAt = 0, busy = false, timer = null;
    const disarm = () => { plan = null; clearTimeout(timer); x.classList.remove('cc-own-x-armed'); x.textContent = '✕'; x.setAttribute('aria-label', restLabel); x.title = restTitle; };
    const arm = (p) => {
      plan = p; armedAt = Date.now();
      x.classList.add('cc-own-x-armed'); x.textContent = p.ask;
      // Say the whole question to hover and to screen readers.
      x.setAttribute('aria-label', p.full); x.title = p.full;
      clearTimeout(timer);
      timer = setTimeout(disarm, 4000);
      // Moving away is changing your mind: coming back to click the title must not confirm.
      const host = x.parentElement;
      if (host) host.addEventListener('mouseleave', () => { if (plan === p && !busy) disarm(); }, { once: true });
    };
    const leave = async () => {
      const nowAttending = await CC.data.toggleSession(item.id);
      if (nowAttending) return false; // it was a toggle and you weren't in it: nothing was left
      ui.toast(`Left “${item.title}”`, 'info', 6000, { label: 'Undo', fn: () => CC.data.toggleSession(item.id).catch((err) => ui.toast('Couldn’t undo: ' + err.message, 'error')) });
      return true;
    };
    // What ✕ means right now, or a message saying why it means nothing.
    const planFor = async () => {
      if (isSession) {
        // Asked fresh each time: the calendar's list is kept for a minute and may be behind.
        const s = await CC.data.session(item.id).catch(() => null);
        // Couldn't check whether it's full, so ask rather than risk giving a seat away.
        if (!s) return { ask: 'Leave?', full: `Leave ${item.title}? Click again to confirm.`, run: leave };
        // Leaving is a toggle underneath, so never "leave" something you're no longer in.
        if (!s.attending) return { say: 'You already left that session.' };
        const full = s.maxSeats && s.remainingSeats != null && s.remainingSeats <= 0;
        if (!full) return { now: true, run: leave };
        return { ask: 'Full. Leave?', full: `${item.title} is full, so you may not get your place back. Click again to leave.`, run: leave };
      }
      const [m, reqs] = await Promise.all([CC.data.meeting(item.id), CC.data.requests().catch(() => [])]);
      const req = (reqs || []).find((r) => r.meeting && r.meeting.id === m.id);
      const p = CC.dropPlan(m, !!req, CC.now());
      if (!p) return { say: 'That meeting is already cancelled or declined.' };
      if (CC.meetingState(m, CC.now()).over) return { say: 'That meeting is already over.' };
      return { ...p, full: `${p.ask.replace('?', '')} your ${item.title}? Click again to confirm.`, run: async () => { await CC.data.dropMeeting(p, m, req); ui.toast(p.done); return true; } };
    };
    x.addEventListener('click', async (e) => {
      e.preventDefault(); e.stopPropagation();
      ui.hideHoverCard();
      if (busy) return;
      try {
        let p = plan;
        if (!p) {
          busy = true;
          p = await planFor();
          busy = false;
          if (p.say) { ui.toast(p.say); return; }
          if (!p.now) { arm(p); return; }
        } else if (Date.now() - armedAt < 600) {
          return; // the second half of a double-click is not a confirmation
        }
        busy = true; x.disabled = true; clearTimeout(timer);
        const did = await p.run();
        if (!did) { busy = false; x.disabled = false; disarm(); return; }
        if (!isSession) CC.emit('schedule-changed'); // (leaving a session announces itself in data.js)
        if (opts.onDone) opts.onDone();
      } catch (err) {
        busy = false; x.disabled = false; disarm();
        ui.toast('Couldn’t do that: ' + (err.message || err), 'error', 6000);
      }
    });
    return x;
  };

  // ---------- day grid (booking calendar) ----------
  // items: [{start, end, title, kind: 'meeting'|'session'}], slots: [{id, start, end}]
  // range: optional { from, to } in minutes since midnight (otherwise fitted to the content).
  // selectedIds: a Set, for grids where several slots can be picked. slotVerb: the tooltip verb.
  // drop: true puts a hover ✕ on your own upcoming meetings and sessions (ui.dropButton).
  ui.dayGrid = ({ days, items, slots, selectedSlotId, onPick, pxPerMin = 1.4, range = null, drop = false, selectedIds = null, slotVerb = 'Book', busy = null }) => {
    const byDay = (arr, key) => arr.filter((x) => ui.dayKey(x.start) === key);
    const all = items.concat(slots);
    const mins = all.map((x) => ui.minutes(x.start));
    const maxs = all.map((x) => ui.minutes(x.end) || 1440);
    let from = range ? range.from : Math.max(0, Math.floor((Math.min(...mins, 9 * 60) - 30) / 60) * 60);
    let to = range ? range.to : Math.min(1440, Math.ceil((Math.max(...maxs, 18 * 60) + 30) / 60) * 60);
    const height = (to - from) * pxPerMin;

    const axis = h('div', { class: 'cc-grid-axis', style: { height: height + 'px' } });
    const firstHour = Math.ceil(from / 60) * 60;
    for (let m = firstHour; m < to; m += 60) {
      const d = new Date(2000, 0, 1, m / 60);
      axis.append(h('div', { class: 'cc-grid-hour', style: { top: (m - from) * pxPerMin + 'px' } },
        new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).format(d)));
    }

    const cols = days.map((day) => {
      const col = h('div', { class: 'cc-grid-col', style: { height: height + 'px' } });
      for (let m = firstHour; m < to; m += 60) col.append(h('div', { class: 'cc-grid-line', style: { top: (m - from) * pxPerMin + 'px' } }));
      const place = (el, x) => {
        // Clip to the visible range.
        const a = Math.max(from, ui.minutes(x.start));
        const b = Math.min(to, ui.minutes(x.start) + (x.end - x.start) / 60000);
        const top = (a - from) * pxPerMin;
        const hgt = Math.max(14, (b - a) * pxPerMin - 2);
        el.style.top = top + 'px';
        el.style.height = hgt + 'px';
        return el;
      };
      const inRange = (x) => ui.minutes(x.start) < to && ui.minutes(x.start) + (x.end - x.start) / 60000 > from;
      // Overlapping items sit side by side (lanes), within the items' share of the column.
      const dayList = byDay(items, day.key).filter(inRange).sort((a, b) => a.start - b.start || b.end - a.end);
      const regionPct = slots.length ? 60 : 100;
      const laneOf = new Map(), lanesOf = new Map();
      for (let i = 0; i < dayList.length;) {
        let end = dayList[i].end, j = i;
        while (j + 1 < dayList.length && dayList[j + 1].start < end) { j++; if (dayList[j].end > end) end = dayList[j].end; }
        const group = dayList.slice(i, j + 1), ends = [];
        for (const it of group) {
          let l = ends.findIndex((e) => e <= it.start);
          if (l === -1) { l = ends.length; ends.push(0); }
          ends[l] = it.end; laneOf.set(it, l);
        }
        for (const it of group) lanesOf.set(it, ends.length);
        i = j + 1;
      }
      for (const it of dayList) {
        const pending = it.kind === 'meeting' && CC.meetingState(it).pending;
        const hgt = ((x) => (Math.min(to, ui.minutes(x.start) + (x.end - x.start) / 60000) - Math.max(from, ui.minutes(x.start))) * pxPerMin)(it);
        col.append(place(h('div', { class: 'cc-grid-item cc-grid-' + it.kind + (pending ? ' cc-grid-pending' : ''), title: `${it.title}${pending ? ' (pending)' : ''}\n${ui.range(it.start, it.end)}${it.place ? '\n' + it.place : ''}` },
          h('span', { class: 'cc-grid-item-title' }, it.title),
          it.place && hgt >= 30 ? h('span', { class: 'cc-grid-item-place' }, it.place) : null), it));
        const el = col.lastElementChild, n = lanesOf.get(it) || 1, l = laneOf.get(it) || 0;
        el.style.left = `calc(${(l * regionPct) / n}% + 4px)`;
        el.style.width = `calc(${regionPct / n}% - 6px)`;
        el.style.right = 'auto';
        if (drop && it.id && (it.kind === 'meeting' || it.kind === 'session') && it.end > CC.now()) {
          el.classList.add('cc-own-session');
          // Take it out of the caller's list too, or the next redraw brings it back with a live ✕.
          el.append(ui.dropButton(it, { onDone: () => { el.remove(); const i = items.indexOf(it); if (i >= 0) items.splice(i, 1); } }));
        }
      }
      const dayItems = byDay(items, day.key);
      for (const s of byDay(slots, day.key)) {
        // Swapcard counts a slot as free even if you're in a session then; flag those.
        const clash = dayItems.find((it) => it.start < s.end && it.end > s.start && CC.takesTime(it));
        // busy: what the other person has on then (CC.data.slotConflicts). Still bookable.
        const theirs = (busy && busy.get(s.id)) || null;
        const note = clash && theirs ? ' · you’re both busy' : clash ? ' · overlaps' : theirs ? ' · they’re busy' : '';
        const b = place(h('button', {
          type: 'button',
          class: 'cc-grid-slot' + (s.id === selectedSlotId || (selectedIds && selectedIds.has(s.id)) ? ' cc-selected' : '') + (clash ? ' cc-grid-clash' : '') + (theirs ? ' cc-grid-theirs' : ''),
          title: slotVerb + ' ' + ui.range(s.start, s.end) + (clash ? `\nOverlaps: ${clash.title}` : '')
            + (theirs ? `\nThey’re in: ${[...new Set(theirs.map((t) => t.title))].join(', ')}` : ''),
        }, ui.time(s.start), note ? h('span', { class: 'cc-clash-note' }, note) : null), s);
        b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); onPick(s); });
        col.append(b);
      }
      return h('div', { class: 'cc-grid-daywrap' }, h('div', { class: 'cc-grid-dayhead' }, day.label), col);
    });

    return h('div', { class: 'cc-grid' },
      // The axis gets a blank header of the same height so hour labels line up with the gridlines.
      h('div', { class: 'cc-grid-axiswrap' }, h('div', { class: 'cc-grid-dayhead' }, days.some((d) => d.label) ? '\u00a0' : ''), axis),
      ...cols);
  };
})();
