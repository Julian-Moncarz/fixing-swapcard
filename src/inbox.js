// Inbox mod: Swapcard's Messages page becomes one inbox, like email: a list of people on the
// left (requests and chats merged per person, "needs you" first), Swapcard's own conversation
// in the middle with any pending request pinned on top, and the full profile on the right.
// Keyboard: J/K move, A accept, D decline, R reply, / search.
(() => {
  const CC = window.CalmerCard;
  if (!CC || CC.inbox) return;
  const { h, sc, ui } = CC;

  const inboxPath = () => `/event/${CC.route().slug}/messages`;
  const isMessagesPage = () => CC.route().page === 'messages';

  // ---------- counts for the nav badge ----------
  let counts = { requests: 0, unread: 0 };
  const refreshCounts = async () => {
    try {
      const reqs = await CC.data.requests();
      counts.requests = reqs.filter((r) => r.incoming).length;
    } catch (e) { CC.log('requests count', e); }
    try {
      const d = await CC.query('query CalmerCardUnread { viewer { channelWithUnreadMessageCount } }', {}, { client: 'chat' });
      counts.unread = (d.viewer && d.viewer.channelWithUnreadMessageCount) || 0;
    } catch (e) { CC.log('unread count', e); }
    updateBadge();
  };
  const updateBadge = () => {
    const n = counts.requests + counts.unread;
    CC.$$('.cc-nav-badge').forEach((b) => {
      b.textContent = n > 9 ? '9+' : String(n);
      b.hidden = !n;
    });
  };

  // ---------- nav item ----------
  const injectNav = () => {
    if (!CC.route().slug || document.querySelector('.cc-nav-inbox')) return;
    const sched = CC.nav && CC.nav.scheduleLink();
    if (!sched) return;
    const item = sched.cloneNode(true);
    item.classList.add('cc-nav-inbox');
    item.removeAttribute('aria-current');
    item.href = inboxPath();
    // Replace the label text but keep their styling wrapper.
    const walker = document.createTreeWalker(item, NodeFilter.SHOW_TEXT);
    let t, label = null;
    while ((t = walker.nextNode())) {
      if (!t.nodeValue.trim()) continue;
      t.nodeValue = label ? '' : 'Inbox';
      label = label || t.parentElement;
    }
    // Right after the word, not after the link's padding.
    (label || item).append(h('span', { class: 'cc-nav-badge', hidden: true }, '0'));
    item.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey) return;
      e.preventDefault();
      const router = window.next && window.next.router;
      router ? router.push(inboxPath()) : location.assign(inboxPath());
    });
    // Right after Schedule, the other main view.
    const slot = sched.closest('li') || sched;
    const wrapped = slot === sched ? item : (() => { const li = slot.cloneNode(false); li.append(item); return li; })();
    slot.parentElement.insertBefore(wrapped, slot.nextSibling);
    updateBadge();
  };



  // ---------- the merged list ----------
  // One entry per person: their chat (if any) plus their pending request (if any). Contacts you
  // haven't chatted with yet get an entry too, so you can always message them from here, and so
  // do people whose request was declined (either way), so they don't vanish from the list.
  const buildEntries = (chats, reqs, contacts = [], declined = []) => {
    const byPerson = new Map();
    const entries = [];
    for (const c of chats) {
      const e = { key: c.channelId, chat: c, request: null, personId: c.personId, name: c.title, photoUrl: c.photoUrl, sub: '' };
      entries.push(e);
      if (c.personId && !c.isGroup) byPerson.set(c.personId, e);
    }
    for (const r of reqs) {
      const name = [r.user.firstName, r.user.lastName].filter(Boolean).join(' ') || 'Someone';
      const existing = r.personId && byPerson.get(r.personId);
      // Requests come newest first. Keep the first, unless a later one is the one waiting on you.
      if (existing) { if (!existing.request || (!existing.request.incoming && r.incoming)) existing.request = r; existing.sub = [r.user.jobTitle, r.user.organization].filter(Boolean).join(' · '); continue; }
      const e = { key: 'req:' + r.id, chat: null, request: r, personId: r.personId, name, photoUrl: r.user.photoUrl, sub: [r.user.jobTitle, r.user.organization].filter(Boolean).join(' · ') };
      entries.push(e);
      if (r.personId) byPerson.set(r.personId, e);
    }
    for (const c of contacts) {
      if (!c.personId || byPerson.has(c.personId)) continue;
      const e = { key: 'contact:' + c.personId, chat: null, request: null, contact: c, personId: c.personId, name: c.name, photoUrl: c.photoUrl, sub: c.sub };
      entries.push(e);
      byPerson.set(c.personId, e);
    }
    for (const r of declined) { // newest first, so each person keeps their latest one
      if (!r.personId || byPerson.has(r.personId)) continue;
      const name = [r.user.firstName, r.user.lastName].filter(Boolean).join(' ') || 'Someone';
      const e = { key: 'declined:' + r.id, chat: null, request: null, declined: r, personId: r.personId, name, photoUrl: r.user.photoUrl, sub: [r.user.jobTitle, r.user.organization].filter(Boolean).join(' · ') };
      entries.push(e);
      byPerson.set(r.personId, e);
    }
    for (const e of entries) {
      const r = e.request;
      e.needsYou = !!(r && r.incoming) || !!(e.chat && e.chat.unread > 0);
      e.waiting = !!(r && !r.incoming);
      e.at = Math.max((e.chat && e.chat.last && +e.chat.last.at) || 0, (r && r.sentAt && +r.sentAt) || 0,
        (e.declined && e.declined.sentAt && +e.declined.sentAt) || 0,
        (e.contact && e.contact.connectedAt && +e.contact.connectedAt) || 0);
    }
    const group = (e) => (e.needsYou ? 0 : e.waiting ? 1 : 2);
    return entries.sort((a, b) => group(a) - group(b) || b.at - a.at);
  };

  // Is a meeting request's time free in your schedule?
  const freeness = (req, agenda) => {
    if (!req || !req.meeting) return null;
    const m = req.meeting;
    const clash = agenda.find((a) => a.id !== m.id && a.start < m.end && a.end > m.start && CC.takesTime(a));
    return clash ? { free: false, text: `Clashes with ${clash.title}` } : { free: true, text: 'You’re free then' };
  };

  // People you have a confirmed 1:1 with. Swapcard's contact list can leave them out (accepting
  // a meeting connects you, but the list doesn't always say so), and you need to be able to
  // message them. Shaped like contacts, with the meeting attached.
  const meetingPeople = async (agenda, contacts) => {
    const have = new Set(contacts.map((c) => c.personId));
    const meetings = agenda.filter((a) => a.kind === 'meeting' && a.status === 'CONFIRMED' && a.personIds && a.personIds.length === 1 && !have.has(a.personIds[0]));
    const byPerson = new Map();
    for (const m of meetings) { const cur = byPerson.get(m.personIds[0]); if (!cur || m.start < cur.start) byPerson.set(m.personIds[0], m); }
    return Promise.all([...byPerson].map(async ([personId, m]) => {
      const p = await CC.data.person(personId).catch(() => null);
      const name = (p && [p.firstName, p.lastName].filter(Boolean).join(' ')) || m.title || 'Someone';
      return { personId, name, firstName: (p && p.firstName) || name.split(' ')[0], photoUrl: p && p.photoUrl, sub: p ? [p.jobTitle, p.organization].filter(Boolean).join(' · ') : '', connectedAt: null, meeting: m };
    }));
  };

  // What the person wants / said, in one line.
  const whatLine = (e, agenda) => {
    const r = e.request;
    if (r && r.incoming && r.isMeeting) {
      const f = freeness(r, agenda);
      return h('span', { class: 'cc-ib-what cc-ib-meeting' },
        r.meeting ? `Meeting · ${ui.day(r.meeting.start)} ${ui.time(r.meeting.start)}` : 'Meeting request',
        f && h('span', { class: f.free ? 'cc-ib-free' : 'cc-ib-clash' }, f.free ? ' · free' : ' · clash'));
    }
    if (r && r.incoming) return h('span', { class: 'cc-ib-what cc-ib-connect' }, 'Wants to connect');
    if (e.chat && e.chat.last) return h('span', { class: 'cc-ib-what' }, (e.chat.last.fromMe ? 'You: ' : '') + e.chat.last.text.replace(/\s+/g, ' ').trim());
    if (r && !r.incoming) return h('span', { class: 'cc-ib-what' }, r.isMeeting ? 'You requested a meeting · waiting' : 'You asked to connect · waiting');
    if (e.contact && e.contact.meeting) return h('span', { class: 'cc-ib-what' }, `Meeting · ${ui.day(e.contact.meeting.start)} ${ui.time(e.contact.meeting.start)} · no messages yet`);
    if (e.contact) return h('span', { class: 'cc-ib-what' }, 'Connected · no messages yet');
    if (e.declined) {
      const d = e.declined;
      return h('span', { class: 'cc-ib-what' }, h('span', { class: 'cc-ib-declined' }, d.incoming ? 'Declined' : 'They declined'),
        ` · ${d.incoming ? 'their' : 'your'} ${d.isMeeting ? 'meeting' : 'connection'} request`);
    }
    if (e.attendee) return h('span', { class: 'cc-ib-what' }, e.sub || 'Attendee');
    return h('span', { class: 'cc-ib-what' }, '');
  };

  // people: attendee search results for `query` that aren't already in the list.
  let state = { filter: 'all', query: '', selectedKey: null, entries: [], agenda: [], people: { query: '', results: [] } };
  const chatPath = (channelId) => `/event/${CC.route().slug}/messages/channel/${channelId}?chatUserId=${encodeURIComponent(CC._meUserId || '')}`;
  const currentChannelId = () => (location.pathname.match(/\/messages\/channel\/([^/?#]+)/) || [])[1] || null;

  const matchingEntries = () => state.entries.filter((e) =>
    (state.filter === 'all' || e.needsYou) &&
    (!state.query || e.name.toLowerCase().includes(state.query.toLowerCase())));
  const attendeeEntries = () => {
    if (!state.query.trim() || state.people.query !== state.query.trim()) return [];
    const listed = new Set(state.entries.map((e) => e.personId).filter(Boolean));
    return state.people.results.filter((p) => !listed.has(p.personId)).map((p) => ({
      key: 'person:' + p.personId, chat: null, request: null, attendee: true, personId: p.personId, name: p.name, photoUrl: p.photoUrl, sub: p.sub, at: 0,
    }));
  };
  const visibleEntries = () => matchingEntries().concat(attendeeEntries());

  // Search everyone at the event too, so people you've never talked to are a name away.
  let searchTimer = null;
  const searchAttendees = () => {
    clearTimeout(searchTimer);
    const q = state.query.trim();
    if (q.length < 2) { state.people = { query: '', results: [] }; return; }
    searchTimer = setTimeout(async () => {
      try {
        const results = await CC.data.searchPeople(q);
        if (state.query.trim() !== q) return;
        state.people = { query: q, results };
        renderList();
      } catch (e) { CC.warn('people search', e); }
    }, 300);
  };

  const select = (e) => {
    if (!e) return;
    autoSelected = false; // your own choice (a click, J or K)
    state.selectedKey = e.key;
    if (e.chat) {
      requestOnly = null;
      if (currentChannelId() !== e.chat.channelId) {
        const router = window.next && window.next.router;
        router ? router.push(chatPath(e.chat.channelId)) : location.assign(chatPath(e.chat.channelId));
      }
    } else {
      requestOnly = e; // no conversation yet: show the request card instead of a chat
    }
    renderList();
    renderMain();
    renderSideProfile(true);
  };

  const rowFor = (e) => {
    const selected = e.key === state.selectedKey;
    const row = h('div', {
      class: 'cc-ib-row' + (selected ? ' cc-selected' : '') + (e.needsYou ? ' cc-ib-needs' : ''),
      tabindex: '0', role: 'option', 'aria-selected': String(selected), 'data-key': e.key,
    },
    ui.avatar(e.photoUrl, e.name, 40),
    h('div', { class: 'cc-ib-body' },
      h('div', { class: 'cc-ib-top' },
        h('span', { class: 'cc-ib-name' }, e.name),
        e.at ? h('span', { class: 'cc-ib-time' }, ui.relative(new Date(e.at))) : null),
      whatLine(e, state.agenda)),
    e.needsYou ? h('span', { class: 'cc-ib-dot', 'aria-label': 'Needs you' }) : null);
    row.addEventListener('click', () => select(e));
    return row;
  };

  let listEl = null;
  const renderList = () => {
    if (!listEl) return;
    const needs = state.entries.filter((e) => e.needsYou).length;
    const mine = matchingEntries();
    const others = attendeeEntries();
    const tab = (id, label) => {
      const b = h('button', { type: 'button', class: 'cc-ib-tab' + (state.filter === id ? ' cc-selected' : ''), 'aria-pressed': String(state.filter === id) }, label);
      b.addEventListener('click', () => { state.filter = id; renderList(); });
      return b;
    };
    // Rebuilding the list replaces the search box. If you were typing in it, keep typing in it:
    // losing focus here would send your next keystrokes to the A/D (accept/decline) shortcuts.
    const prevSearch = listEl.querySelector('.cc-ib-search');
    const hadFocus = !!prevSearch && document.activeElement === prevSearch;
    const caret = hadFocus ? [prevSearch.selectionStart, prevSearch.selectionEnd] : null;
    const search = h('input', { type: 'search', class: 'cc-ib-search', placeholder: 'Search people', value: state.query, 'aria-label': 'Search people' });
    search.addEventListener('input', () => { state.query = search.value; searchAttendees(); renderList(); });
    CC.fill(listEl,
      h('div', { class: 'cc-ib-bar' },
        h('div', { class: 'cc-row' }, tab('needs', `Needs you${needs ? ` (${needs})` : ''}`), tab('all', 'All')),
        search),
      mine.length || others.length
        ? h('div', { class: 'cc-ib-list', role: 'listbox', 'aria-label': 'Conversations' },
          mine.map(rowFor),
          others.length ? h('div', { class: 'cc-ib-section', role: 'presentation' }, 'Other attendees') : null,
          others.map(rowFor))
        : h('div', { class: 'cc-empty' }, state.query.trim().length >= 2 && state.people.query !== state.query.trim() ? 'Searching everyone…' : state.query.trim() ? 'No one by that name.' : state.filter === 'needs' ? 'Nothing needs you right now.' : 'No conversations yet.'),
      h('div', { class: 'cc-ib-keys' }, 'J/K move · A accept · D decline · R reply · / search'));
    if (hadFocus) {
      search.focus();
      try { search.setSelectionRange(caret[0], caret[1]); } catch {}
    }
  };

  // ---------- middle: the request card, pinned above Swapcard's conversation ----------
  let requestOnly = null;
  // Your day around a proposed meeting: neighbours, rooms, and the proposed slot in place.
  // "Whole day" widens it; "Suggest another time" swaps it for the mutual-free picker.
  const dayWindow = (e, slot) => {
    const m = e.request.meeting;
    const draw = () => slot.replaceChildren(ui.dayAround(
      { id: m.id, start: m.start, end: m.end, title: `${e.name.split(' ')[0]} (proposed)`, place: m.place },
      state.agenda, { kind: 'request' }));
    draw();
    return draw;
  };

  // What they wrote: the meeting's description (its agenda) and the note sent with the request.
  // They're separate fields and often only one is filled. inChat: the conversation is shown
  // underneath, so skip the note only when it is literally the latest chat message.
  const requestTexts = (e, inChat) => {
    const r = e.request || e.declined;
    const norm = (x) => (x || '').replace(/\s+/g, ' ').trim();
    const desc = r.meeting && r.meeting.description;
    const last = inChat && e.chat && e.chat.last && e.chat.last.text;
    const note = r.message && norm(r.message) !== norm(desc) && norm(r.message) !== norm(last) ? r.message : null;
    return [
      desc && h('div', { class: 'cc-request-msg' }, h('div', { class: 'cc-p-label' }, 'About the meeting'), desc),
      note && h('div', { class: 'cc-request-msg' }, desc ? h('div', { class: 'cc-p-label' }, 'Note') : null, note),
    ];
  };

  const requestCard = (e, { inChat = false } = {}) => {
    const r = e.request || e.declined;
    const first = e.name.split(' ')[0];
    const f = r.declined ? null : freeness(r, state.agenda);
    const card = h('div', { class: 'cc-ib-card' + (r.declined ? ' cc-ib-card-declined' : ''), 'data-cc-entry': e.key });
    const done = (msg) => { card.replaceChildren(h('div', { class: 'cc-request-done' }, msg)); };
    const what = r.isMeeting ? 'meeting request' : 'connection request';
    const title = r.declined
      ? (r.incoming ? `You declined ${first}’s ${what}` : `${first} declined your ${what}`)
      : r.incoming
      ? (r.isMeeting ? `${e.name.split(' ')[0]} wants to meet` : `${e.name.split(' ')[0]} wants to connect`)
      : (r.isMeeting ? 'You requested a meeting' : 'You asked to connect');
    CC.fill(card,
      h('div', { class: 'cc-ib-card-title' }, title),
      r.meeting && h('div', { class: 'cc-ib-card-when' },
        `${ui.day(r.meeting.start)} · ${ui.range(r.meeting.start, r.meeting.end)}${r.meeting.place ? ' · ' + r.meeting.place : ''}`),
      f && h('div', { class: 'cc-ib-card-free ' + (f.free ? 'cc-ib-free' : 'cc-ib-clash') }, f.text),
      requestTexts(e, inChat));
    // The day window (meeting requests you received).
    const daySlot = h('div', { class: 'cc-ib-dayslot' });
    let redrawDay = null;
    if (r.declined) return card;
    if (r.incoming && r.meeting) { card.append(daySlot); redrawDay = dayWindow(e, daySlot); }
    if (r.incoming) {
      const one = ui.once();
      const suggest = r.isMeeting && e.personId ? ui.button('Suggest another time', {
        variant: 'ghost',
        onClick: async () => {
          // Same place, now the mutual-free picker. The button turns into the way back, since the
          // picker itself has no Cancel until you pick a time.
          const back = () => { if (redrawDay) redrawDay(); else daySlot.replaceChildren(); suggest.textContent = 'Suggest another time'; };
          if (daySlot.querySelector('.cc-p-book')) { back(); return; }
          // A counter-proposal: their request is answered (declined) once yours for the new time
          // is out, or it would sit in your Inbox still waiting, beside the one you sent.
          const first = e.name.split(' ')[0];
          daySlot.replaceChildren(CC.booking.panel({ id: e.personId, firstName: first }, back, {
            sendLabel: 'Send this time instead',
            note: `Sends ${first} a request for the new time and declines the one they sent.`,
            // Accept, Decline and this send answer the same request, so only one of them goes.
            guard: one,
            afterSend: async (slot) => {
              let declined = true;
              try { await CC.data.declineRequest(r.id); }
              catch (err) { declined = false; ui.toast('Your new time was sent, but their request couldn’t be declined. Decline it in Swapcard’s own list.', 'error', 8000); }
              // The card is answered: take its buttons away, so nothing can accept a request
              // the person has just been told is declined.
              done(`You suggested ${ui.day(slot.start)} ${ui.range(slot.start, slot.end)}` + (declined ? ' and declined their time ✓' : ' ✓'));
              refresh(true);
            },
          }));
          suggest.textContent = 'Keep their time';
        },
      }) : null;
      const accept = ui.button('Accept', { variant: 'primary', onClick: one(async () => { await CC.data.acceptRequest(r.id); done('Accepted ✓'); ui.toast('Accepted', 'success'); refresh(true); }) });
      const decline = ui.button('Decline', { onClick: one(async () => { await CC.data.declineRequest(r.id); done('Declined'); refresh(true); }) });
      // The A and D keys find these by name, never by looks (the time picker has a primary button too).
      accept.dataset.ccAct = 'accept';
      decline.dataset.ccAct = 'decline';
      const row = h('div', { class: 'cc-row' }, accept, decline, suggest);
      card.append(row);
    }
    return card;
  };

  const renderMain = () => {
    if (!isMessagesPage()) return;
    const { main } = CC.layoutColumns();
    if (!main) return;
    main.querySelector(':scope > .cc-ib-pin')?.remove();
    main.querySelector(':scope > .cc-ib-solo')?.remove();
    main.classList.toggle('cc-ib-solo-on', !!requestOnly);
    if (requestOnly && requestOnly.declined) {
      main.prepend(h('div', { class: 'cc-ib-solo' },
        requestCard(requestOnly),
        h('div', { class: 'cc-muted cc-small cc-ib-solo-note' }, 'Changed your mind? Book a 1:1 and Connect are on their profile.')));
      return;
    }
    if (requestOnly && requestOnly.attendee) {
      main.prepend(h('div', { class: 'cc-ib-solo' },
        h('div', { class: 'cc-ib-card cc-ib-card-plain' },
          h('div', { class: 'cc-ib-card-title' }, requestOnly.name),
          requestOnly.sub && h('div', { class: 'cc-muted cc-small' }, requestOnly.sub),
          h('div', { class: 'cc-muted cc-small' }, 'No conversation yet. Book a 1:1 and Connect are on their profile.'))));
      return;
    }
    if (requestOnly && !requestOnly.request) {
      // A contact with no conversation yet.
      const first = requestOnly.name.split(' ')[0];
      main.prepend(h('div', { class: 'cc-ib-solo' },
        h('div', { class: 'cc-ib-card' },
          h('div', { class: 'cc-ib-card-title' }, `You’re connected with ${first}`),
          h('div', { class: 'cc-muted cc-small' }, requestOnly.contact && requestOnly.contact.meeting
            ? `You’re meeting ${ui.day(requestOnly.contact.meeting.start)} ${ui.range(requestOnly.contact.meeting.start, requestOnly.contact.meeting.end)}${requestOnly.contact.meeting.place ? ' · ' + requestOnly.contact.meeting.place : ''}. No messages yet.`
            : 'No messages yet.'),
          h('div', { class: 'cc-row' }, ui.button(`Message ${first}`, { variant: 'primary', onClick: async () => CC.drawer.message(requestOnly.personId) })))));
      return;
    }
    if (requestOnly) {
      const note = h('div', { class: 'cc-muted cc-small cc-ib-solo-note' }, 'No messages with them yet. Accepting a request lets you chat.');
      main.prepend(h('div', { class: 'cc-ib-solo' }, requestCard(requestOnly), note));
      // A meeting request comes with its own chat, so you can write before answering it.
      const entry = requestOnly;
      if (entry.request && entry.request.isMeeting && entry.personId) {
        CC.data.meetingChannel(entry.personId).then((channelId) => {
          if (!channelId || !note.isConnected) return;
          const first = (entry.name || '').split(' ')[0] || 'them';
          note.replaceChildren('No messages with them yet. ',
            ui.button(`Message ${first}`, { onClick: async () => {
              await CC.drawer.message(entry.personId);
              // Already on that chat (you came back to this card): the address does not change,
              // so put the card away here.
              setTimeout(() => { if (requestOnly === entry && currentChannelId() === channelId) { requestOnly = null; renderMain(); } }, 400);
            } }));
        }).catch((e) => CC.warn('meeting chat lookup', e));
      }
      return;
    }
    // Swapcard's empty page says "You don't have any messages yet", which is wrong when the list has people.
    if (!currentChannelId() && state.entries.length && /Welcome to messages/.test(main.textContent)) {
      main.classList.add('cc-ib-solo-on');
      main.prepend(h('div', { class: 'cc-ib-solo' },
        h('div', { class: 'cc-muted cc-ib-solo-note' }, 'Pick someone on the left to read or answer.')));
      return;
    }
    const sel = state.entries.find((e) => e.chat && e.chat.channelId === currentChannelId());
    if (sel && sel.request) main.prepend(h('div', { class: 'cc-ib-pin' }, requestCard(sel, { inChat: true })));
  };

  // ---------- right: full profile ----------
  const renderSideProfile = (force) => {
    if (!isMessagesPage()) return;
    const { asides, main } = CC.layoutColumns();
    const right = asides.find((a) => main && a.compareDocumentPosition(main) & Node.DOCUMENT_POSITION_PRECEDING);
    if (!right) return;
    let personId = requestOnly && requestOnly.personId;
    if (!personId) {
      const link = CC.$$('a[href*="/person/"]', right).find((a) => !a.closest('.cc-side-profile'));
      const m = link && link.getAttribute('href').match(/\/person\/([^/?#]+)/);
      personId = m && m[1];
    }
    let box = right.querySelector(':scope > .cc-side-profile');
    if (!personId) { if (box) box.remove(); right.classList.remove('cc-has-side-profile'); return; }
    // If they've already proposed a meeting, the card in the middle is how you answer it.
    const entry = state.entries.find((e) => e.personId === personId);
    const hideBook = !!(entry && entry.request && entry.request.incoming && entry.request.isMeeting);
    if (box && box.dataset.ccPerson === personId && box.dataset.ccHideBook === String(hideBook) && !force) return;
    if (!box) {
      box = h('div', { class: 'cc-side-profile cc-drawer-body' });
      right.prepend(box);
    }
    right.classList.add('cc-has-side-profile');
    box.dataset.ccHideBook = String(hideBook);
    CC.drawer.renderInto(box, personId, { withRequest: false, hideBook });
  };

  // ---------- data + mounting ----------
  let loading = false, again = false, lastSig = '', autoPicked = false, autoSelected = false;
  // A compact fingerprint of what the list shows, so periodic refreshes that change nothing
  // don't rebuild the list (losing search focus) or the request card (losing an open picker).
  const sigOf = (entries) => entries.map((e) => [e.key, e.needsYou, e.waiting, e.at, e.chat && e.chat.unread, e.request && e.request.id, e.declined && e.declined.id].join(':')).join('|');
  const refresh = async (force) => {
    if (!isMessagesPage()) return;
    if (loading) { again = again || force; return; } // queue it; don't drop it
    loading = true;
    try {
      if (force) { CC.data.invalidate('chats'); CC.data.invalidate('requests'); CC.data.invalidate('agenda:'); CC.data.invalidate('contacts:'); }
      const ev = await CC.data.event();
      if (!ev || !ev.me) return; // not registered for this event: leave Swapcard's list alone
      CC._meUserId = ev.me.userId;
      const [chats, reqs, agenda, contacts, declined] = await Promise.all([CC.data.chats(), CC.data.requests(), CC.data.agenda().catch(() => []),
        CC.data.contacts().catch((e) => { CC.warn('contacts', e); return []; }),
        CC.data.declinedRequests().catch((e) => { CC.warn('declined requests', e); return []; })]);
      const entries = buildEntries(chats, reqs, contacts.concat(await meetingPeople(agenda, contacts)), declined);
      const sig = sigOf(entries);
      state.entries = entries;
      state.agenda = agenda;
      // Keep the selection in sync with the open conversation.
      const firstLoad = !autoPicked;
      autoPicked = true;
      if (!requestOnly) {
        const open = state.entries.find((e) => e.chat && e.chat.channelId === currentChannelId());
        if (open) { if (state.selectedKey !== open.key) autoSelected = true; state.selectedKey = open.key; }
        else if (firstLoad && !currentChannelId()) {
          // Nothing open: start on the first request waiting for you, not Swapcard's "no messages yet"
          // page. Only one with no conversation, since opening a chat would mark it read.
          const first = state.entries.find((e) => e.needsYou && !e.chat && e.request);
          // autoSelected: you didn't choose this one, so A and D stay off until you pick a row yourself.
          if (first) { requestOnly = first; state.selectedKey = first.key; autoSelected = true; lastSig = ''; }
        }
      } else {
        // Same person, possibly a new kind of entry (a request you just declined, an attendee
        // from search who just connected). An attendee not in the list keeps its selection.
        const same = state.entries.find((e) => e.key === requestOnly.key) || state.entries.find((e) => !e.chat && requestOnly.personId && e.personId === requestOnly.personId);
        requestOnly = same || (requestOnly.attendee ? requestOnly : null);
        if (requestOnly) state.selectedKey = requestOnly.key;
      }
      // Only now hide Swapcard's own list: if loading had failed, theirs would still be there.
      const left = CC.layoutColumns().asides[0];
      if (left && isMessagesPage()) left.classList.add('cc-ib-owned'); // (you may have left while this loaded)
      const busy = document.querySelector('.cc-ib-pin .cc-p-book, .cc-ib-solo .cc-p-book') || (document.activeElement && document.activeElement.closest && document.activeElement.closest('.cc-ib-card'));
      if (sig === lastSig && listEl && listEl.childElementCount) return; // nothing changed (mount() restores a missing card)
      lastSig = sig;
      renderList();
      if (!busy) renderMain();
    } catch (e) {
      CC.warn('inbox', e);
      CC.layoutColumns().asides[0]?.classList.remove('cc-ib-owned');
    } finally {
      loading = false;
      if (again) { const f = again; again = false; refresh(f); }
    }
  };

  const mount = () => {
    if (!isMessagesPage()) return;
    const { asides } = CC.layoutColumns();
    const left = asides[0];
    if (!left) return;
    if (!left.querySelector(':scope > .cc-ib')) {
      listEl = h('div', { class: 'cc-ib' });
      left.prepend(listEl);
      lastSig = '';
      refresh(false);
    } else {
      listEl = left.querySelector(':scope > .cc-ib');
    }
    const { main } = CC.layoutColumns();
    if (main && !main.querySelector(':scope > .cc-ib-pin, :scope > .cc-ib-solo') && (requestOnly || state.entries.some((e) => e.request && e.chat && e.chat.channelId === currentChannelId())
      // Swapcard's empty page painted after our last render (Back from a chat): swap in the hint.
      || (!currentChannelId() && state.entries.length && /Welcome to messages/.test(main.textContent)))) renderMain();
    renderSideProfile(false);
  };

  // ---------- keyboard ----------
  document.addEventListener('keydown', (e) => {
    if (!isMessagesPage() || e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target;
    // Typing anywhere (any kind of editable box, also inside a shadow root) is never a shortcut.
    const typing = (el) => el instanceof Element && (el.isContentEditable || !!el.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])'));
    if (typing(t) || (e.composedPath && e.composedPath().some(typing))) {
      if (e.key === 'Escape' && t.classList.contains('cc-ib-search')) { t.blur(); }
      return;
    }
    if (CC.drawer && CC.drawer.isOpen()) return;
    const list = visibleEntries();
    const i = list.findIndex((x) => x.key === state.selectedKey);
    const cur = list[i];
    const key = e.key.toLowerCase();
    if ((key === 'j' || key === 'k') && e.repeat) return; // a held key would open, and mark read, every chat it passes
    if (key === 'j' || key === 'arrowdown') { e.preventDefault(); select(list[Math.min(list.length - 1, i + 1)] || list[0]); scrollToSelected(); }
    else if (key === 'k' || key === 'arrowup') { e.preventDefault(); select(list[Math.max(0, i - 1)] || list[0]); scrollToSelected(); }
    else if ((key === 'a' || key === 'd') && !e.repeat && !e.shiftKey && cur && cur.request && cur.request.incoming) {
      e.preventDefault();
      // The request shown when the Inbox opened was picked for you: a stray key must not answer it.
      if (autoSelected) return;
      // Not while a time picker or a dialog is open anywhere: you're busy with something else.
      // (Ones on screen: our own side panel stays in the page, hidden, after its first use.)
      if (CC.$$('.cc-p-book, [role="dialog"], [aria-modal="true"]').some((el) => el.getClientRects().length)) return;
      // Only the card on screen for the selected person.
      const card = CC.$$('.cc-ib-card').find((c) => c.dataset.ccEntry === cur.key);
      if (!card) return;
      const acts = CC.$$('[data-cc-act]', card);
      // One answer per request: once Accept or Decline is on its way, the other key does nothing.
      if (acts.length !== 2 || acts.some((b) => b.disabled) || card.dataset.ccAnswering) return;
      const act = acts.find((b) => b.dataset.ccAct === (key === 'a' ? 'accept' : 'decline'));
      // Declining can't be undone and tells the person, so D asks once: press it again to decline.
      if (key === 'd' && !(card.dataset.ccDeclineArmed && Date.now() - +card.dataset.ccDeclineArmed < 4000)) {
        card.dataset.ccDeclineArmed = String(Date.now());
        act.classList.add('cc-armed');
        const label = act.textContent;
        act.textContent = 'Press D again to decline';
        const rest = () => { if (act.classList.contains('cc-armed')) { act.classList.remove('cc-armed'); act.textContent = label; } };
        // Back to "Decline" before the click is handled, so the button never keeps the question as its name.
        act.addEventListener('click', rest, { capture: true, once: true });
        setTimeout(() => { rest(); delete card.dataset.ccDeclineArmed; }, 4000);
        return;
      }
      if (key === 'a') delete card.dataset.ccDeclineArmed;
      card.dataset.ccAnswering = '1';
      setTimeout(() => { delete card.dataset.ccAnswering; }, 5000);
      act.click();
    }
    else if (key === 'r') {
      // While a card stands in for the conversation, Swapcard's reply box underneath belongs to
      // whichever chat the address bar still names, so never focus it: R presses the card's
      // "Message …" button instead, if it has one.
      const solo = document.querySelector('.cc-ib-solo');
      const main = CC.layoutColumns().main;
      const box = !solo && main && [...main.querySelectorAll('textarea, [contenteditable="true"], input[type="text"]')].find((el) => el.offsetParent !== null);
      const start = solo && [...solo.querySelectorAll('.cc-btn')].find((b) => /^Message /.test(b.textContent));
      if (box) { e.preventDefault(); box.focus(); }
      else if (start) { e.preventDefault(); start.click(); }
    } else if (key === '/') { e.preventDefault(); document.querySelector('.cc-ib-search')?.focus(); }
  });
  const scrollToSelected = () => document.querySelector('.cc-ib-row.cc-selected')?.scrollIntoView({ block: 'nearest' });

  // requestCard is exposed for previewing the card with sample data while developing.
  CC.inbox = { refreshCounts, refresh, renderSideProfile, requestCard, state: () => state };
  CC.on('dom', () => { injectNav(); mount(); });
  let lastChannel = currentChannelId();
  CC.on('route', () => {
    refreshCounts();
    if (!isMessagesPage()) {
      requestOnly = null; lastChannel = null; autoPicked = false; autoSelected = false; state.selectedKey = null;
      // Marks we put on Swapcard's columns: React may reuse those elements for the next page.
      CC.$$('.cc-ib-owned, .cc-ib-solo-on, .cc-has-side-profile').forEach((el) => el.classList.remove('cc-ib-owned', 'cc-ib-solo-on', 'cc-has-side-profile'));
      return;
    }
    // You moved to a conversation some other way (a link, Back): show it, not the card that was selected.
    const ch = currentChannelId();
    if (requestOnly && ch && ch !== lastChannel) requestOnly = null;
    lastChannel = ch;
    if (!requestOnly) {
      const open = state.entries.find((e) => e.chat && e.chat.channelId === currentChannelId());
      if (open) { if (state.selectedKey !== open.key) autoSelected = true; state.selectedKey = open.key; }
    }
    // Opening a chat marks it read; refresh the list shortly after.
    setTimeout(() => refresh(true), 1500);
    renderList();
    renderMain();
  });
  CC.on('event-changed', () => { state.entries = []; state.agenda = []; state.people = { query: '', results: [] }; state.selectedKey = null; requestOnly = null; lastSig = ''; });
  CC.on('requests-changed', () => { refreshCounts(); setTimeout(() => refresh(true), 300); });
  CC.on('drawer-closed', () => { CC.data.invalidate('requests'); refreshCounts(); if (isMessagesPage()) refresh(true); });
  setInterval(() => { if (!document.hidden && CC.isReady && CC.route().slug) { refreshCounts(); if (isMessagesPage()) refresh(true); } }, 30000);
  CC.waitFor(() => CC.clients().main, { timeout: 30000 }).then((ok) => ok && refreshCounts());
})();
