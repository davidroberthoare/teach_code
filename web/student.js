import { el, request, toast, Workspace, Preview, makeDock, fontButtons, wrapButton, downloadZip, pickZip, Chat } from '/common.js';

const read = (key, fallback) => {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
};

/** Lab computers are shared, so each person on this browser gets their own saved work. */
function chooseProfile(roomId) {
  const listKey = `tc:${roomId}:profiles`;
  const profiles = read(listKey, []);
  const current = sessionStorage.getItem(`tc:${roomId}:me`);
  const known = profiles.find((p) => p.id === current);
  if (known) return Promise.resolve(known);
  return new Promise((resolve) => {
    const done = (profile) => {
      sessionStorage.setItem(`tc:${roomId}:me`, profile.id);
      overlay.remove();
      resolve(profile);
    };
    const input = el('input', { type: 'text', placeholder: 'First name (optional)', maxLength: 30 });
    const overlay = el('div', { class: 'overlay' },
      el('div', { class: 'card' },
        el('h2', {}, 'Join the class'),
        profiles.length ? el('p', {}, 'Continue with work saved on this computer:') : null,
        el('div', {}, ...profiles.map((p) => el('button', { onclick: () => done(p) }, p.name))),
        profiles.length ? el('p', {}, 'Or start as someone new:') : null,
        el('form', {
          onsubmit: (e) => {
            e.preventDefault();
            const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
            const profile = { id, name: input.value.trim() || `Student ${id.slice(0, 4)}` };
            localStorage.setItem(listKey, JSON.stringify([...read(listKey, []), profile]));
            done(profile);
          },
        }, input, el('button', { class: 'primary' }, 'Join'))));
    document.body.append(overlay);
    input.focus();
  });
}

