// Find people by when you're free. Swapcard's attendee list can be narrowed to people who are
// free in given 1:1 slots (its "Available to meet" filter, a checkbox list of times that some
// events don't even show). The list reads those slots from the page address (?slotIds=…), so:
//  - the Schedule calendar can send you there for one free slot (CC.findFree.open), and
//  - on an Attendees page a small bar lets you pick the times on a calendar of your own day,
//    next to your meetings and sessions, instead of cross-checking a list of checkboxes.
(() => {
  const CC = window.CalmerCard;
  if (!CC || CC.findFree) return;
  const { h, ui } = CC;

  const onPeoplePage = () => { const r = CC.route(); return r.page === 'people' && !!r.id; };
  let want = null;      // the slots just asked for, until the address catches up
  let lastView = null;  // the attendee list last looked at
  const selectedIds = () => new URLSearchParams(location.search).getAll('slotIds').flatMap((v) => v.split(',')).filter(Boolean);

  // Go to an attendee list showing only people free in these slots (none: everyone again).
  // Staying on the same list keeps its search, filters and sort.
  const go = (viewId, ids) => {
    const r = CC.route();
    const q = new URLSearchParams(r.page === 'people' && r.id === viewId ? location.search : '');
    q.delete('slotIds');
    ids.forEach((id) => q.append('slotIds', id));
    want = ids; setTimeout(() => { if (want === ids) want = null; }, 1500);
    const url = `/event/${r.slug}/people/${viewId}` + (q.toString() ? '?' + q : '');
    const router = window.next && window.next.router;
    router ? router.push(url) : location.assign(url);
    setTimeout(update, 600);
  };
  const open = async (ids) => {
    const ev = await CC.data.event();
    const views = (ev && ev.peopleViewIds) || [];
    const viewId = views.includes(lastView) ? lastView : views[0];
    if (!viewId) { ui.toast('This event has no attendee list to search.', 'error'); return; }
    go(viewId, ids);
  };

  // Your own free 1:1 slots that haven't passed.
  const mySlots = async () => (await CC.data.availability()).filter((s) => s.state === 'AVAILABLE' && s.end > CC.now());

  // ---------- the bar and its calendar ----------
  let bar = null, panel = null, panelOpen = false, freshOpen = false, dayIdx = 0, sig = '';
  const close = () => { panelOpen = false; if (panel) panel.hidden = true; if (bar) CC.$$('[aria-expanded]', bar).forEach((b) => b.setAttribute('aria-expanded', 'false')); };

  const drawPanel = async () => {
    const [slots, agenda] = await Promise.all([mySlots(), CC.data.agenda().catch(() => [])]);
    if (!panelOpen) return;
    const chosen = new Set(want || selectedIds());
    const keys = [...new Set(slots.map((s) => ui.dayKey(s.start)))].sort();
    if (!keys.length) {
      CC.fill(panel, h('div', { class: 'cc-empty' }, 'You have no free 1:1 slots left at this event.'));
      return;
    }
    // Open on the day of the chosen time.
    if (freshOpen) { freshOpen = false; const at = slots.find((x) => chosen.has(x.id)); if (at) dayIdx = keys.indexOf(ui.dayKey(at.start)); }
    dayIdx = Math.max(0, Math.min(dayIdx, keys.length - 1));
    const days = keys.map((k) => ({ key: k, label: ui.day(slots.find((s) => ui.dayKey(s.start) === k).start) }));
    const tabs = h('div', { class: 'cc-book-tabs', role: 'tablist' }, days.map((d, i) => {
      const n = slots.filter((s) => ui.dayKey(s.start) === d.key && chosen.has(s.id)).length;
      const b = h('button', { type: 'button', role: 'tab', class: 'cc-book-tab' + (i === dayIdx ? ' cc-selected' : ''), 'aria-selected': String(i === dayIdx) }, d.label + (n ? ` · ${n}` : ''));
      b.addEventListener('click', () => { dayIdx = i; drawPanel(); });
      return b;
    }));
    const grid = ui.dayGrid({
      days: [{ key: days[dayIdx].key, label: '' }], items: agenda, slots, selectedIds: chosen, slotVerb: 'People free',
      // One time at a time: Swapcard's list takes a single slot from the address (several are
      // sent on as one unknown id). Clicking the chosen time again shows everyone.
      onPick: (s) => { go(CC.route().id, chosen.has(s.id) ? [] : [s.id]); drawPanelSoon(); },
    });
    const scrollTop = (panel.querySelector('.cc-book-scroll') || {}).scrollTop;
    CC.fill(panel,
      h('div', { class: 'cc-book-head' },
        h('span', null, 'Show people free at…'),
        h('span', { class: 'cc-legend' },
          h('span', { class: 'cc-legend-swatch cc-grid-slot' }), 'your free slots ',
          h('span', { class: 'cc-legend-swatch cc-grid-meeting' }), 'your meetings ',
          h('span', { class: 'cc-legend-swatch cc-grid-session' }), 'your sessions')),
      tabs,
      h('div', { class: 'cc-book-scroll' }, grid),
      h('div', { class: 'cc-muted cc-small' }, 'Click a time you could meet. The list shows people who are free then.'));
    const sc = panel.querySelector('.cc-book-scroll');
    if (sc) {
      const first = panel.querySelector('.cc-grid-slot.cc-selected:not(.cc-legend-swatch)') || panel.querySelector('.cc-grid-col .cc-grid-slot');
      sc.scrollTop = scrollTop != null ? scrollTop : Math.max(0, ((first && first.offsetTop) || 0) - 80);
    }
  };
  let soon = null;
  const drawPanelSoon = () => { clearTimeout(soon); soon = setTimeout(drawPanel, 50); };

  const build = () => {
    if (bar) return;
    panel = h('div', { class: 'cc-ff-panel cc-book', hidden: true, role: 'dialog', 'aria-label': 'Pick times you are free' });
    bar = h('div', { class: 'cc-ff-bar' });
    document.body.append(panel, bar);
    document.addEventListener('mousedown', (e) => { if (panelOpen && !e.target.closest('.cc-ff-panel, .cc-ff-bar')) close(); });
    CC.onEscape(50, () => { if (!panelOpen) return false; close(); return true; });
  };

  const update = async () => {
    if (!onPeoplePage()) { if (bar) { bar.hidden = true; close(); } sig = ''; return; }
    build();
    lastView = CC.route().id;
    const ids = selectedIds();
    const s = location.pathname + '|' + ids.join(',');
    if (s === sig && !bar.hidden) return;
    sig = s;
    bar.hidden = false;
    const toggle = ui.button(ids.length ? 'Change times' : 'Find people free when you are', {
      variant: ids.length ? 'secondary' : 'primary',
      onClick: async () => {
        panelOpen = !panelOpen;
        panel.hidden = !panelOpen;
        toggle.setAttribute('aria-expanded', String(panelOpen));
        if (panelOpen) { freshOpen = true; CC.fill(panel, h('div', { class: 'cc-muted cc-small' }, 'Loading your day…')); await drawPanel(); }
      },
    });
    toggle.setAttribute('aria-expanded', String(panelOpen));
    if (!ids.length) { CC.fill(bar, toggle); return; }
    const label = h('span', { class: 'cc-ff-label' }, 'People free at…');
    const clear = h('button', { type: 'button', class: 'cc-icon-btn', title: 'Show everyone again', 'aria-label': 'Show everyone again' }, '✕');
    clear.addEventListener('click', () => { close(); go(CC.route().id, []); });
    CC.fill(bar, label, toggle, clear);
    try {
      const slots = await mySlots(); // CC.data keeps it for a minute and drops it when your schedule changes
      if (sig !== s) return;
      const mine = slots.filter((x) => ids.includes(x.id));
      if (!mine.length) { label.textContent = `People free at ${ids.length} time${ids.length > 1 ? 's' : ''} you picked`; return; }
      label.textContent = `People free ${ui.day(mine[0].start)} ${ui.range(mine[0].start, mine[0].end)}`;
    } catch (e) { CC.warn('findfree', e); }
  };

  CC.on('route', update);
  CC.on('dom', update);
  window.addEventListener('popstate', () => setTimeout(update, 100));
  CC.on('event-changed', () => { sig = ''; });

  CC.findFree = { open, update };
})();
