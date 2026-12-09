// Starts a throwaway server, joins 30 fake students, types as the teacher, and checks
// that every student ends up with exactly the server's text.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io } from 'socket.io-client';
import assert from 'node:assert/strict';
import { openStore } from '../server/db.js';

const dir = mkdtempSync(join(tmpdir(), 'tc-'));
const PORT = 8199;
// Two rooms, to prove they cannot see or affect each other.
const setup = openStore(dir);
const other = setup.createRoom().room;
const roomCount = setup.rooms.size;
const server = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT, DATA_DIR: dir } });
const sockets = [];
try {
  const out = await new Promise((resolve, reject) => {
    let s = '';
    server.stdout.on('data', (d) => { s += d; if (s.split('Student links').length > roomCount) resolve(s); });
    server.on('exit', () => reject(new Error('server exited')));
  });
  const [, roomId, key] = [...out.matchAll(/\/r\/([\w-]+)#key=(\w+)/g)].find((m) => m[1] !== other.id);
  const connect = () => {
    const s = io(`http://localhost:${PORT}`, { transports: ['websocket'], forceNew: true });
    sockets.push(s);
    return s;
  };
  const ask = (s, e, p) => s.timeout(5000).emitWithAck(e, p);

  const teacher = connect();
  const t = await ask(teacher, 'join', { roomId, teacherKey: key });
  assert.equal(t.role, 'teacher');
  assert.ok((await ask(connect(), 'join', { roomId, teacherKey: 'wrong' })).error, 'wrong key rejected');

  const students = await Promise.all(Array.from({ length: 30 }, async (_, i) => {
    const s = connect();
    await ask(s, 'join', { roomId, clientId: `c${i}`, name: `S${i}` });
    const lesson = await ask(s, 'lesson:get', { id: t.live });
    const doc = { ...lesson.files['script.js'] };
    s.on('edit', (m) => {
      assert.equal(m.v, doc.v + 1, 'no missed edits');
      doc.text = doc.text.slice(0, m.from) + m.insert + doc.text.slice(m.to);
      doc.v = m.v;
    });
    return { s, doc };
  }));

  let { text, v } = (await ask(teacher, 'lesson:get', { id: t.live })).files['script.js'];
  const started = Date.now();
  for (let i = 0; i < 500; i++) {
    const res = await ask(teacher, 't:edit', { lessonId: t.live, path: 'script.js', from: text.length, to: text.length, insert: 'x', v });
    text += 'x';
    v = res.v;
  }
  await new Promise((r) => setTimeout(r, 500));
  for (const { doc } of students) assert.deepEqual(doc, { text, v });

  // Students cannot write teacher files, and cannot see hidden lessons.
  students[0].s.emit('t:file', { lessonId: t.live, path: 'script.js', text: 'hacked' });
  const { id: hidden } = await ask(teacher, 't:lesson', { action: 'create', name: 'secret' });
  assert.ok((await ask(students[0].s, 'lesson:get', { id: hidden })).error, 'hidden lesson stays hidden');
  assert.equal((await ask(teacher, 'lesson:get', { id: t.live })).files['script.js'].text, text);

  // Peek: files reach the teacher only while peeking.
  const peeked = new Promise((r) => teacher.once('peek:files', r));
  const asked = new Promise((r) => students[1].s.once('peek', r));
  teacher.emit('t:peek', { clientId: 'c1' });
  assert.equal(await asked, true);
  students[1].s.emit('s:files', { lessonId: t.live, files: { 'index.html': 'hi' } });
  assert.equal((await peeked).files['index.html'], 'hi');

  // ---------- room isolation ----------
  assert.ok((await ask(connect(), 'join', { roomId: other.id, teacherKey: key })).error, 'a key only opens its own room');
  const teacher2 = connect();
  const t2 = await ask(teacher2, 'join', { roomId: other.id, teacherKey: other.key });
  const student2 = connect();
  await ask(student2, 'join', { roomId: other.id, clientId: 'c1', name: 'same id, other room' });
  assert.ok(!t2.lessons.some((l) => l.id === t.live || l.id === hidden));
  assert.ok((await ask(teacher2, 'lesson:get', { id: t.live })).error, 'cannot read another room');
  assert.ok((await ask(teacher2, 't:file', { lessonId: t.live, path: 'script.js', text: 'x' })).error, 'cannot write another room');
  assert.ok((await ask(teacher2, 't:lesson', { action: 'delete', id: hidden })).error, 'cannot delete in another room');

  const leaked = [];
  const watch = (s, who) => s.onAny((event) => leaked.push(`${who}:${event}`));
  watch(teacher, 'teacher1');
  students.forEach(({ s }) => watch(s, 'student1'));
  teacher2.emit('chat', { to: 'all', text: 'room two' });
  teacher2.emit('chat', { to: 'c1', text: 'room two private' });
  student2.emit('chat', { text: 'hello' });
  student2.emit('hand', { raised: true });
  teacher2.emit('t:settings', { blockCopy: true });
  teacher2.emit('t:peek', { clientId: 'c1' });
  teacher2.emit('t:cursor', { lessonId: t2.live, path: 'index.html', ranges: [[0, 0]] });
  teacher2.emit('t:run', { lessonId: t2.live });
  await ask(teacher2, 't:file', { lessonId: t2.live, path: 'script.js', text: 'two' });
  students[1].s.emit('s:files', { lessonId: t.live, files: { 'index.html': 'one' } });
  teacher2.emit('t:kick', { clientId: 'c5' });
  await new Promise((r) => setTimeout(r, 500));
  // The only traffic room one should see is its own peek from earlier.
  assert.deepEqual(leaked.filter((e) => e !== 'teacher1:peek:files'), []);
  assert.ok(students[5].s.connected, 'cannot kick another room\'s student');

  // Every lesson action, hands, chat and disconnect.
  const act = async (action, extra) => {
    const res = await ask(teacher, 't:lesson', { action, ...extra });
    assert.ok(!res.error, `${action}: ${res.error}`);
    return res;
  };
  const copy = await act('duplicate', { id: hidden });
  await act('rename', { id: copy.id, name: 'renamed' });
  await act('starter', { id: copy.id });
  await act('starter-default', { id: copy.id });
  assert.ok(!(await ask(teacher, 't:lesson', { action: 'live', id: 'default' })).error === false, 'default cannot go live');
  assert.ok((await ask(students[0].s, 'lesson:get', { id: 'default' })).error, 'students cannot read default code');
  assert.ok(!(await ask(teacher, 't:file', { lessonId: 'default', path: 'script.js', text: 'console.log("mine");' })).error);
  const fresh = await act('create', { name: 'from default' });
  assert.equal((await ask(teacher, 'lesson:get', { id: fresh.id })).files['script.js'].text, 'console.log("mine");');
  const resetGot = new Promise((r) => students[3].s.once('reset', r));
  teacher.emit('t:reset', { clientId: 'c3', lessonId: copy.id });
  assert.ok((await resetGot).files['index.html'], 'reset sends starter files');
  await act('live', { id: copy.id });
  await act('live', { id: t.live });
  await act('hide', { id: copy.id });
  const imported = await act('import', { name: 'zip', files: { 'index.html': 'z' } });
  await act('delete', { id: imported.id });
  assert.ok(!(await ask(teacher, 't:settings', { blockCopy: false })).error);
  const next = (s, e) => new Promise((r) => s.once(e, r));
  let got = next(teacher, 'roster');
  students[2].s.emit('hand', { raised: true });
  assert.ok((await got).find((x) => x.clientId === 'c2').hand);
  got = next(students[2].s, 'hand');
  teacher.emit('t:lower', { clientId: 'c2' });
  assert.equal(await got, false);
  got = next(teacher, 'chat');
  const echo = next(students[2].s, 'chat'); // students get their own message back
  students[2].s.emit('chat', { text: 'help' });
  assert.equal((await got).from, 'c2');
  assert.equal((await echo).text, 'help');
  got = next(students[2].s, 'chat');
  teacher.emit('chat', { to: 'c2', text: 'coming' });
  assert.equal((await got).text, 'coming');
  got = next(students[3].s, 'kicked');
  teacher.emit('t:kick', { clientId: 'c3' });
  await got;

  // A teacher's highlight reaches only the student being peeked at.
  let strays = 0;
  students[4].s.on('mark', () => strays++);
  teacher.emit('t:peek', { clientId: 'c6' });
  const marked = next(students[6].s, 'mark');
  teacher.emit('t:mark', { lessonId: t.live, path: 'script.js', ranges: [[0, 2]] });
  assert.deepEqual((await marked).ranges, [[0, 2]]);
  assert.equal(strays, 0);

  console.log(`PASS (rooms isolated): 30 students, 500 edits delivered to all in ${Date.now() - started} ms`);
} finally {
  sockets.forEach((s) => s.close());
  // Wait for the server's final save before deleting its folder.
  const exited = new Promise((r) => (server.exitCode === null ? server.once('exit', r) : r()));
  server.kill();
  await exited;
  rmSync(dir, { recursive: true, force: true });
}
