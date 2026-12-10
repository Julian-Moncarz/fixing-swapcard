// Calmer Card self-test: `await CalmerCard.selfTest()` in the console of a Swapcard tab.
// Only in the test bundle (scripts/build-bundle.mjs adds it), never in the extension.
//
// It reads and looks; it sends nothing to anyone. It answers, for the page you are on: did
// every hook into Swapcard find something, do our read-only queries still return the shapes
// the code expects, and is the page quiet when idle (no redraw loop)? The result is counts,
// booleans and names, never ids or people, so it can be pasted into an issue.
(() => {
  const CC = window.CalmerCard;
  if (!CC || CC.selfTest) return;

  const isDate = (d) => d instanceof Date && !isNaN(d);
  const shape = (rows, checks) => {
    const bad = {};
    for (const [name, ok] of Object.entries(checks)) {
      const n = rows.filter((r) => { try { return !ok(r); } catch { return true; } }).length;
      if (n) bad[name] = n;
    }
    return { count: rows.length, ok: !Object.keys(bad).length, ...(Object.keys(bad).length ? { bad } : {}) };
  };
  const read = async (fn, checks) => {
    try { const rows = await fn(); return shape(Array.isArray(rows) ? rows : [rows], checks); }
    catch (e) { return { ok: false, error: String((e && e.message) || e).slice(0, 120) }; }
  };

  // Every Swapcard class our stylesheet styles or hides, and whether this page has one.
  const cssHooks = () => {
    const names = new Set();
    for (const sheet of document.styleSheets) {
      let rules;
      try { rules = sheet.cssRules; } catch { continue; }
      if (!sheet.ownerNode || !/calmercard/i.test(sheet.ownerNode.id || sheet.href || '')) continue;
      for (const rule of rules) for (const m of (rule.selectorText || '').matchAll(/\[class\*="([^"]+)"\]/g)) names.add(m[1]);
    }
    const all = [...names].sort();
    return { total: all.length, unmatchedHere: all.filter((n) => !document.querySelector(`[class*="${n}"]`)) };
  };

  // Page changes while nobody touches anything. A steady stream means something redraws in a loop.
  const idleChanges = (ms) => new Promise((resolve) => {
    // elsewhere: nodes added or removed outside our own elements (what re-runs our modules).
    // restyled: style or class changes there, which Swapcard also makes on its own.
    let ours = 0, theirs = 0, restyled = 0;
    const inside = (n) => { for (let e = n; e; e = e.parentNode) if (e.__cc) return true; return false; };
    const obs = new MutationObserver((recs) => { for (const r of recs) (inside(r.target) ? ours++ : r.type === 'childList' ? theirs++ : restyled++); });
    obs.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'] });
    setTimeout(() => { obs.disconnect(); resolve({ ms, insideOurElements: ours, elsewhere: theirs, restyled }); }, ms);
  });

  CC.selfTest = async ({ idleMs = 3000 } = {}) => {
    const r = CC.route();
    const out = { version: CC.version, page: r.page, ready: !!CC.isReady };
    // The installed extension got here first, so this is its code, not the test build's.
    if (!/\+dev/.test(CC.version || '')) return { ...out, ok: false, why: 'The installed extension is running, not the test build. Set localStorage cc:off to 1, reload, remove it, then load the bundle.' };
    if (!CC.isReady) return { ...out, ok: false, why: 'Calmer Card did not start on this page' };

    // Hooks into Swapcard's page, for this page.
    if (CC.health.check) await CC.health.check();
    const page = r.page || 'none';
    const hooks = (CC.health.hooks || []).filter((k) => k.on(r));
    out.hooks = { checked: hooks.length, missing: CC.health.missing().filter((m) => m.includes(`(${page}`) || m.includes(`, ${page}`) || m.includes(`${page})`)) };

    // Read-only queries, and the shapes the rest of the code leans on.
    const ev = await CC.data.event().catch(() => null);
    out.event = { found: !!ev, registered: !!(ev && ev.me), timezone: !!(ev && ev.timezone), dates: !!(ev && ev.beginsAt && ev.endsAt), agendaView: !!(ev && ev.agendaViewId), peopleViews: ev ? ev.peopleViewIds.length : 0 };
    const timed = { id: (x) => !!x.id, start: (x) => isDate(x.start), end: (x) => isDate(x.end) && x.end > x.start };
    out.queries = {
      sessions: await read(() => CC.data.sessions(), { ...timed, title: (x) => typeof x.title === 'string' }),
      agenda: await read(() => CC.data.agenda(), { ...timed, kind: (x) => x.kind === 'meeting' || x.kind === 'session' }),
      availability: await read(() => CC.data.availability(), { ...timed, state: (x) => typeof x.state === 'string' }),
      requests: await read(() => CC.data.requests(), { id: (x) => !!x.id, incoming: (x) => typeof x.incoming === 'boolean', user: (x) => !!x.user }),
    };
    // One meeting in full, if you have any: the fields the cancel / decline / move rules read.
    const agenda = await CC.data.agenda().catch(() => []);
    const mt = agenda.find((a) => a.kind === 'meeting');
    if (mt) out.queries.meeting = await read(() => CC.data.meeting(mt.id), { ...timed, status: (x) => typeof x.status === 'string' && !!x.status, others: (x) => Array.isArray(x.others), iOrganized: (x) => typeof x.iOrganized === 'boolean', myParticipantId: (x) => !!x.myParticipantId });

    // Time zones: the event's, the one the calendar is showing, and yours.
    out.zones = { event: CC._eventTz || null, shown: CC._tz || null, browser: Intl.DateTimeFormat().resolvedOptions().timeZone };

    // The calendar, when it is on screen.
    if (CC.calendar && CC.calendar.isCalendarPage && CC.calendar.isCalendarPage()) {
      const g = CC.calendar.geometry();
      out.calendar = {
        columns: g.cols.length, datedColumns: g.keys.filter(Boolean).length, pxPerMin: g.ppm,
        ghostLayers: g.cols.filter((c) => c.querySelector(':scope > .cc-ghost-layer')).length,
        availabilityLayers: g.cols.filter((c) => c.querySelector(':scope > .cc-avail-layer')).length,
        blocks: CC.$$(CC.sc('timeline-block__BlockWrapper')).length,
        dropButtons: CC.$$('.cc-own-x').length,
      };
    }

    // Swapcard's own queries we ask it to refetch after a change: how many are live on this page.
    const main = CC.clients().main;
    const active = new Set();
    try { for (const q of main.getObservableQueries('active').values()) if (q.queryName) active.add(q.queryName); } catch {}
    const wanted = [...new Set(Object.values(CC.data.SWAPCARD_REFETCH || {}).flat())];
    out.refetch = { names: wanted.length, liveHere: wanted.filter((n) => active.has(n)) };

    out.css = cssHooks();
    out.idle = await idleChanges(idleMs);

    // Nothing we hid may hold something you type in: hiding a box must never take a working
    // control with it (the profile page's chat box went missing this way).
    const swallowed = CC.$$('.cc-hidden-cruft').filter((el) => !el.matches('a, button') && el.querySelector('textarea, input, [contenteditable]:not([contenteditable="false"])'));
    out.hidden = { boxes: CC.$$('.cc-hidden-cruft').length, withControls: swallowed.map((el) => String(el.className).slice(0, 60)) };
    if (page === 'person') out.profileChat = { visible: CC.$$('h1,h2,h3').some((el) => /^Talk to /.test(el.textContent.trim()) && el.getClientRects().length > 0) };

    const queriesOk = Object.values(out.queries).every((q) => q.ok);
    out.ok = !out.hooks.missing.length && queriesOk && out.event.found && out.idle.elsewhere < 20
      && !out.hidden.withControls.length
      && (!out.calendar || (out.calendar.columns > 0 && out.calendar.datedColumns === out.calendar.columns && out.calendar.ghostLayers === out.calendar.columns));
    return out;
  };
})();
