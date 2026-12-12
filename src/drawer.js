// Side panel: clicking any person or session opens it in a side panel instead of navigating
// away. Swapcard forbids framing its own pages (CSP frame-ancestors), so we render from their
// data with their theme, and act in place: accept/decline requests, connect, book a meeting on
// a calendar of mutual free time, add/remove sessions. A Back button walks the panel's history.
(() => {
  const CC = window.CalmerCard;
  if (!CC || CC.drawer) return;
  const { h, ui } = CC;

  const PERSON_RE = /^\/event\/([^/]+)\/person\/([^/?#]+)/;
  const SESSION_RE = /^\/event\/([^/]+)\/planning\/([^/?#]+)/;
  const MEETING_RE = /^\/event\/([^/]+)\/meeting\/([^/?#]+)/;
  // A Swapcard path -> what the panel should show, or null.
  const viewFor = (path) => {
    let m = path.match(PERSON_RE);
    if (m) return { kind: 'person', id: m[2] };
    m = path.match(SESSION_RE);
    if (m) return { kind: 'session', id: m[2] };
    m = path.match(MEETING_RE);
    if (m) return { kind: 'meeting', id: m[2] };
    return null;
  };
  const pathFor = (v) => `/event/${CC.route().slug}/${{ session: 'planning', meeting: 'meeting' }[v.kind] || 'person'}/${v.id}`;
  const HIDDEN_FIELDS = /visibility in attendee data sheet/i;

  let root, body, titleEl, backBtn, fullLink, current = null, stack = [], openToken = 0;

  const build = () => {
    if (root) return;
    titleEl = h('div', { class: 'cc-drawer-title' }, 'Profile');
    backBtn = h('button', { class: 'cc-icon-btn', type: 'button', 'aria-label': 'Back', hidden: true }, '←');
    backBtn.addEventListener('click', () => { const prev = stack.pop(); if (prev) show(prev, { push: false }); });
    fullLink = h('a', { class: 'cc-btn cc-btn-ghost', href: '#', title: 'Open Swapcard’s full page for this' }, 'Full page ↗');
    fullLink.addEventListener('click', (e) => {
      // ⌘-click, Ctrl-click, Shift-click: the browser opens the real link (new tab or window).
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      if (!current) return;
      const path = pathFor(current);
      close();
      CC.allowNavigation = true;
      const router = window.next && window.next.router;
      (router ? router.push(path) : Promise.resolve(location.assign(path))).catch(() => {}).finally(() => { CC.allowNavigation = false; });
    });
    const closeBtn = h('button', { class: 'cc-icon-btn', type: 'button', 'aria-label': 'Close' }, '✕');
    closeBtn.addEventListener('click', () => close());
    body = h('div', { class: 'cc-drawer-body' });
    root = h('div', { class: 'cc-drawer', role: 'dialog', 'aria-label': 'Profile', hidden: true },
      h('div', { class: 'cc-drawer-scrim' }),
      h('aside', { class: 'cc-drawer-panel' },
        h('div', { class: 'cc-drawer-head' }, h('div', { class: 'cc-row cc-drawer-titlewrap' }, backBtn, titleEl), h('div', { class: 'cc-row' }, fullLink, closeBtn)),
        body));
    root.querySelector('.cc-drawer-scrim').addEventListener('click', () => close());
    document.body.append(root);
  };

  let opener = null;
  const close = () => {
    if (!root || root.hidden) return;
    root.hidden = true;
    current = null;
    stack = [];
    // Hand keyboard focus back to where it was before the panel opened.
    if (opener && opener.isConnected) { try { opener.focus({ preventScroll: true }); } catch {} }
    ui.hideHoverCard(); // focus opens a block's hover card; you didn't ask for that
    setTimeout(() => ui.hideHoverCard(), 400);
    opener = null;
    document.documentElement.classList.remove('cc-drawer-open');
    CC.emit('drawer-closed');
  };

  // ---------- profile rendering ----------
  // Swapcard stores social profiles as handles ("jane-doe") or sometimes full URLs.
  const SOCIAL_BASE = {
    LINKEDIN: 'https://www.linkedin.com/in/',
    TWITTER: 'https://x.com/',
    FACEBOOK: 'https://www.facebook.com/',
    INSTAGRAM: 'https://www.instagram.com/',
  };
  const linkFor = (sn) => {
    const v = String(sn.profile || '').trim();
    if (!v) return null;
    let url = null;
    if (/^https?:\/\//i.test(v)) url = v;
    else if (/^(www\.)?[a-z0-9-]+\.[a-z]{2,}\//i.test(v)) url = 'https://' + v;
    else if (SOCIAL_BASE[sn.type]) url = SOCIAL_BASE[sn.type] + encodeURIComponent(v.replace(/^@/, ''));
    if (!url) return null;
    const label = { LINKEDIN: 'LinkedIn', TWITTER: 'X / Twitter', FACEBOOK: 'Facebook', INSTAGRAM: 'Instagram' }[sn.type] || sn.type;
    return h('a', { class: 'cc-chip cc-chip-link', href: url, target: '_blank', rel: 'noopener noreferrer' }, label + ' ↗');
  };

  const fieldBlock = (f) => {
    if (HIDDEN_FIELDS.test(f.name)) return null;
    const v = f.value;
    return h('section', { class: 'cc-p-field' },
      h('div', { class: 'cc-p-label' }, f.name),
      Array.isArray(v)
        ? h('div', { class: 'cc-chips' }, v.map((x) => h('span', { class: 'cc-chip' }, x)))
        // Attendee-typed URLs only become links if they're http(s) (no javascript: etc.).
        : /Url/.test(f.type) && /^https?:\/\//i.test(String(v).trim())
          ? h('a', { href: String(v).trim(), target: '_blank', rel: 'noopener noreferrer' }, v)
          : h('div', { class: 'cc-p-text' }, v));
  };

  const statusLine = (p, req) => {
    const s = p.userInfo || {};
    if (s.isSelf) return 'This is you';
    if (req && req.incoming) return null; // the request bar says it
    if (/^CONNECTED/.test(s.connectionStatus || '')) return 'Connected';
    if (s.hasSentRequest) return 'Connection request sent';
    return null;
  };

  const requestBar = (req, onDone) => {
    const what = req.isMeeting
      ? `Meeting request${req.meeting ? ` · ${ui.day(req.meeting.start)} ${ui.range(req.meeting.start, req.meeting.end)}${req.meeting.place ? ' · ' + req.meeting.place : ''}` : ''}`
      : 'Wants to connect';
    const bar = h('div', { class: 'cc-drawer-request' },
      h('div', { class: 'cc-request-kind' }, req.incoming ? what : what + ' (you sent this, waiting)'),
      req.meeting && req.meeting.description && h('div', { class: 'cc-request-msg' }, req.meeting.description),
      req.message && req.message.trim() !== (req.meeting && req.meeting.description) && h('div', { class: 'cc-request-msg' }, '“' + req.message + '”'));
    if (req.incoming) {
      const done = (msg) => { bar.replaceChildren(h('div', { class: 'cc-request-done' }, msg)); onDone && onDone(); };
      bar.append(h('div', { class: 'cc-row' },
        ...((one) => [
          ui.button('Accept', { variant: 'primary', onClick: one(async () => { await CC.data.acceptRequest(req.id); done('Accepted ✓'); ui.toast('Accepted', 'success'); }) }),
          ui.button('Decline', { onClick: one(async () => { await CC.data.declineRequest(req.id); done('Declined'); }) })])(ui.once())));
    }
    return bar;
  };

  const connectBox = (p, actions) => {
    const note = h('textarea', { class: 'cc-fb-text cc-small-text', rows: '3', maxlength: '300', placeholder: 'Optional note (why you’d like to connect)' });
    const box = h('div', { class: 'cc-p-connect' }, note,
      h('div', { class: 'cc-row' },
        ui.button('Send connection request', {
          variant: 'primary',
          onClick: async () => {
            await CC.data.connect(p.userId, note.value.trim());
            box.replaceWith(h('div', { class: 'cc-request-done' }, 'Connection request sent ✓'));
            ui.toast('Connection request sent', 'success');
            actions.querySelector('.cc-connect-btn')?.remove();
          },
        }),
        ui.button('Cancel', { variant: 'ghost', onClick: async () => box.remove() })));
    return box;
  };

  // Renders a profile into `target` (the drawer body by default).
  // opts.hideBook: they've already proposed a meeting, so don't offer to book another.
  const renderProfile = (p, req, target = body, opts = {}) => {
    const name = [p.firstName, p.lastName].filter(Boolean).join(' ');
    if (target === body) titleEl.textContent = name;
    const links = (p.socialNetworks || []).map(linkFor).filter(Boolean);
    if (p.websiteUrl && /^https?:/i.test(p.websiteUrl)) links.push(h('a', { class: 'cc-chip cc-chip-link', href: p.websiteUrl, target: '_blank', rel: 'noopener noreferrer' }, 'Website ↗'));
    const status = statusLine(p, req);
    // Meetings you already have with them: "Meeting · Sat, Oct 17 5:00 PM", hover for your day around it.
    const meetingLines = (opts.agenda || [])
      .filter((a) => a.kind === 'meeting' && (a.personIds || []).includes(p.id) && CC.takesTime(a))
      .sort((a, b) => a.start - b.start)
      .map((m) => {
        const line = h('div', { class: 'cc-p-meeting' + (CC.meetingState(m).pending ? ' cc-p-meeting-pending' : ''), tabindex: '0' },
          `Meeting · ${ui.day(m.start)} ${ui.time(m.start)}${m.place ? ' · ' + m.place : ''}${CC.meetingState(m).pending ? ' (pending)' : ''}`);
        ui.hoverCard(line, () => ui.dayAround(m, opts.agenda, { kind: 'focus' }));
        return line;
      });
    const actions = h('div', { class: 'cc-row cc-p-actions' });
    const panelSlot = h('div', { class: 'cc-p-slot' });
    const isSelf = p.userInfo && p.userInfo.isSelf;
    const connected = p.userInfo && /^CONNECTED/.test(p.userInfo.connectionStatus || '');
    if (!isSelf && p.canMeet && !opts.hideBook) {
      actions.append(ui.button('Book a 1:1', {
        variant: 'primary',
        // A second click puts the picker away (it has no Cancel of its own until you pick a time).
        onClick: async () => {
          if (panelSlot.querySelector('.cc-p-book')) { panelSlot.replaceChildren(); return; }
          panelSlot.replaceChildren(CC.booking.panel(p, () => panelSlot.replaceChildren()));
        },
      }));
    }
    if (!isSelf && connected) {
      actions.append(ui.button('Message', { onClick: async () => message(p.id) }));
    } else if (!isSelf) {
      // Not connected, but a meeting (or a meeting request) with them comes with its own chat.
      CC.data.meetingChannel(p.id).then((channelId) => {
        if (!channelId || actions.querySelector('.cc-msg-btn')) return;
        const b = ui.button('Message', { onClick: async () => message(p.id) });
        b.classList.add('cc-msg-btn');
        const connect = actions.querySelector('.cc-connect-btn');
        connect ? actions.insertBefore(b, connect) : actions.append(b);
      }).catch((e) => CC.warn('meeting chat lookup', e));
    }
    if (!isSelf && !connected && !(p.userInfo && (p.userInfo.hasSentRequest || p.userInfo.hasReceivedRequest)) && p.userId) {
      const b = ui.button('Connect', { onClick: async () => { panelSlot.replaceChildren(connectBox(p, actions)); } });
      b.classList.add('cc-connect-btn');
      actions.append(b);
    }
    const bio = (p.biography || '').trim();
    const longFields = p.fields.filter((f) => !Array.isArray(f.value) && /LongText/.test(f.type));
    const otherFields = p.fields.filter((f) => !longFields.includes(f));
    CC.fill(target,
      req ? requestBar(req, () => {}) : null,
      h('div', { class: 'cc-p-head' },
        ui.avatar(p.photoUrl, name, 72),
        h('div', { class: 'cc-p-headtext' },
          h('div', { class: 'cc-p-name' }, name),
          (p.jobTitle || p.organization) && h('div', { class: 'cc-p-sub' }, [p.jobTitle, p.organization].filter(Boolean).join(' · ')),
          status && h('div', { class: 'cc-p-status' }, status),
          meetingLines,
          links.length > 0 && h('div', { class: 'cc-chips cc-p-links' }, links))),
      actions, // always in the page (hidden while empty): the Message button can arrive late
      panelSlot,
      bio && h('section', { class: 'cc-p-field' }, h('div', { class: 'cc-p-label' }, 'About'), h('div', { class: 'cc-p-text' }, bio)),
      longFields.map(fieldBlock),
      otherFields.map(fieldBlock));
  };

  // ---------- session rendering ----------
  const personRow = (p) => {
    const name = [p.firstName, p.lastName].filter(Boolean).join(' ');
    // A real link, so Cmd/middle-click and "Open in new tab" work; a plain click stays in the panel.
    const row = h('a', { class: 'cc-person-row', href: pathFor({ kind: 'person', id: p.id }) },
      ui.avatar(p.photoUrl, name, 32),
      h('span', { class: 'cc-person-row-text' },
        h('span', { class: 'cc-person-row-name' }, name),
        (p.jobTitle || p.organization) && h('span', { class: 'cc-person-row-sub' }, [p.jobTitle, p.organization].filter(Boolean).join(' · '))));
    row.addEventListener('click', (e) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      show({ kind: 'person', id: p.id });
    });
    return row;
  };

  const renderSession = (s) => {
    titleEl.textContent = s.title;
    const seats = s.maxSeats ? (s.remainingSeats > 0 ? `${s.remainingSeats} of ${s.maxSeats} seats left` : 'No seats left') : null;
    const toggle = ui.button(s.attending ? 'Remove from schedule' : 'Add to schedule', {
      variant: s.attending ? 'secondary' : 'primary',
      onClick: async () => {
        // A full session gives your seat away for good, so removing it asks once first.
        const full = s.attending && s.maxSeats && s.remainingSeats != null && s.remainingSeats <= 0;
        const armedFor = toggle.dataset.ccArmed ? Date.now() - +toggle.dataset.ccArmed : -1;
        if (full && armedFor >= 0 && armedFor < 600) return; // the second half of a double-click is not a yes
        if (full && !(armedFor >= 0 && armedFor < 6000)) {
          toggle.dataset.ccArmed = String(Date.now());
          toggle.classList.add('cc-armed');
          toggle.textContent = 'It’s full. Remove anyway?';
          setTimeout(() => { if (toggle.isConnected && toggle.classList.contains('cc-armed')) { toggle.classList.remove('cc-armed'); delete toggle.dataset.ccArmed; toggle.textContent = 'Remove from schedule'; } }, 6000);
          return;
        }
        toggle.classList.remove('cc-armed'); delete toggle.dataset.ccArmed;
        const now = await CC.data.toggleSession(s.id);
        // Keep the seat count in step with what you just did, so the "full" question stays right.
        if (s.remainingSeats != null && now !== s.attending) s.remainingSeats = Math.max(0, s.remainingSeats + (now ? -1 : 1));
        s.attending = now;
        toggle.textContent = now ? 'Remove from schedule' : 'Add to schedule';
        toggle.className = 'cc-btn ' + (now ? 'cc-btn-secondary' : 'cc-btn-primary');
        status.textContent = now ? 'In your schedule ✓' : '';
        ui.toast(now ? `Added “${s.title}”` : `Removed “${s.title}”`, 'success');
      },
    });
    if (!s.attending && s.maxSeats && s.remainingSeats <= 0) { toggle.disabled = true; toggle.textContent = 'Full'; }
    // Holding Enter must not answer the "it's full" question.
    toggle.addEventListener('keydown', (e) => { if (e.repeat) e.preventDefault(); });
    const status = h('div', { class: 'cc-p-status' }, s.attending ? 'In your schedule ✓' : '');
    const desc = CC.safeHtml(s.html);
    CC.fill(body,
      h('div', { class: 'cc-s-head' },
        h('div', { class: 'cc-p-name' }, s.title),
        h('div', { class: 'cc-p-sub' }, `${ui.day(s.start)} · ${ui.range(s.start, s.end)}`),
        s.place && h('div', { class: 'cc-p-sub' }, '📍 ' + s.place),
        seats && h('div', { class: 'cc-p-sub' + (s.remainingSeats > 0 ? '' : ' cc-danger') }, seats),
        status,
        s.tags.length > 0 && h('div', { class: 'cc-chips cc-p-links' }, s.tags.map((t) => h('span', { class: 'cc-chip' }, t)))),
      h('div', { class: 'cc-row cc-p-actions' },
        (s.canBookmark || s.attending || s.maxSeats) ? toggle : null,
        !s.attending && CC.calendar && (CC.calendar.isHidden(s)
          ? ui.button('Unhide', { variant: 'ghost', onClick: async () => { CC.calendar.unhideSession(s); close(); } })
          : ui.button('Not for me', { variant: 'ghost', title: 'Hide this session from your calendar', onClick: async () => { CC.calendar.hideSession(s); close(); } }))),
      desc && h('section', { class: 'cc-p-field' }, h('div', { class: 'cc-p-label' }, 'About'), h('div', { class: 'cc-p-text cc-s-desc', html: desc })),
      s.speakers.length > 0 && h('section', { class: 'cc-p-field' },
        h('div', { class: 'cc-p-label' }, s.speakers.length > 1 ? 'Speakers' : 'Speaker'),
        h('div', { class: 'cc-person-list' }, s.speakers.map(personRow))),
      h('section', { class: 'cc-p-field' },
        h('div', { class: 'cc-p-label' }, `Registered (${s.attendeeCount})`),
        s.attendees.length
          ? h('div', { class: 'cc-person-list' }, s.attendees.map(personRow))
          : h('div', { class: 'cc-muted cc-small' }, 'Nobody yet.')));
  };

  // ---------- meeting rendering ----------
  // Top: the meeting and what you can do about it (depends on its state). Then the latest message
  // with a link to the conversation, then their profile. The calendar behind is your day context.
  const confirmButton = (label, confirmLabel, fn, variant = 'secondary') => {
    let armed = false, armedAt = 0;
    const b = ui.button(label, {
      variant,
      onClick: async () => {
        // The second half of a double-click is not a confirmation.
        if (armed && Date.now() - armedAt < 600) return;
        if (!armed) { armed = true; armedAt = Date.now(); b.textContent = confirmLabel; setTimeout(() => { if (armed && b.isConnected) { armed = false; b.textContent = label; } }, 4000); return; }
        await fn();
      },
    });
    return b;
  };

  const renderMeeting = async (m, ctx) => {
    const other = m.others[0] || {};
    const first = other.firstName || 'them';
    const name = [other.firstName, other.lastName].filter(Boolean).join(' ');
    titleEl.textContent = m.others.length > 1 ? 'Meeting' : `Meeting with ${name}`;
    const { pending, gone, incoming } = CC.meetingState(m, CC.now());
    const req = (ctx.reqs || []).find((r) => r.meeting && r.meeting.id === m.id);
    // What taking yourself out means here, by the same rule the calendar's ✕ uses.
    const plan = CC.dropPlan(m, !!req, CC.now());
    const drop = async () => { await CC.data.dropMeeting(plan, m, req); ui.toast(plan.done); reopen(); };
    const dropButton = () => confirmButton(plan.label, `Click again to ${plan.verb}`, drop);
    const status = h('div', { class: 'cc-mt-status' });
    const actions = h('div', { class: 'cc-row' });
    const pickSlot = h('div', { class: 'cc-p-slot' });
    // Refresh the panel after an action, unless you closed it or moved on in the meantime.
    const reopen = () => { if (root && !root.hidden && current && current.kind === 'meeting' && current.id === m.id) show({ kind: 'meeting', id: m.id }, { push: false }); };
    if (gone) {
      status.textContent = 'This meeting was cancelled or declined.';
    } else if (incoming) {
      status.textContent = `${first} wants to meet`;
      const one = ui.once();
      actions.append(
        ui.button('Accept', { variant: 'primary', onClick: one(async () => { req ? await CC.data.acceptRequest(req.id) : await CC.data.setParticipation(m.myParticipantId, 'GOING'); ui.toast('Accepted', 'success'); reopen(); }) }),
        ui.button('Decline', { onClick: one(drop) }));
    } else if (pending) {
      status.textContent = `Waiting for ${first} to accept`;
      actions.append(dropButton());
    } else {
      status.textContent = 'Confirmed ✓';
      actions.append(
        ui.button('Reschedule', {
          onClick: async () => {
            // The picker checks one person's free time, and a move moves everyone.
            if (m.others.length > 1) { ui.toast('A group meeting can’t be moved from here. Use “Full page ↗”.'); return; }
            pickSlot.replaceChildren(CC.booking.panel({ id: other.id, firstName: first }, () => pickSlot.replaceChildren(), {
              sendLabel: 'Move meeting here',
              onSend: async (slot, placeId, message) => { await CC.data.rescheduleMeeting({ meetingId: m.id, slotId: slot.id, placeId, description: message || m.description || '' }); ui.toast('Meeting moved', 'success'); setTimeout(reopen, 800); },
            }));
          },
        }),
        dropButton());
    }
    const chat = (ctx.chats || []).find((c) => c.personId === other.id && !c.isGroup);
    const openChat = chat && h('a', { class: 'cc-mt-open', href: `/event/${CC.route().slug}/messages/channel/${chat.channelId}?chatUserId=${encodeURIComponent((ctx.me || {}).userId || '')}` }, 'Open conversation →');
    if (openChat) openChat.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey) return;
      e.preventDefault();
      const href = openChat.getAttribute('href');
      close();
      const router = window.next && window.next.router;
      router ? router.push(href) : location.assign(href);
    });
    const profileBox = h('div', { class: 'cc-mt-profile' });
    CC.fill(body,
      h('div', { class: 'cc-mt-card' + (incoming ? ' cc-mt-incoming' : pending ? ' cc-mt-pending' : gone ? ' cc-mt-gone' : '') },
        status,
        h('div', { class: 'cc-mt-when' }, `${ui.day(m.start)} · ${ui.range(m.start, m.end)}`),
        m.place && h('div', { class: 'cc-mt-where' }, '📍 ' + m.place),
        m.description && h('div', { class: 'cc-request-msg' }, m.description),
        actions.children.length ? actions : null,
        pickSlot),
      h('section', { class: 'cc-p-field cc-mt-chat' },
        h('div', { class: 'cc-p-label' }, 'Messages'),
        chat && chat.last
          ? h('div', { class: 'cc-mt-last' }, (chat.last.fromMe ? 'You: ' : `${first}: `) + chat.last.text.replace(/\s+/g, ' ').slice(0, 200))
          : h('div', { class: 'cc-muted cc-small' }, 'No messages yet.'),
        openChat),
      profileBox);
    if (other.id) {
      try {
        const p = await CC.data.person(other.id);
        if (current && current.kind === 'meeting' && current.id === m.id) renderProfile(p, null, profileBox, { agenda: (ctx.agenda || []).filter((a) => a.id !== m.id), hideBook: incoming });
      } catch (e) { CC.warn('meeting profile', e); }
    }
  };

  // ---------- showing a view, with history ----------
  const skeleton = () => h('div', { class: 'cc-p-loading' }, h('div', { class: 'cc-skel cc-skel-avatar' }), h('div', { class: 'cc-skel' }), h('div', { class: 'cc-skel cc-skel-short' }));

  // view: { kind: 'person' | 'session', id, request? }. push: keep the current view for Back.
  const show = async (view, { push = true } = {}) => {
    build();
    const wasOpen = !root.hidden;
    if (push && wasOpen && current && !(current.kind === view.kind && current.id === view.id)) stack.push(current);
    if (!wasOpen) stack = [];
    current = view;
    fullLink.href = pathFor(view); // a real address, so "Open in new tab" lands on this page
    backBtn.hidden = !stack.length;
    const token = ++openToken;
    titleEl.textContent = 'Loading…';
    body.replaceChildren(skeleton());
    root.hidden = false;
    document.documentElement.classList.add('cc-drawer-open');
    // It's a dialog: move keyboard focus into it, so Tab reaches its buttons and not the page behind.
    if (!wasOpen) {
      opener = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
      const panel = root.querySelector('.cc-drawer-panel');
      panel.tabIndex = -1;
      try { panel.focus({ preventScroll: true }); } catch {}
    }
    try {
      if (view.kind === 'session') {
        const s = await CC.data.session(view.id);
        if (token !== openToken) return;
        renderSession(s);
      } else if (view.kind === 'meeting') {
        CC.data.invalidate('agenda:'); CC.data.invalidate('requests'); CC.data.invalidate('chats');
        const [m, reqs, chats, agenda, ev] = await Promise.all([
          CC.data.meeting(view.id), CC.data.requests().catch(() => []), CC.data.chats().catch(() => []),
          CC.data.agenda().catch(() => []), CC.data.event()]);
        if (token !== openToken) return;
        await renderMeeting(m, { reqs, chats, agenda, me: ev.me });
      } else {
        const [p, reqs, agenda] = await Promise.all([CC.data.person(view.id), view.request ? Promise.resolve(null) : CC.data.requests().catch(() => []), CC.data.agenda().catch(() => [])]);
        if (token !== openToken) return;
        renderProfile(p, view.request || (reqs || []).find((r) => r.personId === view.id) || null, body, { agenda });
      }
      body.scrollTop = 0;
    } catch (e) {
      if (token !== openToken) return;
      CC.warn('drawer', e);
      titleEl.textContent = { session: 'Session', meeting: 'Meeting' }[view.kind] || 'Profile';
      body.replaceChildren(h('div', { class: 'cc-empty' }, 'Couldn’t load this. Use “Full page” instead.'));
    }
  };
  const open = (personId, { request } = {}) => show({ kind: 'person', id: personId, request });
  const openSession = (id) => show({ kind: 'session', id });

  // ---------- intercept navigation to people and sessions ----------
  document.addEventListener('click', (e) => {
    // Not running (still starting, or Swapcard changed under us): links must go where they point.
    if (!CC.isReady) return;
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest && e.target.closest('a[href]');
    if (!a || a.closest('.cc-drawer')) return;
    // Let Swapcard's own buttons inside a row (Connect, Message…) work normally.
    if (e.target.closest('button') && a.contains(e.target.closest('button'))) return;
    let url;
    try { url = new URL(a.href, location.href); } catch { return; }
    const view = url.origin === location.origin && viewFor(url.pathname);
    // Links into another event open normally (our panel loads data for the current event).
    if (!view || url.pathname.split('/')[2] !== CC.route().slug) return;
    // A link that carries an intent (Swapcard's "Message" opens the chat on the profile) is Swapcard's.
    if (url.searchParams.has('openConnection')) return;
    e.preventDefault();
    e.stopPropagation();
    ui.hideHoverCard();
    show(view);
  }, true);

  CC.onEscape(60, () => { if (!root || root.hidden) return false; close(); return true; });

  // Browser Back/Forward moves the page underneath. The panel belongs to the page you were on, so
  // close it instead of leaving it open over a different page.
  window.addEventListener('popstate', () => { if (root && !root.hidden) close(); });

  // Some lists navigate with router.push instead of <a>; catch those too.
  const patchRouter = () => {
    const router = window.next && window.next.router;
    if (!router || router.__ccPatched) return !!router;
    const orig = router.push.bind(router);
    router.push = (url, as, opts) => {
      const target = typeof as === 'string' ? as : typeof url === 'string' ? url : (url && url.pathname) || '';
      let path = target;
      try { path = new URL(target, location.href).pathname; } catch {}
      const view = CC.isReady && viewFor(path);
      // Swapcard's "Message" button goes to the profile with ?openConnection=true to open a chat
      // there; navigations that carry an intent like that are Swapcard's, so let them through.
      let intent = false;
      try { intent = new URL(target, location.href).searchParams.has('openConnection'); } catch {}
      if (view && !intent && !CC.allowNavigation && path.split('/')[2] === CC.route().slug) {
        show(view);
        return Promise.resolve(true);
      }
      return orig(url, as, opts);
    };
    router.__ccPatched = true;
    return true;
  };
  CC.waitFor(patchRouter, { timeout: 30000, every: 250 });

  // Render a profile into any element (used by the inbox's right column).
  // withRequest: false when the page already shows the request (the inbox pins its own card).
  const renderInto = async (el, personId, { withRequest = true, hideBook = false } = {}) => {
    el.dataset.ccPerson = personId;
    CC.fill(el, h('div', { class: 'cc-p-loading' }, h('div', { class: 'cc-skel cc-skel-avatar' }), h('div', { class: 'cc-skel' }), h('div', { class: 'cc-skel cc-skel-short' })));
    try {
      const [p, reqs, agenda] = await Promise.all([CC.data.person(personId), CC.data.requests().catch(() => []), CC.data.agenda().catch(() => [])]);
      if (el.dataset.ccPerson !== personId) return;
      renderProfile(p, withRequest ? (reqs || []).find((r) => r.personId === personId) || null : null, el, { hideBook, agenda });
    } catch (e) {
      CC.warn('profile', e);
      CC.fill(el, h('div', { class: 'cc-empty' }, 'Couldn’t load this profile.'));
    }
  };

  // Open Swapcard's own chat with a person, in the Inbox. Works before any message exists.
  // A connection: the direct chat Swapcard's Message button would open on their profile page
  // (?openConnection=true), fetched here so you land in the conversation in one click. Not
  // connected but sharing a meeting or meeting request: that meeting's chat. If neither can be
  // found, fall back to the profile page, as Swapcard does.
  const message = async (personId) => {
    close();
    const slug = CC.route().slug;
    let url = `/event/${slug}/person/${personId}?openConnection=true`;
    try {
      const p = await CC.data.person(personId);
      const connected = p && p.userInfo && /^CONNECTED/.test(p.userInfo.connectionStatus || '');
      const channelId = connected
        ? await CC.data.directChannel(personId).catch((e) => { CC.warn('direct chat', e); return null; })
        : await CC.data.meetingChannel(personId);
      if (channelId) {
        const ev = await CC.data.event();
        url = `/event/${slug}/messages/channel/${channelId}?chatUserId=${encodeURIComponent((ev && ev.me && ev.me.userId) || '')}`;
      }
    } catch (e) { CC.warn('message target', e); }
    const router = window.next && window.next.router;
    router ? router.push(url) : location.assign(url);
  };

  CC.drawer = { open, openPerson: open, openSession, show, close, renderInto, message, isOpen: () => !!root && !root.hidden };
})();
