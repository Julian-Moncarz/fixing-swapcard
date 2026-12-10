// Calmer Card boot: wait for Swapcard's runtime, apply theme, remove cruft, kick off mods.
(() => {
  const CC = window.CalmerCard;
  if (!CC || CC.booted) return;
  CC.booted = true;
  const { sc } = CC;

  document.documentElement.classList.add('cc-on');

  // Boxes we hide, identified by their heading text (class names alone are too generic).
  // Each entry: heading text -> how many levels up the box container is.
  const CRUFT = [
    { text: 'Need to meet?', up: 3, box: 'content__MeetingActionsCardBox', pages: ['people', 'exhibitors', 'products'] },
    // box: the profile's right column holds this box and the chat, so name the box itself.
    { text: 'Lead qualification', up: 1, box: 'connection-info__Box', pages: ['person'] },
  ];
  let cruftDone = new Set(); // "page|text" already hidden on this route
  const TYPING = 'textarea, input, [contenteditable]:not([contenteditable="false"])';
  const hideCruft = () => {
    const page = CC.route().page;
    // Put back anything we hid that turns out to hold something you type in (it can load after
    // we hid the box, as the profile's chat does), and look for the box again, more narrowly.
    for (const el of CC.$$('.cc-hidden-cruft[data-cc-cruft]')) {
      if (!el.querySelector(TYPING)) continue;
      el.classList.remove('cc-hidden-cruft');
      cruftDone.delete(el.dataset.ccCruft);
      delete el.dataset.ccCruft;
    }
    for (const c of CRUFT) {
      if (!c.pages.includes(page) || cruftDone.has(page + '|' + c.text)) continue;
      const { asides, main } = CC.layoutColumns();
      const scope = asides.concat(main ? [main] : []);
      let label = null;
      for (const root of scope) {
        label = CC.$$('h1,h2,h3,h4,p,span,div', root).find((e) => e.children.length === 0 && e.textContent.trim() === c.text);
        if (label) break;
      }
      if (!label) continue;
      // Climb to the box around the heading, but never far enough to take something you can
      // type in with it: on a profile, the column that holds this box also holds the chat.
      let box = c.box ? label.closest(sc(c.box)) : null;
      if (!box) {
        box = label;
        for (let i = 0; i < c.up && box.parentElement; i++) {
          const next = box.parentElement;
          if (next.querySelector(TYPING)) break;
          box = next;
        }
      }
      if (box === label || box.querySelector(TYPING)) continue;
      // Never hide a main column by accident.
      if (box.matches(`[data-cc-col], ${sc('aside__Aside')}, ${sc('main__Main')}, main, #__next`)) continue;
      box.classList.add('cc-hidden-cruft');
      box.dataset.ccCruft = page + '|' + c.text;
      cruftDone.add(page + '|' + c.text);
    }
  };
  CC.on('route', () => { cruftDone = new Set(); });

  // Switching to another event in the app: forget the old event's zone, theme and data.
  let lastSlug = CC.route().slug;
  CC.on('route', async () => {
    const slug = CC.route().slug;
    if (slug === lastSlug) return;
    lastSlug = slug;
    CC._tz = null; CC._eventTz = null;
    CC._theme = null; CC._themeApplied = false;
    CC.data.invalidate('');
    CC.applyThemeVars();
    const ev = await CC.data.event().catch(() => null);
    CC._eventTz = ev && ev.timezone;
    CC.emit('event-changed');
  });

  // Page classes on <html> so CSS can target pages (e.g. widen the calendar and inbox).
  const WIDE_PAGES = ['my-schedule', 'messages'];
  const pageClasses = () => {
    const page = CC.route().page || 'none';
    const cl = document.documentElement.classList;
    [...cl].filter((c) => c.startsWith('cc-page-')).forEach((c) => cl.remove(c));
    cl.add('cc-page-' + page);
    cl.toggle('cc-wide', WIDE_PAGES.includes(page));
  };
  pageClasses();
  CC.on('route', pageClasses);

  // Health check: once a page has settled, which key hooks found nothing?
  const LAYOUT_PAGES = ['people', 'exhibitors', 'products', 'person', 'messages', 'my-schedule'];
  const onCalendar = (r) => r.page === 'my-schedule' && /^(schedule)?$/.test(new URLSearchParams(location.search).get('view') || '');
  const calCols = () => (CC.calendar ? CC.calendar.columns() : []);
  const calLinks = () => calCols().flatMap((c) => CC.$$('a[href*="/planning/"], a[href*="/meeting/"]', c));
  const HOOKS = [
    // Narrow windows may collapse Swapcard's nav into a menu; don't call that a breakage.
    { name: 'nav schedule link', on: (r) => !!r.slug && innerWidth >= 900, found: () => CC.nav && CC.nav.scheduleLink() },
    { name: 'layout columns', on: (r) => LAYOUT_PAGES.includes(r.page), found: () => CC.layoutColumns().main },
    // The calendar, not the List view or another My Schedule tab.
    { name: 'calendar columns', on: onCalendar, found: () => calCols().length },
    // The rest of the calendar hangs off these. Each fails quietly on its own: the scale falls
    // back to a guess, dates go missing, blocks stop being squeezed or draggable. needs: skip
    // the report when the hook it depends on is already missing (one cause, one line).
    { name: 'calendar hour lines', needs: 'calendar columns', on: onCalendar,
      found: () => calCols().length && CC.$$(sc('hour-line__Line')).filter((l) => !isNaN(parseFloat(l.style.top))).length >= 2 },
    // The one-day layout has no header cells (calendar.js reads the date another way).
    { name: 'calendar date header', needs: 'calendar columns', on: onCalendar,
      found: () => { const n = calCols().length; return n && (n === 1 || CC.$$(sc('desktop-date-header__DayCell')).length >= n); } },
    // Only checkable when something is on your schedule.
    { name: 'calendar blocks', needs: 'calendar columns', on: onCalendar,
      found: () => { const l = calLinks(); return calCols().length && (!l.length || l.some((a) => a.closest(sc('timeline-block__BlockWrapper')))); } },
    // Marked by nav.js, which has its own fallback when the class name changes.
    { name: 'top bar', on: (r) => !!r.slug && innerWidth >= 900, found: () => document.querySelector('[data-cc-topbar]') },
  ];
  const checkHooks = async () => {
    const at = location.pathname + location.search;
    const r = CC.route();
    const hooks = HOOKS.filter((k) => k.on(r));
    const results = await Promise.all(hooks.map(async (k) =>
      (await CC.waitFor(k.found, { timeout: 10000, every: 250 })) ? null : k.name));
    if (location.pathname + location.search !== at) return; // moved on; the next check covers it
    CC.health.resolve(hooks.map((k) => k.name).filter((n) => !results.includes(n)), r.page);
    CC.health.report(results.filter((n) => n && !results.includes((hooks.find((k) => k.name === n) || {}).needs)), r.page);
    // A miss gets one more look later, in case the page was just slow.
    if (results.some(Boolean)) setTimeout(() => {
      if (location.pathname + location.search !== at) return;
      const late = hooks.filter((k) => results.includes(k.name) && k.found()).map((k) => k.name);
      CC.health.resolve(late, r.page);
      // Something turned up late: look again, since hooks that depend on it were not reported.
      if (late.length) checkHooks();
    }, 20000);
  };
  CC.health.check = checkHooks;
  CC.health.hooks = HOOKS;
  CC.on('ready', checkHooks);
  CC.on('route', () => { if (CC.isReady) checkHooks(); });

  // Mark Swapcard's layout right away, not only after the next DOM change.
  CC.emit('tag');
  const start = async () => {
    const ok = await CC.waitFor(() => CC.clients().main && CC.theme(), { timeout: 30000, every: 200 });
    if (!ok) { CC.warn('Swapcard runtime not found; Calmer Card is idle on this page'); return; }
    CC.applyThemeVars();
    try { const ev = await CC.data.event(); if (ev) CC._eventTz = ev.timezone; } catch (e) { CC.log('event', e); }
    // If that failed (a network blip), try again on the next page, or every time stays in the browser's zone.
    CC.on('route', async () => { if (CC._eventTz) return; try { const ev = await CC.data.event(); if (ev && ev.timezone) { CC._eventTz = ev.timezone; CC.emit('schedule-changed'); } } catch (e) { CC.log('event', e); } });
    CC.on('dom', hideCruft);
    CC.isReady = true;
    CC.emit('dom');
    CC.emit('ready');
    CC.log('ready');
  };
  start();
})();
