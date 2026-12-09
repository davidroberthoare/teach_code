import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { networkInterfaces, hostname } from 'node:os';
import { join, normalize, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { openStore } from './db.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const webDir = join(root, 'web');
const PORT = Number(process.env.PORT || 8080);
const PUBLIC_URL = process.env.PUBLIC_URL?.replace(/\/$/, '');
const store = openStore(process.env.DATA_DIR || join(root, 'data'));
const { rooms } = store;

const MAX_TEXT = 200_000;
const MAX_FILES = 20;
const PATH_RE = /^[\w-]{1,40}\.(html|css|js)$/;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

const http = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  let path;
  if (url.pathname.startsWith('/r/') && rooms.has(url.pathname.slice(3))) path = '/index.html';
  else if (url.pathname === '/') {
    res.writeHead(404, { 'content-type': 'text/plain' });
    return res.end('Ask your teacher for the room link.');
  } else path = url.pathname;
  const file = normalize(join(webDir, path));
  try {
    if (!file.startsWith(webDir + sep)) throw new Error('outside web dir');
    const body = await readFile(file);
    res.writeHead(200, {
      'content-type': `${TYPES[extname(file)] || 'application/octet-stream'}; charset=utf-8`,
      'cache-control': 'no-cache',
    });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('Not found');
  }
});

const io = new Server(http, { maxHttpBufferSize: 5e6 });

function localName() {
  try {
    return `${execFileSync('scutil', ['--get', 'LocalHostName']).toString().trim()}.local`;
  } catch {
    return hostname();
  }
}
const bonjour = localName();

function joinUrls(roomId) {
  if (PUBLIC_URL) return [`${PUBLIC_URL}/r/${roomId}`];
  const ips = Object.values(networkInterfaces())
    .flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal && !i.address.startsWith('169.254.'))
    .map((i) => i.address);
  return [bonjour, ...ips].map((h) => `http://${h}:${PORT}/r/${roomId}`);
}

// ---------- room state ----------
// Everything below is scoped to one room. Socket.IO channels are prefixed with its id.
const channel = (rid, name) => `${rid}:${name}`;
const sockets = (rid) => [...io.sockets.sockets.values()].filter((s) => s.data.roomId === rid);
const students = (rid) => sockets(rid).filter((s) => s.data.role === 'student');
const peeking = (rid, clientId) => sockets(rid).some((s) => s.data.peek === clientId);
const views = new Map(); // lesson id -> file and cursor the teacher last had there

function roster(rid) {
  const byId = new Map();
  for (const s of students(rid)) byId.set(s.data.clientId, { clientId: s.data.clientId, name: s.data.name, hand: s.data.hand });
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}
const sendRoster = (rid) => io.to(channel(rid, 'teachers')).emit('roster', roster(rid));

const lessonList = ({ lessons }, teacher) =>
  [...lessons.values()].filter((l) => teacher || l.shown).map((l) => ({ id: l.id, name: l.name, shown: l.shown }));

function broadcastRoom(entry) {
  const { room } = entry;
  const state = (teacher) => ({ live: room.live, blockCopy: !!room.blockCopy, lessons: lessonList(entry, teacher) });
  io.to(channel(room.id, 'teachers')).emit('room', state(true));
  io.to(channel(room.id, 'students')).emit('room', state(false));
}

// File events go to other teacher tabs, and to students only if the lesson has been shown.
function relay(socket, lesson, event, payload) {
  socket.to(channel(socket.data.roomId, 'teachers')).emit(event, payload);
  if (lesson.shown) io.to(channel(socket.data.roomId, 'students')).emit(event, payload);
}

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

