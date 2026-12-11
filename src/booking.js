// Booking mod: in Swapcard's own Meet modal, the "Date & time" step gets a calendar of
// your days (meetings + sessions) with the slots you're BOTH free highlighted. Picking
// one clicks Swapcard's matching slot chip, so the rest of their flow is unchanged.
(() => {
  const CC = window.CalmerCard;
  if (!CC || CC.booking) return;
  const { h, ui } = CC;

  const TIME_RE = /^(\d{1,2}):(\d{2})\s*(AM|PM)?/i;

  const dialogs = () => CC.$$('[role="dialog"], [aria-modal="true"]').filter((d) => d.offsetParent !== null || d.getClientRects().length);
  const meetDialog = () => dialogs().find((d) => /Date & time/.test(d.textContent) && /(Send meeting request|See more slots|Select one of)/.test(d.textContent));
  // Swapcard's slot chips are div.time-slot__Wrapper (buttons as a fallback).
  const chipButtons = (root) => CC.$$(`${CC.sc('time-slot__Wrapper')}, button`, root)
    .filter((b) => TIME_RE.test(b.textContent.trim()) && !b.closest('.cc-book'));

  // Read the slots Swapcard itself loaded for this modal (exact same participants).
  const theirSlots = () => {
    const c = CC.clients().main;
    if (!c || !c.getObservableQueries) return null;
    let best = null;
    for (const oq of c.getObservableQueries('active').values()) {
      const name = oq.queryName || (oq.options && oq.options.query && oq.options.query.definitions[0].name && oq.options.query.definitions[0].name.value);
      if (name !== 'MeetSlotsQuery' && name !== 'MeetSlotsAvailableQuery') continue;
      const res = oq.getCurrentResult();
      const nodes = res && res.data && res.data.event && res.data.event.availableMeetingSlots && res.data.event.availableMeetingSlots.nodes;
      if (nodes && nodes.length && nodes[0].starts) {
        const cand = { peopleIds: (oq.variables && oq.variables.peopleIds) || [], nodes };
        if (!best || nodes.length > best.nodes.length) best = cand;
      }
    }
    return best;
  };

  const loadSlots = async () => {
    const theirs = theirSlots();
    if (theirs && theirs.nodes.length > 8) {
      return { peopleIds: theirs.peopleIds, slots: theirs.nodes.map((s) => ({ id: s.id, start: new Date(s.starts), end: new Date(s.ends) })) };
    }
    // Their overview only fetches a few; fetch the full range for the same people.
    const peopleIds = (theirs && theirs.peopleIds) || (CC.route().page === 'person' ? [CC.route().id] : []);
    if (!peopleIds.length) return { peopleIds, slots: theirs ? theirs.nodes.map((s) => ({ id: s.id, start: new Date(s.starts), end: new Date(s.ends) })) : [] };
    return { peopleIds, slots: await CC.data.mutualSlots(peopleIds) };
  };

  // What the other people have on at each slot (their sessions), or null if we couldn't find out.
  // It never holds the picker up: on an error, or after 2.5 seconds, the slots show as Swapcard
  // reports them.
  const loadBusy = (slots, peopleIds) => Promise.race([
    CC.data.slotConflicts(slots.map((s) => s.id), peopleIds).catch((e) => { CC.warn('slot conflicts', e); return null; }),
    CC.sleep(2500).then(() => null),
  ]);

  // ---- clicking Swapcard's matching chip ----
  const sameTime = (btn, date, zone) => {
    const m = btn.textContent.trim().match(TIME_RE);
    if (!m) return false;
    let hh = +m[1] % 12;
    if (m[3] && m[3].toUpperCase() === 'PM') hh += 12;
    if (!m[3]) hh = +m[1];
    const mins = hh * 60 + +m[2];
    return mins === ui.minutes(date, zone);
  };
  const zones = () => [...new Set([CC._tz || CC._eventTz, Intl.DateTimeFormat().resolvedOptions().timeZone].filter(Boolean))];
  const dayNumberOf = (el) => {
    // Find the nearest preceding date label (e.g. "Fri, Oct 16, 2026" or a "Friday / Oct 16" column header).
    const txt = el.textContent || '';
    const m = txt.match(/(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(\d{1,2})/);
    return m ? +m[1] : null;
  };
  const MONTH_DAY = /(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(\d{1,2})/g;
  const chipDay = (btn, dlg) => {
    // Nearest ancestor that mentions exactly one date (e.g. the "Fri, Oct 16, 2026" day group).
    for (let n = btn.parentElement, i = 0; n && n !== dlg && i < 6; n = n.parentElement, i++) {
      const days = [...new Set([...(n.textContent || '').matchAll(MONTH_DAY)].map((m) => +m[1]))];
      if (days.length === 1) return days[0];
      if (days.length > 1) break;
    }
    // Column layout: header cells share the chip's x range.
    const r = btn.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const headers = CC.$$('*', dlg).filter((e) => e.children.length <= 2 && e.textContent.length < 30
      && /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*/.test(e.textContent.trim()) && dayNumberOf(e) != null);
    let best = null, bestD = Infinity;
    for (const hd of headers) {
      const hr = hd.getBoundingClientRect();
      if (hr.top > r.top) continue;
      const d = Math.abs(hr.left + hr.width / 2 - cx) + (r.top - hr.top) / 50;
      if (d < bestD) { bestD = d; best = hd; }
    }
    return best ? dayNumberOf(best) : null;
  };
  const dayOfMonth = (d, zone = CC._tz || CC._eventTz) => +new Intl.DateTimeFormat('en-US', { timeZone: zone, day: 'numeric' }).format(d);

  // Click Swapcard's chip for the slot picked in our grid. Swapcard may show the event's zone or
  // yours, and a chip read in the wrong zone is a different time that would reach a real person.
  // So the dialog's zone has to be proven first: it is the one zone in which every chip on a
  // dialog is a slot we know (Swapcard's own short list first, since a short list can't fit two
  // zones by accident, then the full list). With two candidate zones and no proof, nothing is
  // clicked. known: the free slots our own picker is showing.
  const clickTheirSlot = async (slot, known = []) => {
    const zs = zones();
    let proven = zs.length === 1 ? zs[0] : null;
    const fits = (dlg, z, starts) => {
      const chips = chipButtons(dlg);
      return chips.length > 0 && chips.every((c) => starts.some((t) => sameTime(c, t, z) && chipDay(c, dlg) === dayOfMonth(t, z)));
    };
    for (let attempt = 0; attempt < 8; attempt++) {
      // Topmost dialog first: "See more slots" opens a second dialog on top of the form.
      const dlgs = dialogs().filter((d) => /Date & time/.test(d.textContent)).reverse();
      if (!dlgs.length) return false;
      if (!proven) {
        const theirs = theirSlots();
        const short = theirs ? theirs.nodes.map((s) => new Date(s.starts)) : [];
        const sets = [short, short.concat(known.map((s) => s.start))].filter((s) => s.length);
        search: for (const starts of sets) {
          for (const dlg of dlgs) {
            const ok = zs.filter((z) => fits(dlg, z, starts));
            if (ok.length === 1) { proven = ok[0]; break search; }
          }
        }
      }
      if (!proven) return false;
      for (const dlg of dlgs) {
        const c = chipButtons(dlg).find((x) => sameTime(x, slot.start, proven) && chipDay(x, dlg) === dayOfMonth(slot.start, proven));
        if (c) { c.click(); return true; }
      }
      // Not visible yet: open (or page through) Swapcard's full slot list.
      const top = dlgs[0];
      const more = CC.$$('button, a', top).find((x) => /^See more slots$/.test(x.textContent.trim()) && !x.closest('.cc-book'));
      if (!more) return false;
      more.click();
      await CC.sleep(700);
    }
    return false;
  };

  // ---- shared calendar picker: day tabs + a day grid of your agenda and mutual free slots ----
  // busy: Map(slotId -> what the other person has on then), from loadBusy. Those slots stay
  // pickable but are drawn as taken, and the day tabs count only the clear ones.
  const picker = ({ slots, agenda, onPick, selectedId, busy = null }) => {
    const clear = (s) => !(busy && busy.has(s.id));
    const wrap = h('div', { class: 'cc-book' });
    const keys = [...new Set(slots.map((s) => ui.dayKey(s.start)))].sort();
    const days = keys.map((k) => ({ key: k, label: ui.day(slots.find((s) => ui.dayKey(s.start) === k).start) }));
    let dayIdx = Math.max(0, days.findIndex((d) => selectedId && slots.some((s) => s.id === selectedId && ui.dayKey(s.start) === d.key)));
    const draw = () => {
      if (!days.length) {
        wrap.replaceChildren(h('div', { class: 'cc-empty' }, 'No times when you’re both free. They may have turned off meeting availability, or every shared slot is booked. Try messaging them instead.'));
        return;
      }
      const day = days[dayIdx];
      const tabs = h('div', { class: 'cc-book-tabs', role: 'tablist' }, days.map((d, i) => {
        const n = slots.filter((s) => ui.dayKey(s.start) === d.key && clear(s)).length;
        const b = h('button', { type: 'button', role: 'tab', class: 'cc-book-tab' + (i === dayIdx ? ' cc-selected' : ''), 'aria-selected': String(i === dayIdx) }, `${d.label} · ${n}`);
        b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); dayIdx = i; draw(); });
        return b;
      }));
      const grid = ui.dayGrid({ days: [day], items: agenda, slots, busy, drop: true, selectedSlotId: selectedId, onPick: (s) => { selectedId = s.id; draw(); onPick(s); } });
      wrap.replaceChildren(
        h('div', { class: 'cc-book-head' },
          h('span', null, 'Pick a time you’re both free'),
          h('span', { class: 'cc-legend' },
            h('span', { class: 'cc-legend-swatch cc-grid-slot' }), 'free for both ',
            ...(busy && busy.size ? [h('span', { class: 'cc-legend-swatch cc-grid-slot cc-grid-theirs' }), 'they’re in a session '] : []),
            h('span', { class: 'cc-legend-swatch cc-grid-meeting' }), 'your meetings ',
            h('span', { class: 'cc-legend-swatch cc-grid-session' }), 'your sessions')),
        tabs,
        h('div', { class: 'cc-book-scroll' }, grid));
      requestAnimationFrame(() => {
        const sc = wrap.querySelector('.cc-book-scroll');
        const target = wrap.querySelector('.cc-grid-slot.cc-selected:not(.cc-legend-swatch)')
          || wrap.querySelector('.cc-grid-col .cc-grid-slot:not(.cc-grid-theirs)') || wrap.querySelector('.cc-grid-col .cc-grid-slot');
        if (sc && target) sc.scrollTop = Math.max(0, target.offsetTop - 80);
      });
    };
    draw();
    return wrap;
  };

  // ---- booking panel used in the profile drawer (no Swapcard modal there) ----
  // opts.onSend(slot, placeId, message) replaces the default "send a meeting request" (used for
  // rescheduling); opts.sendLabel names the button. opts.note is a line shown above the buttons
  // and opts.afterSend(slot) runs once a new request went out (used for a counter-proposal).
  // opts.guard: a ui.once() shared with other buttons that answer the same request.
  const panel = (person, onClose, opts = {}) => {
    const box = h('div', { class: 'cc-p-book' }, h('div', { class: 'cc-muted cc-small' }, 'Finding times you’re both free…'));
    const name = person.firstName || 'them';
    const radioName = 'cc-place-' + Math.random().toString(36).slice(2);
    (async () => {
      try {
        const [{ slots, busy }, agenda] = await Promise.all([
          CC.data.mutualSlots([person.id]).then(async (slots) => ({ slots, busy: await loadBusy(slots, [person.id]) })),
          CC.data.agenda(),
        ]);
        let chosen = null;
        const details = h('div', { class: 'cc-p-bookdetails' });
        const showDetails = async (slot) => {
          chosen = { slot, placeId: null };
          details.replaceChildren(h('div', { class: 'cc-muted cc-small' }, 'Loading meeting spots…'));
          let places = [];
          try { places = await CC.data.places(slot.id, [person.id]); } catch (e) { CC.warn('places', e); }
          if (!chosen || chosen.slot !== slot) return;
          const msg = h('textarea', { class: 'cc-fb-text cc-small-text', rows: '3', maxlength: '500', placeholder: `Optional message to ${name}` });
          // What the meeting is about: shown on the meeting itself, to both of you. A reschedule
          // has no separate field (its one box is the meeting's description).
          const desc = opts.onSend ? null : h('input', { type: 'text', class: 'cc-fb-text cc-small-text cc-p-desc', maxlength: '200', placeholder: 'What’s it about? (optional, shown on the meeting)', 'aria-label': 'Meeting description' });
          const placeList = h('div', { class: 'cc-p-places', role: 'radiogroup', 'aria-label': 'Where' }, places.map((pl, i) => {
            const input = h('input', { type: 'radio', name: radioName, value: pl.id });
            if (i === 0) { input.checked = true; chosen.placeId = pl.id; }
            input.addEventListener('change', () => { chosen.placeId = pl.id; });
            return h('label', { class: 'cc-p-place' }, input, ' ', [pl.group, pl.name].filter(Boolean).join(' · '));
          }));
          const send = ui.button(opts.sendLabel || 'Send meeting request', {
            variant: 'primary',
            onClick: async () => {
              if (!chosen.placeId) { ui.toast('Pick a place first', 'error'); return; }
              if (opts.onSend) {
                await opts.onSend(slot, chosen.placeId, msg.value.trim());
                box.replaceChildren(h('div', { class: 'cc-request-done' }, `Moved to ${ui.day(slot.start)} ${ui.range(slot.start, slot.end)} ✓`));
                return;
              }
              await (opts.guard || ((fn) => fn))(async () => {
                await CC.data.createMeeting({ personIds: [person.id], slotId: slot.id, placeId: chosen.placeId, message: msg.value.trim(), description: desc.value.trim() });
                box.replaceChildren(h('div', { class: 'cc-request-done' }, `Meeting request sent to ${name} for ${ui.day(slot.start)} ${ui.range(slot.start, slot.end)} ✓`));
                ui.toast('Meeting request sent', 'success');
                if (opts.afterSend) await opts.afterSend(slot);
              })();
            },
          });
          if (!places.length) send.disabled = true;
          details.replaceChildren(
            h('div', { class: 'cc-p-label' }, `${ui.day(slot.start)} · ${ui.range(slot.start, slot.end)}`),
            // Swapcard's own modal says this after you pick; the side panel has to say it itself.
            ...(busy && busy.get(slot.id) ? [h('div', { class: 'cc-muted cc-small' },
              `${person.firstName ? person.firstName + ' is' : 'They’re'} registered for ${[...new Set(busy.get(slot.id).map((t) => `“${t.title}”`))].join(' and ')} at this time. You can still send the request.`)] : []),
            places.length ? placeList : h('div', { class: 'cc-empty' }, 'No meeting spot is free at that time. Pick another time.'),
            ...(desc ? [desc] : []),
            msg,
            ...(opts.note ? [h('div', { class: 'cc-muted cc-small' }, opts.note)] : []),
            h('div', { class: 'cc-row' }, send, ui.button('Cancel', { variant: 'ghost', onClick: async () => onClose && onClose() })));
        };
        box.replaceChildren(picker({ slots, agenda, busy, onPick: showDetails }), details);
      } catch (e) {
        CC.warn('booking panel', e);
        box.replaceChildren(h('div', { class: 'cc-empty' }, 'Couldn’t load free times: ' + (e.message || e)));
      }
    })();
    return box;
  };

  // ---- our panel inside Swapcard's Meet modal ----
  let busy = false;
  const tried = new WeakSet(); // dialogs we've given up on (no retry loop on failure)
  const inject = async () => {
    const dlg = meetDialog();
    if (!dlg || busy || dlg.querySelector('.cc-book') || tried.has(dlg)) return;
    const chips = chipButtons(dlg);
    if (!chips.length) return;
    busy = true;
    try {
      // Insert above Swapcard's chips: before their day group if there is one.
      const group = chips[0].closest(CC.sc('quick-slot-selection__DayWrapper')) || chips[0].parentElement;
      if (!group || !group.parentElement || dlg.querySelector('.cc-book')) return;
      const holder = h('div', { class: 'cc-book' }, h('div', { class: 'cc-muted cc-small' }, 'Loading your calendar…'));
      group.parentElement.insertBefore(holder, group);
      const [{ slots, busy }, agenda] = await Promise.all([
        loadSlots().then(async (r) => ({ slots: r.slots, busy: await loadBusy(r.slots, r.peopleIds) })),
        CC.data.agenda(),
      ]);
      const view = picker({
        slots,
        agenda,
        busy,
        onPick: async (s) => {
          view.classList.add('cc-picking');
          const ok = await clickTheirSlot(s, slots);
          view.classList.remove('cc-picking');
          if (!ok) ui.toast('Couldn’t select that time in Swapcard’s list. Try picking it below.', 'error', 6000);
        },
      });
      holder.replaceWith(view);
      dlg.classList.add('cc-book-active');
    } catch (e) {
      CC.warn('booking', e);
      tried.add(dlg);
      dlg.querySelector('.cc-book')?.remove();
    } finally {
      busy = false;
    }
  };

  // Health check: the date step is open (it has "See more slots") but we found no chips.
  const watched = new WeakSet();
  const checkChips = () => {
    const dlg = meetDialog();
    if (!dlg || watched.has(dlg) || !/See more slots/.test(dlg.textContent)) return;
    watched.add(dlg);
    setTimeout(() => {
      if (dlg.isConnected && !dlg.querySelector('.cc-book') && !chipButtons(dlg).length) CC.health.report(['Meet modal chips']);
    }, 5000);
  };

  CC.booking = { inject, panel, picker, theirSlots, clickTheirSlot };
  CC.on('dom', () => { inject(); checkChips(); });
})();
