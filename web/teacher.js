import qrcode from '/vendor/qrcode.js';
import { el, request, toast, diff, Workspace, Preview, makeDock, fontButtons, wrapButton, downloadZip, pickZip, Chat } from '/common.js';

export function startTeacher(socket, roomId, key) {
  let room = { live: null, lessons: [], blockCopy: false };
  let openId = localStorage.getItem(`tc:${roomId}:open`);
  let loaded = false;
  let sent = new Map(); // path -> {text, v}: what the server has
  let roster = [];
  let urls = [];
  let peekId = null;
  let chatWith = 'all';
  const messages = [];
  const unread = new Map(); // student id -> messages you haven't seen

  // ---------- sync ----------
  let flushTimer = null;
  let queue = Promise.resolve();
  const scheduleFlush = () => (flushTimer ??= setTimeout(flush, 80));

  // Flushes run one at a time, so awaiting flush() means everything typed so far was sent.
  function flush() {
    clearTimeout(flushTimer);
    flushTimer = null;
    return (queue = queue.then(sendChanges).catch((err) => {
      toast(`Not synced: ${err.message}`);
      setTimeout(scheduleFlush, 2000);
    }));
  }

  async function sendChanges() {
    if (!socket.connected || !loaded) return;
    const lessonId = openId;
    const state = sent;
    for (const [path, text] of Object.entries(code.files())) {
      const known = state.get(path);
      const change = known && diff(known.text, text);
      if (!change) continue;
      let res = await request(socket, 't:edit', { lessonId, path, ...change, v: known.v });
      if (res.resync) res = await request(socket, 't:file', { lessonId, path, text });
      state.set(path, { text, v: res.v });
    }
  }

  const unsent = () => Object.entries(code.files()).filter(([p, t]) => sent.has(p) && sent.get(p).text !== t);

  async function openLesson(id, { keepUnsent = false } = {}) {
    if (!keepUnsent) await flush();
    const offline = keepUnsent && id === openId ? unsent() : [];
    const lesson = await request(socket, 'lesson:get', { id });
    const switching = id !== openId || !loaded;
    openId = id;
    localStorage.setItem(`tc:${roomId}:open`, id);
    sent = new Map(Object.entries(lesson.files).map(([p, f]) => [p, { ...f }]));
    const texts = Object.fromEntries(Object.entries(lesson.files).map(([p, f]) => [p, f.text]));
    // Anything typed while disconnected wins over the server's copy.
    for (const [path, text] of offline) if (sent.has(path)) texts[path] = text;
    code.setFiles(texts);
    loaded = true;
    if (offline.length) scheduleFlush();
    if (switching) preview.run();
    sendCursor();
    if (id === room.live) socket.emit('t:view', { lessonId: id, path: code.active });
    render();
  }

  // ---------- panes ----------
  let cursorTimer = null;
  function sendCursor() {
    cursorTimer ??= setTimeout(async () => {
      cursorTimer = null;
      const lessonId = openId;
      await flush(); // positions must refer to text the students already have
      if (lessonId === openId && socket.connected && code.active) socket.emit('t:cursor', { lessonId, path: code.active, ranges: code.ranges() });
    }, 60);
  }

  const code = new Workspace({
    onCursor: () => loaded && sendCursor(),
    onChange: () => { scheduleFlush(); preview.schedule(); },
    onSelect: (path) => socket.emit('t:view', { lessonId: openId, path }),
    onAdd: async (path) => {
      try {
        const res = await request(socket, 't:file', { lessonId: openId, path, text: '' });
        sent.set(path, { text: '', v: res.v });
        code.setText(path, '');
        code.show(path);
        socket.emit('t:view', { lessonId: openId, path });
      } catch (err) { toast(err.message); }
    },
    onDelete: async (path) => {
      try {
        await request(socket, 't:delete', { lessonId: openId, path });
        sent.delete(path);
        code.removeFile(path);
        preview.schedule();
      } catch (err) { toast(err.message); }
    },
  });
  const preview = new Preview(() => code.files(), {
    // Students re-run once our latest edits have reached the server.
    onRun: async () => {
      const lessonId = openId;
      await flush();
      setTimeout(() => socket.emit('t:run', { lessonId }), 100);
    },
  });

  // The page's <title> names the preview tab.
  preview.onTitle = (t) => dock.api.getPanel('preview')?.api.setTitle(t ? t.slice(0, 30) : 'My preview');

  const lessonsEl = el('div', { class: 'list' });
  const studentsEl = el('div', { class: 'list' });
  const chat = new Chat((text) => socket.emit('chat', { to: chatWith, text }, (r) => r?.error && toast(r.error)));

  const notice = el('div', { class: 'notice', hidden: true });
  chat.header.after(notice);
  let lastMark = '';
  let markTimer = null;
  function sendMark() {
    clearTimeout(markTimer);
    markTimer = setTimeout(() => {
      if (!peekId || !peekLesson || !peekCode.active) return;
      const ranges = peekCode.ranges().filter(([a, h]) => a !== h); // only real selections
      const mark = { lessonId: peekLesson, path: peekCode.active, ranges };
      const key = ranges.length ? JSON.stringify(mark) : '';
      if (key === lastMark) return;
      lastMark = key;
      socket.emit('t:mark', mark);
    }, 120);
  }
  const peekCode = new Workspace({ readOnly: true, onCursor: sendMark });
  const peekPreview = new Preview(() => peekCode.files());
  const resetButton = el('button', { onclick: () => {
    if (!peekId || !peekLesson) return;
    if (confirm(`Replace ${nameOf(peekId)}’s code with the starter code? Their current code will be lost.`)) socket.emit('t:reset', { clientId: peekId, lessonId: peekLesson });
  } }, 'Reset to starter');
  const peekText = el('span');
  const peekBanner = el('div', { class: 'peek-banner' }, peekText, ' ', resetButton);
  const peekEl = el('div', { class: 'peek' }, peekBanner, el('div', {}, peekCode.el), el('div', {}, peekPreview.el), el('div', {}, peekPreview.consoleEl));
  let peekLesson = null;

  const dock = makeDock(document.getElementById('dock'), [
    { id: 'code', title: 'My code', element: code.el },
    { id: 'preview', title: 'My preview', element: preview.el, position: { referencePanel: 'code', direction: 'right' }, width: Math.round(innerWidth * 0.32), sizeLast: true },
    { id: 'console', title: 'Console', element: preview.consoleEl, position: { referencePanel: 'preview', direction: 'below' }, height: 180 },
    { id: 'lessons', title: 'Lessons', element: lessonsEl, position: { referencePanel: 'code', direction: 'left' }, width: 230 },
    { id: 'students', title: 'Students', element: studentsEl, position: { direction: 'right' }, width: 240 },
    { id: 'chat', title: 'Chat', element: chat.el, position: { referencePanel: 'students', direction: 'below' } },
  ], `tc:${roomId}:layout:teacher`);

  // ---------- show / hide side panes ----------
  const SIDE = ['lessons', 'students', 'chat'];
  const unreadTotal = () => [...unread.values()].reduce((a, b) => a + b, 0);
  // Messages are seen once the chat is on screen showing that student (or everyone).
  function markSeen() {
    if (!dock.isShown('chat')) return;
    if (chatWith === 'all') unread.clear();
    else unread.delete(chatWith);
  }
  function chatTo(id) {
    chatWith = id;
    markSeen();
    render();
  }
  const toggles = SIDE.map((id) => el('button', { onclick: () => showPane(id, !dock.isShown(id)) }));
  function showPane(id, shown) {
    dock.setShown(id, shown, SIDE);
    markSeen();
    render();
  }
  function renderToggles() {
    const hands = roster.filter((s) => s.hand).length;
    const notes = { lessons: '', students: hands ? ` ✋${hands}` : '', chat: unread.size ? ` (${unreadTotal()} new)` : '' };
    SIDE.forEach((id, i) => {
      const shown = dock.isShown(id);
      toggles[i].textContent = id[0].toUpperCase() + id.slice(1) + notes[id];
      toggles[i].className = `toggle${shown ? ' on' : ''}${notes[id] && (id === 'chat' || !shown) ? ' alert' : ''}`;
      toggles[i].title = `${shown ? 'Hide' : 'Show'} ${id}`;
      toggles[i].setAttribute('aria-pressed', shown);
    });
  }

  function openPeek(clientId) {
    peekId = clientId;
    peekLesson = null;
    lastMark = '';
    peekCode.setFiles({ 'index.html': '<!-- waiting for their code… -->' });
    peekPreview.holder.replaceChildren();
    peekPreview.log.replaceChildren();
    const title = `Peek: ${nameOf(clientId)}`;
    peekText.textContent = `👁 Viewing ${nameOf(clientId)}’s work (read-only)`;
    dock.elements.set('peek', peekEl);
    const existing = dock.api.getPanel('peek');
    if (existing) {
      existing.api.setTitle(title);
      existing.api.setActive();
    } else {
      dock.api.addPanel({ id: 'peek', component: 'peek', tabComponent: 'peek', title, position: { referencePanel: dock.api.getPanel('code') ? 'code' : undefined, direction: 'within' } });
    }
    socket.emit('t:peek', { clientId });
    render();
  }
  dock.api.onDidRemovePanel((p) => {
    if (p.id !== 'peek') return;
    peekId = null;
    socket.emit('t:peek', { clientId: null });
    render();
  });

  socket.on('peek:files', ({ clientId, lessonId, files }) => {
    if (clientId !== peekId) return;
    if (lessonId !== peekLesson) {
      peekLesson = lessonId;
      peekCode.setFiles(files);
      const lesson = room.lessons.find((l) => l.id === lessonId);
      dock.api.getPanel('peek')?.api.setTitle(`Peek: ${nameOf(clientId)} – ${lesson?.name ?? ''}`);
    } else {
      for (const path of [...peekCode.states.keys()]) if (!Object.hasOwn(files, path)) peekCode.removeFile(path);
      for (const [path, text] of Object.entries(files)) peekCode.setText(path, text);
    }
    peekPreview.schedule();
  });

  const nameOf = (id) => roster.find((s) => s.clientId === id)?.name ?? messages.find((m) => m.from === id)?.name ?? 'student';

  // ---------- lessons, students, chat ----------
  const lessonAction = async (action, extra = {}) => {
    try {
      await flush();
      return await request(socket, 't:lesson', { action, ...extra });
    } catch (err) { toast(err.message); }
  };

  let menu = null;
  const closeMenu = () => { menu?.remove(); menu = null; };
  addEventListener('pointerdown', (e) => { if (menu && !menu.contains(e.target)) closeMenu(); }, true);
  addEventListener('keydown', (e) => e.key === 'Escape' && closeMenu());

  function renderLessons() {
    lessonsEl.replaceChildren(
      el('div', { class: 'bar' },
        el('button', { onclick: async () => {
          const name = prompt('Name of the new lesson:');
          if (!name) return;
          const res = await lessonAction('create', { name });
          if (res?.id) openLesson(res.id);
        } }, '+ New'),
        el('button', { onclick: () => pickZip(async (files, name) => {
          const res = await lessonAction('import', { files, name });
          if (res?.id) openLesson(res.id);
        }) }, 'Import zip')),
      ...room.lessons.map((l) => {
        const live = l.id === room.live;
        return el('div', { class: `row lesson${l.id === openId ? ' on' : ''}`, oncontextmenu: (e) => { e.preventDefault(); lessonMenu(l, e.clientX, e.clientY); } },
          el('button', { class: 'name', title: l.name, onclick: () => openLesson(l.id) }, l.name),
          live
            ? el('span', { class: 'live' }, 'LIVE')
            : el('button', { class: 'go', title: 'Show this lesson to students', onclick: () => goLive(l.id) }, 'Go live'),
          live ? null : el('span', { class: 'muted eye', title: l.shown ? 'Students can reopen this lesson' : 'Hidden from students' }, l.shown ? '●' : '○'),
          el('button', { class: 'more', title: 'Lesson actions', onclick: (e) => { const r = e.target.getBoundingClientRect(); lessonMenu(l, r.left, r.bottom); } }, '⋯'));
      }));
  }

  async function goLive(id) {
    if (id !== openId) await openLesson(id);
    await lessonAction('live', { id });
    socket.emit('t:view', { lessonId: id, path: code.active });
    sendCursor();
  }

  function lessonMenu(l, x, y) {
    const live = l.id === room.live;
    const item = (label, fn, cls = '') => el('button', { class: cls, onclick: () => { closeMenu(); fn(); } }, label);
    // Starter and export read the editor, so open that lesson first.
    const opened = (fn) => async () => { if (l.id !== openId) await openLesson(l.id); fn(); };
    closeMenu();
    menu = el('div', { class: 'menu' },
      item('Rename…', () => { const name = prompt('Lesson name:', l.name); if (name) lessonAction('rename', { id: l.id, name }); }),
      item('Duplicate', () => lessonAction('duplicate', { id: l.id })),
      item('Set current code as starter', opened(async () => {
        if (!confirm(`Give students the current code of "${l.name}" as their starting point?`)) return;
        await lessonAction('starter', { id: l.id });
        toast('Starter code saved');
      })),
      item('Set default code as starter', () => {
        if (!confirm(`Give students the default blank page as the starting point of "${l.name}"?`)) return;
        lessonAction('starter-default', { id: l.id }).then(() => toast('Starter code set to default'));
      }),
      item('Export zip', opened(() => downloadZip(l.name, code.files()))),
      l.shown && !live ? item('Hide from students', () => lessonAction('hide', { id: l.id })) : null,
      live ? null : item('Delete…', () => confirm(`Delete "${l.name}" for good?`) && lessonAction('delete', { id: l.id }), 'danger'));
    document.body.append(menu);
    menu.style.left = `${Math.max(4, Math.min(x, innerWidth - menu.offsetWidth - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(y, innerHeight - menu.offsetHeight - 4))}px`;
  }

  function renderStudents() {
    studentsEl.replaceChildren(
      el('div', { class: 'bar' }, `${roster.length} connected`),
      ...roster.map((s) =>
        el('div', { class: `row${s.clientId === peekId ? ' peeked' : ''}` },
          el('button', { class: 'name', title: 'Peek at their work', onclick: () => openPeek(s.clientId) }, s.clientId === peekId ? `👁 ${s.name}` : s.name),
          s.hand ? el('button', { title: 'Lower hand', onclick: () => socket.emit('t:lower', { clientId: s.clientId }) }, '✋') : null,
          el('button', { title: 'Chat', onclick: () => { chatWith = s.clientId; showPane('chat', true); chat.input.focus(); } }, unread.has(s.clientId) ? '💬 new' : '💬'),
          el('button', { title: 'Disconnect', onclick: () => confirm(`Disconnect ${s.name}?`) && socket.emit('t:kick', { clientId: s.clientId }) }, '×'))));
  }

  function renderChat() {
    const select = el('select', { onchange: () => chatTo(select.value) },
      el('option', { value: 'all' }, 'Everyone'),
      ...roster.map((s) => el('option', { value: s.clientId }, s.name)));
    if (chatWith !== 'all' && !roster.some((s) => s.clientId === chatWith))
      select.append(el('option', { value: chatWith }, `${nameOf(chatWith)} (offline)`));
    select.value = chatWith;
    chat.header.replaceChildren('To: ', select);
    notice.replaceChildren(
      unread.size ? 'New from:' : '',
      ...[...unread].map(([id, n]) => el('button', { title: 'Open this chat', onclick: () => { chatTo(id); chat.input.focus(); } }, `${nameOf(id)} (${n})`)));
    notice.hidden = !unread.size;
    chat.list.replaceChildren(
      ...messages
        .filter((m) => chatWith === 'all' || m.from === chatWith || m.to === chatWith || m.to === 'all')
        .map((m) => chat.line(m.from === 'teacher' ? (m.to === 'all' ? 'You → everyone' : `You → ${nameOf(m.to)}`) : m.name, m.text, m.from === 'teacher')));
    chat.list.scrollTop = chat.list.scrollHeight;
  }

  // ---------- header, footer, join popup ----------
  const status = el('span', { class: 'status' }, 'connecting…');
  const blockBox = el('input', { type: 'checkbox', onchange: () => socket.emit('t:settings', { blockCopy: blockBox.checked }) });
  const title = el('strong', {});
  let beforeDefault = null;
  const defaultButton = el('button', { title: 'Edit the code that new lessons start from', onclick: () => {
    if (openId === 'default') openLesson(room.lessons.some((l) => l.id === beforeDefault) ? beforeDefault : room.live);
    else { beforeDefault = openId; openLesson('default'); }
  } });
  document.getElementById('top').append(
    title, status, el('span', { class: 'grow' }),
    el('span', { class: 'toggles' }, 'Panels:', ...toggles),
    defaultButton,
    el('label', {}, blockBox, ' Block copying my code'),
    fontButtons(),
    wrapButton(),
    el('button', { onclick: () => dock.reset() }, 'Reset layout'),
    el('button', { class: 'primary', onclick: () => showJoin() }, 'Show join link'));

  let chosen = 0;
  let popup = null;
  function showJoin() {
    popup?.remove();
    chosen = Math.min(chosen, urls.length - 1);
    const url = urls[chosen] ?? '';
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    const img = el('img', { src: qr.createDataURL(8, 16), alt: 'QR code for the join link' });
    popup = el('div', { class: 'overlay', onclick: (e) => e.target === popup && popup.remove() },
      el('div', { class: 'card' },
        el('div', { class: 'bigurl' }, url), img,
        el('div', {}, ...urls.map((u, i) => el('button', { class: i === chosen ? 'primary' : '', onclick: () => { chosen = i; showJoin(); } }, new URL(u).hostname))),
        el('div', {},
          el('button', { onclick: () => navigator.clipboard?.writeText(url).then(() => toast('Copied')) }, 'Copy link'),
          el('button', { onclick: () => popup.remove() }, 'Close'))));
    document.body.append(popup);
  }
  addEventListener('keydown', (e) => e.key === 'Escape' && popup?.remove());
  const foot = document.getElementById('foot');
  const renderFoot = () => foot.replaceChildren('Students join at ', el('button', { class: 'link', onclick: showJoin }, urls[chosen] ?? urls[0] ?? '…'));

  function render() {
    const lesson = room.lessons.find((l) => l.id === openId);
    defaultButton.classList.toggle('primary', openId === 'default');
    defaultButton.textContent = openId === 'default' ? '← Back to lessons' : 'Edit default code';
    title.textContent = openId === 'default' ? 'Default code – the template for new lessons and “Set default code as starter”' : lesson ? `${lesson.name}${openId === room.live ? ' (live)' : ' (students are on another lesson)'}` : '';
    blockBox.checked = room.blockCopy;
    renderLessons();
    renderStudents();
    renderChat();
    renderToggles();
  }

  // ---------- socket ----------
  socket.on('connect', async () => {
    try {
      const res = await request(socket, 'join', { roomId, teacherKey: key });
      room = res;
      urls = res.urls;
      const id = res.lessons.some((l) => l.id === openId) ? openId : res.live;
      await openLesson(id, { keepUnsent: loaded });
      if (peekId) socket.emit('t:peek', { clientId: peekId });
      status.textContent = '';
      renderFoot();
    } catch (err) {
      status.textContent = err.message;
      if (err.message === 'Wrong teacher key') localStorage.removeItem(`tc:${roomId}:teacherKey`);
    }
  });
  socket.on('disconnect', () => (status.textContent = 'disconnected – reconnecting…'));
  socket.on('room', (next) => {
    room = next;
    if (loaded && openId !== 'default' && !room.lessons.some((l) => l.id === openId)) openLesson(room.live);
    else render();
  });
  socket.on('roster', (list) => { roster = list; renderStudents(); renderChat(); renderToggles(); });
  socket.on('urls', (list) => { urls = list; renderFoot(); if (popup?.isConnected) showJoin(); });
  socket.on('chat', (m) => {
    messages.push(m);
    const seen = dock.isShown('chat') && (chatWith === 'all' || chatWith === m.from);
    if (m.from !== 'teacher' && !seen) {
      unread.set(m.from, (unread.get(m.from) ?? 0) + 1);
      toast(`${m.name}: ${m.text.slice(0, 80)}`);
    }
    renderStudents();
    renderChat();
    renderToggles();
  });
  // Changes made in another teacher tab.
  const remote = (lessonId, path, text, v) => {
    if (lessonId !== openId) return;
    sent.set(path, { text, v });
    code.setText(path, text);
    preview.schedule();
  };
  socket.on('edit', ({ lessonId, path, from, to, insert, v }) => {
    const known = sent.get(path);
    if (lessonId === openId && known) remote(lessonId, path, known.text.slice(0, from) + insert + known.text.slice(to), v);
  });
  socket.on('file', ({ lessonId, path, text, v }) => remote(lessonId, path, text, v));
  socket.on('file:removed', ({ lessonId, path }) => {
    if (lessonId === openId) { sent.delete(path); code.removeFile(path); }
  });

  addEventListener('beforeunload', (e) => { if (unsent().length) e.preventDefault(); });
}