io.on('connection', (socket) => {
  // Set by "join"; every later message acts on this room only.
  const here = () => rooms.get(socket.data.roomId);
  const to = (name) => channel(socket.data.roomId, name);
  const on = (event, role, fn) =>
    socket.on(event, (payload, ack) => {
      if (role && socket.data.role !== role) return;
      try {
        const result = fn(payload || {});
        if (typeof ack === 'function') ack(result ?? { ok: true });
      } catch (err) {
        console.error(event, err.message);
        if (typeof ack === 'function') ack({ error: err.message });
      }
    });

  on('join', null, ({ roomId, clientId, name, teacherKey }) => {
    if (socket.data.role) throw new Error('already joined');
    const entry = rooms.get(roomId);
    if (!entry) throw new Error('Unknown room');
    const { room } = entry;
    if (teacherKey !== undefined) {
      if (teacherKey !== room.key) throw new Error('Wrong teacher key');
      Object.assign(socket.data, { role: 'teacher', roomId });
      socket.join(to('teachers'));
      setImmediate(sendRoster, roomId);
    } else {
      const id = str(clientId, 40);
      if (!id) throw new Error('Missing client id');
      Object.assign(socket.data, { role: 'student', roomId, clientId: id, name: str(name, 30).trim() || `Student ${id.slice(0, 4)}`, hand: false });
      socket.join([to('students'), to(`s:${id}`)]);
      sendRoster(roomId);
      // A teacher may already be peeking at this student (e.g. after a reconnect).
      if (peeking(roomId, id)) setImmediate(() => socket.emit('peek', true));
    }
    const teacher = socket.data.role === 'teacher';
    return {
      role: socket.data.role,
      name: socket.data.name,
      live: room.live,
      blockCopy: !!room.blockCopy,
      lessons: lessonList(entry, teacher),
      urls: teacher ? joinUrls(roomId) : undefined,
    };
  });

  const getLesson = (id) => {
    const l = id === 'default' && socket.data.role === 'teacher' ? here().defaults : here().lessons.get(id);
    if (!l || (socket.data.role !== 'teacher' && !l.shown)) throw new Error('No such lesson');
    return l;
  };
  on('lesson:get', null, ({ id }) => {
    if (!socket.data.role) throw new Error('not joined');
    return { ...getLesson(id), view: views.get(id) };
  });

  // ---------- teacher: files ----------
  on('t:edit', 'teacher', ({ lessonId, path, from, to, insert, v }) => {
    const l = getLesson(lessonId);
    const f = Object.hasOwn(l.files, path) ? l.files[path] : null;
    if (!f || f.v !== v || typeof insert !== 'string' || !(from >= 0 && to >= from && to <= f.text.length)) return { resync: true };
    const text = f.text.slice(0, from) + insert + f.text.slice(to);
    if (text.length > MAX_TEXT) throw new Error('File too large');
    f.text = text;
    f.v++;
    here().touch(l.id);
    relay(socket, l, 'edit', { lessonId, path, from, to, insert, v: f.v });
    return { v: f.v };
  });

  on('t:file', 'teacher', ({ lessonId, path, text }) => {
    const l = getLesson(lessonId);
    if (!PATH_RE.test(path) || typeof text !== 'string' || text.length > MAX_TEXT) throw new Error('Bad file');
    if (!Object.hasOwn(l.files, path) && Object.keys(l.files).length >= MAX_FILES) throw new Error('Too many files');
    const v = (Object.hasOwn(l.files, path) ? l.files[path].v : 0) + 1;
    l.files[path] = { text, v };
    here().touch(l.id);
    relay(socket, l, 'file', { lessonId, path, text, v });
    return { v };
  });

  on('t:delete', 'teacher', ({ lessonId, path }) => {
    const l = getLesson(lessonId);
    if (path === 'index.html' || !Object.hasOwn(l.files, path)) throw new Error('Cannot delete that file');
    delete l.files[path];
    here().touch(l.id);
    relay(socket, l, 'file:removed', { lessonId, path });
  });

  on('t:view', 'teacher', ({ lessonId, path }) => {
    if (views.get(lessonId)?.path !== path) views.set(lessonId, { path: str(path, 60), ranges: [] });
    if (getLesson(lessonId).shown) io.to(to('students')).emit('view', { lessonId, path });
  });
  on('t:cursor', 'teacher', ({ lessonId, path, ranges }) => {
    const l = getLesson(lessonId);
    const ok = Array.isArray(ranges) && ranges.length <= 20 && ranges.every((r) => Array.isArray(r) && r.length === 2 && r.every(Number.isInteger));
    if (!ok || !Object.hasOwn(l.files, path)) return;
    views.set(lessonId, { path, ranges });
    if (l.shown) io.to(to('students')).emit('cursor', { lessonId, path, ranges });
  });
  on('t:run', 'teacher', ({ lessonId }) => {
    if (getLesson(lessonId).shown) io.to(to('students')).emit('run', { lessonId });
  });

  // ---------- teacher: lessons and settings ----------
  on('t:lesson', 'teacher', ({ action, id, name, files }) => {
    const entry = here();
    const { room, lessons } = entry;
    const title = str(name, 60).trim();
    if (id === 'default') throw new Error('The default code is not a lesson');
    if (action === 'create' || action === 'duplicate' || action === 'import') {
      let l;
      if (action === 'duplicate') {
        const src = getLesson(id);
        l = entry.newLesson(title || `${src.name} (copy)`, Object.fromEntries(Object.entries(src.files).map(([p, f]) => [p, f.text])), src.starter);
      } else if (action === 'import') {
        const entries = Object.entries(files || {});
        if (!entries.length || entries.length > MAX_FILES || !entries.every(([p, t]) => PATH_RE.test(p) && typeof t === 'string' && t.length <= MAX_TEXT) || !Object.hasOwn(files, 'index.html'))
          throw new Error('The zip needs an index.html and only .html, .css or .js files');
        l = entry.newLesson(title || 'Imported lesson', files);
      } else l = entry.newLesson(title || 'New lesson');
      entry.touch(l.id);
      broadcastRoom(entry);
      return { id: l.id };
    }
    const l = getLesson(id);
    if (action === 'rename' && title) l.name = title;
    else if (action === 'live') {
      l.shown = true;
      room.live = l.id;
    } else if (action === 'hide') {
      if (l.id === room.live) throw new Error('The live lesson cannot be hidden');
      l.shown = false;
    } else if (action === 'starter') l.starter = Object.fromEntries(Object.entries(l.files).map(([p, f]) => [p, f.text]));
    else if (action === 'starter-default') l.starter = here().defaultTexts();
    else if (action === 'delete') {
      if (l.id === room.live) throw new Error('The live lesson cannot be deleted');
      entry.remove(l.id);
    }
    if (action !== 'delete') entry.touch(l.id);
    else entry.touch();
    broadcastRoom(entry);
  });

  on('t:settings', 'teacher', ({ blockCopy }) => {
    const entry = here();
    entry.room.blockCopy = blockCopy ? 1 : 0;
    entry.touch();
    broadcastRoom(entry);
  });

  // ---------- teacher: students ----------
  const stopPeek = (clientId) => {
    if (clientId && !peeking(socket.data.roomId, clientId)) io.to(to(`s:${clientId}`)).emit('peek', false);
  };
  const theirSockets = (clientId) => students(socket.data.roomId).filter((s) => s.data.clientId === clientId);

  on('t:peek', 'teacher', ({ clientId }) => {
    const prev = socket.data.peek;
    socket.data.peek = clientId ? str(clientId, 40) : null;
    if (prev !== socket.data.peek) stopPeek(prev);
    if (socket.data.peek) io.to(to(`s:${socket.data.peek}`)).emit('peek', true);
  });

  // Text the teacher selects while peeking is highlighted for that student only.
  on('t:mark', 'teacher', ({ lessonId, path, ranges }) => {
    const ok = Array.isArray(ranges) && ranges.length <= 20 && ranges.every((r) => Array.isArray(r) && r.length === 2 && r.every(Number.isInteger));
    if (ok && socket.data.peek) io.to(to(`s:${socket.data.peek}`)).emit('mark', { lessonId: str(lessonId, 20), path: str(path, 60), ranges });
  });

  // Replace the peeked student's code for a lesson with its starter. The student's browser owns the
  // work, so this is a push; their next save/peek update reflects it back.
  on('t:reset', 'teacher', ({ clientId, lessonId }) => {
    const l = getLesson(lessonId);
    for (const s of theirSockets(clientId)) s.emit('reset', { lessonId: l.id, files: l.starter });
  });

  on('t:kick', 'teacher', ({ clientId }) => {
    for (const s of theirSockets(clientId)) {
      s.emit('kicked');
      s.disconnect(true);
    }
  });

  // Student files are only forwarded to teachers who are peeking; nothing is kept.
  on('s:files', 'student', ({ lessonId, files }) => {
    for (const s of sockets(socket.data.roomId))
      if (s.data.role === 'teacher' && s.data.peek === socket.data.clientId)
        s.emit('peek:files', { clientId: socket.data.clientId, lessonId, files });
  });

  on('hand', 'student', ({ raised }) => {
    socket.data.hand = !!raised;
    sendRoster(socket.data.roomId);
  });
  on('t:lower', 'teacher', ({ clientId }) => {
    for (const s of theirSockets(clientId)) {
      s.data.hand = false;
      s.emit('hand', false);
    }
    sendRoster(socket.data.roomId);
  });

  // ---------- chat: student <-> teacher, or teacher -> all ----------
  let recent = [];
  on('chat', null, ({ to: target, text }) => {
    const body = str(text, 2000).trim();
    if (!body || !socket.data.role) return;
    const now = Date.now();
    recent = recent.filter((t) => now - t < 5000);
    if (recent.length >= 8) throw new Error('Slow down a little');
    recent.push(now);
    if (socket.data.role === 'teacher') {
      const msg = { from: 'teacher', to: target === 'all' ? 'all' : str(target, 40), name: 'Teacher', text: body, ts: now };
      io.to(to(msg.to === 'all' ? 'students' : `s:${msg.to}`)).emit('chat', msg);
      io.to(to('teachers')).emit('chat', msg);
    } else {
      const msg = { from: socket.data.clientId, to: 'teacher', name: socket.data.name, text: body, ts: now };
      io.to(to('teachers')).to(to(`s:${socket.data.clientId}`)).emit('chat', msg);
    }
  });

  socket.on('disconnect', () => {
    if (socket.data.role === 'student') sendRoster(socket.data.roomId);
    stopPeek(socket.data.peek);
  });
});

let lastAddresses = '';
setInterval(() => {
  const addresses = joinUrls('').join();
  if (addresses === lastAddresses) return;
  lastAddresses = addresses;
  for (const id of rooms.keys()) io.to(channel(id, 'teachers')).emit('urls', joinUrls(id));
}, 15_000).unref();

for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'])
  process.on(sig, () => {
    store.flush();
    process.exit(0);
  });

http.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE' ? `Port ${PORT} is already in use. Try: PORT=8081 npm start` : err);
  process.exit(1);
});

http.listen(PORT, () => {
  console.log(`\nteach_code is running.`);
  for (const { room } of rooms.values()) {
    console.log(`\nRoom ${room.id}`);
    console.log(`  Your teacher page (keep private):\n    http://localhost:${PORT}/r/${room.id}#key=${room.key}`);
    console.log(`  Student links:\n    ${joinUrls(room.id).join('\n    ')}`);
  }
  console.log('');
});