export async function startStudent(socket, roomId) {
  socket.disconnect();
  const me = await chooseProfile(roomId);

  let room = { live: null, lessons: [], blockCopy: false };
  let lessonId = null; // the lesson being viewed
  let teacher = {}; // path -> {text, v}
  let follow = true; // move with the teacher between lessons
  let followFile = true; // show whichever file the teacher has open
  let peeking = false;
  let hand = false;
  let loading = 0;

  const workKey = (id) => `tc:${roomId}:work:${me.id}:${id}`;
  let saveTimer = null;
  let peekTimer = null;
  let myLesson = null; // which lesson "my code" currently holds

  function save() {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!myLesson) return;
    try {
      localStorage.setItem(workKey(myLesson), JSON.stringify(mine.files()));
      saved.textContent = 'saved';
    } catch {
      saved.textContent = 'NOT SAVED – storage is full; use Download';
    }
  }
  const sendPeek = () => { if (peeking && myLesson) socket.emit('s:files', { lessonId: myLesson, files: mine.files() }); };
  function changed() {
    saved.textContent = 'saving…';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 400);
    clearTimeout(peekTimer);
    peekTimer = setTimeout(sendPeek, 300);
    myPreview.schedule();
  }
  addEventListener('pagehide', () => saveTimer && save());

  // ---------- panes ----------
  const theirs = new Workspace({ readOnly: true, onSelect: () => { followFile = false; followBox.checked = false; } });
  const theirPreview = new Preview(() => theirs.files());
  theirPreview.auto.parentElement.hidden = true; // follows the teacher's runs
  const mine = new Workspace({
    onChange: changed,
    onAdd: (path) => { mine.setText(path, ''); mine.show(path); changed(); },
    onDelete: (path) => { mine.removeFile(path); changed(); },
  });
  const myPreview = new Preview(() => mine.files());
  const chat = new Chat((text) => socket.emit('chat', { text }, (r) => r?.error && toast(r.error)));
  chat.header.append('Only you and the teacher see this.');

  const dock = makeDock(document.getElementById('dock'), [
    { id: 'theirs', tone: 'teacher', title: "Teacher's code", element: theirs.el },
    { id: 'theirPreview', tone: 'teacher', title: "Teacher's preview", element: theirPreview.el, position: { referencePanel: 'theirs', direction: 'right' }, width: Math.round(innerWidth * 0.4) },
    { id: 'mine', tone: 'mine', title: 'My code', element: mine.el, position: { direction: 'below' }, height: Math.round(innerHeight * 0.45) },
    { id: 'myPreview', tone: 'mine', title: 'My preview', element: myPreview.el, position: { referencePanel: 'mine', direction: 'right' }, width: Math.round(innerWidth * 0.4) },
    { id: 'myConsole', tone: 'mine', title: 'My console', element: myPreview.consoleEl, position: { referencePanel: 'myPreview', direction: 'below' }, height: 160 },
    { id: 'chat', title: 'Chat', element: chat.el, position: { referencePanel: 'myPreview', direction: 'within' }, inactive: true },
    { id: 'theirConsole', tone: 'teacher', title: "Teacher's console", element: theirPreview.consoleEl, position: { referencePanel: 'theirPreview', direction: 'below' }, height: 160 },
  ], `tc:${roomId}:layout:student`);

  // The page's <title> names the preview tab.
  myPreview.onTitle = (t) => dock.api.getPanel('myPreview')?.api.setTitle(t ? t.slice(0, 30) : 'My preview');

  // ---------- header ----------
  const status = el('span', { class: 'status' }, 'connecting…');
  const saved = el('span', { class: 'muted' });
  const lessonSelect = el('select', { onchange: () => { follow = lessonSelect.value === room.live; followBox.checked = follow && followFile; load(lessonSelect.value); } });
  const followBox = el('input', { type: 'checkbox', checked: true, onchange: () => setFollow(followBox.checked) });
  const handButton = el('button', { onclick: () => { setHand(!hand); socket.emit('hand', { raised: hand }); } }, '✋ Raise hand');
  function setHand(on) {
    hand = on;
    handButton.classList.toggle('primary', on);
    handButton.textContent = on ? '✋ Hand is up' : '✋ Raise hand';
  }
  function setFollow(on) {
    followBox.checked = on;
    followFile = on;
    if (on) {
      theirs.paintRemote(true);
      follow = true;
      if (room.live) load(room.live);
    }
  }
  document.getElementById('top').append(
    el('strong', {}, me.name),
    el('button', { class: 'link', onclick: () => { save(); sessionStorage.removeItem(`tc:${roomId}:me`); location.reload(); } }, 'not you?'),
    status, el('label', {}, 'Lesson ', lessonSelect), el('label', {}, followBox, ' Follow teacher'), saved,
    el('span', { class: 'grow' }),
    handButton,
    el('button', { onclick: () => downloadZip(`${me.name} ${lessonName(myLesson)}`, mine.files()) }, 'Download my work'),
    el('button', { onclick: () => pickZip((files) => {
      if (!confirm('Replace your code for this lesson with the files from the zip?')) return;
      mine.setFiles(files);
      changed();
    }) }, 'Open work'),
    fontButtons(),
    wrapButton(),
    el('button', { onclick: () => { save(); dock.reset(); } }, 'Reset layout'));
  document.getElementById('foot').remove();

  const lessonName = (id) => room.lessons.find((l) => l.id === id)?.name ?? 'work';
  function renderLessons() {
    lessonSelect.replaceChildren(...room.lessons.map((l) => el('option', { value: l.id }, l.id === room.live ? `${l.name} (live)` : l.name)));
    lessonSelect.value = lessonId ?? room.live;
  }

  async function load(id) {
    const ticket = ++loading;
    const lesson = await request(socket, 'lesson:get', { id }).catch((err) => toast(err.message));
    if (!lesson || ticket !== loading) return;
    const switched = id !== lessonId;
    lessonId = id;
    teacher = lesson.files;
    theirs.setFiles(Object.fromEntries(Object.entries(teacher).map(([p, f]) => [p, f.text])));
    const view = lesson.view;
    theirs.remote = view ? { path: view.path, ranges: view.ranges } : null;
    if (followFile && view) theirs.show(view.path);
    theirs.paintRemote(followFile);
    theirPreview.run();
    if (switched) {
      if (saveTimer) save();
      myLesson = id;
      mine.remote = null;
      const work = read(workKey(id), null);
      mine.setFiles(work ?? lesson.starter);
      saved.textContent = work ? 'saved' : '';
      myPreview.run();
      sendPeek();
    }
    renderLessons();
  }

  function applyRoom(next) {
    room = next;
    theirs.setCopyBlocked(room.blockCopy);
    renderLessons();
  }

  // ---------- socket ----------
  socket.on('connect', async () => {
    try {
      const res = await request(socket, 'join', { roomId, clientId: me.id, name: me.name });
      const wasLive = room.live;
      applyRoom(res);
      status.textContent = '';
      if (hand) socket.emit('hand', { raised: true });
      const stay = !follow && res.lessons.some((l) => l.id === lessonId);
      await load(stay ? lessonId : res.live);
      if (wasLive && wasLive !== res.live && stay) toast('The teacher moved to another lesson');
    } catch (err) {
      status.textContent = err.message;
    }
  });
  socket.on('disconnect', () => { peeking = false; mine.showRemote(null, []); status.textContent = 'disconnected – your work is still saved here'; });
  socket.on('kicked', () => (status.textContent = 'The teacher disconnected you. Reload to rejoin.'));
  socket.on('room', (next) => {
    const moved = next.live !== room.live;
    applyRoom(next);
    if (moved) {
      if (follow) load(next.live);
      else toast('The teacher moved to another lesson. Tick "Follow teacher" to go there.');
    } else if (!next.lessons.some((l) => l.id === lessonId)) load(next.live);
  });
  socket.on('edit', ({ lessonId: id, path, from, to, insert, v }) => {
    if (id !== lessonId) return;
    const f = teacher[path];
    if (!f || f.v !== v - 1) return load(lessonId); // missed something: take a fresh copy
    f.text = f.text.slice(0, from) + insert + f.text.slice(to);
    f.v = v;
    theirs.setText(path, f.text);
  });
  socket.on('file', ({ lessonId: id, path, text, v }) => {
    if (id !== lessonId) return;
    teacher[path] = { text, v };
    theirs.setText(path, text);
  });
  socket.on('file:removed', ({ lessonId: id, path }) => {
    if (id !== lessonId) return;
    delete teacher[path];
    theirs.removeFile(path);
  });
  socket.on('view', ({ lessonId: id, path }) => { if (followFile && id === lessonId) theirs.show(path); });
  socket.on('cursor', ({ lessonId: id, path, ranges }) => {
    if (id !== lessonId) return;
    if (followFile && theirs.active !== path) theirs.show(path);
    theirs.showRemote(path, ranges, followFile);
  });
  socket.on('run', ({ lessonId: id }) => { if (id === lessonId) theirPreview.run(); });
  const clearMark = () => mine.showRemote(null, []);
  socket.on('peek', (on) => { peeking = on; if (!on) clearMark(); sendPeek(); });
  socket.on('mark', ({ lessonId: id, path, ranges }) => {
    if (id !== myLesson) return;
    mine.showRemote(path, ranges, true);
    // Don't pull the student away from what they're typing.
    if (ranges.length && mine.active !== path) toast(`The teacher highlighted something in ${path}`);
  });
  socket.on('reset', ({ lessonId: id, files }) => {
    if (id !== myLesson) return;
    mine.setFiles(files);
    changed();
    toast('The teacher reset your code to the starter');
  });
  socket.on('hand', setHand);
  socket.on('chat', (m) => {
    const fromTeacher = m.from === 'teacher';
    chat.add(fromTeacher ? (m.to === 'all' ? 'Teacher (to everyone)' : 'Teacher') : 'You', m.text, !fromTeacher);
    if (fromTeacher) toast(`Teacher: ${m.text.slice(0, 80)}`);
  });

  socket.connect();
}
