// SQLite storage for the room and the teacher's lessons. Student work is never stored here.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

export const SKELETON = {
  'index.html': `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>My page</title>
  <link rel="stylesheet" href="style.css">
</head>
<body>
  <h1>Hello!</h1>

  <script src="script.js"></script>
</body>
</html>
`,
  'style.css': `body {
  font-family: sans-serif;
}
`,
  'script.js': `console.log('ready');
`,
};

const code = (n) => {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  return [...randomBytes(n)].map((b) => abc[b % abc.length]).join('');
};

/**
 * All rooms. Each room is {room, lessons, newLesson, touch, remove}: nothing
 * in it can reach another room's lessons.
 */
/**
 * All rooms. Each room is {room, lessons, newLesson, touch, remove}: nothing
 * in it can reach another room's lessons.
 */
/**
 * All rooms. Each room is {room, lessons, newLesson, touch, remove}: nothing
 * in it can reach another room's lessons.
 */
export function openStore(dir) {
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, 'teach_code.sqlite'));
  db.exec(`
    CREATE TABLE IF NOT EXISTS room (id TEXT PRIMARY KEY, key TEXT, live TEXT, blockCopy INTEGER);
    CREATE TABLE IF NOT EXISTS lesson (id TEXT PRIMARY KEY, pos INTEGER, data TEXT, room TEXT);
  `);
  // Databases from the single-room version: their lessons belong to that room.
  if (!db.prepare('PRAGMA table_info(lesson)').all().some((c) => c.name === 'room')) {
    db.exec('ALTER TABLE lesson ADD COLUMN room TEXT; UPDATE lesson SET room = (SELECT id FROM room LIMIT 1);');
  }

  if (!db.prepare('PRAGMA table_info(room)').all().some((c) => c.name === 'defaults')) db.exec('ALTER TABLE room ADD COLUMN defaults TEXT');

  const saveLesson = db.prepare('INSERT INTO lesson (id,pos,data,room) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET pos=excluded.pos, data=excluded.data');
  const deleteLesson = db.prepare('DELETE FROM lesson WHERE id=?');
  const saveRoom = db.prepare('INSERT INTO room (id,key,live,blockCopy,defaults) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET live=excluded.live, blockCopy=excluded.blockCopy, defaults=excluded.defaults');
  const rooms = new Map();

  function openRoom(room) {
    const lessons = new Map(
      db.prepare('SELECT data FROM lesson WHERE room=? ORDER BY pos').all(room.id).map((r) => {
        const l = JSON.parse(r.data);
        return [l.id, l];
      }),
    );

    // The room's default code: a hidden lesson-shaped object (id 'default') the teacher can edit.
    // New lessons, and "Set default code as starter", copy from it.
    let defaults;
    try { defaults = JSON.parse(room.defaults); } catch { defaults = null; }
    if (!defaults?.files) defaults = { files: Object.fromEntries(Object.entries(SKELETON).map(([p, text]) => [p, { text, v: 1 }])) };
    Object.assign(defaults, { id: 'default', name: 'Default code', shown: false, starter: {} });
    const defaultTexts = () => Object.fromEntries(Object.entries(defaults.files).map(([p, f]) => [p, f.text]));

    const newLesson = (name, files = defaultTexts(), starter = defaultTexts()) => {
      const l = {
        id: code(8),
        name,
        shown: false, // students only see lessons that have been live
        files: Object.fromEntries(Object.entries(files).map(([p, text]) => [p, { text, v: 1 }])),
        starter: { ...starter },
      };
      lessons.set(l.id, l);
      return l;
    };

    const dirty = new Set();
    let timer = null;
    function flush() {
      clearTimeout(timer);
      timer = null;
      const order = [...lessons.keys()];
      for (const id of dirty) {
        const l = lessons.get(id);
        if (l) saveLesson.run(id, order.indexOf(id), JSON.stringify(l), room.id);
      }
      dirty.clear();
      saveRoom.run(room.id, room.key, room.live, room.blockCopy ? 1 : 0, JSON.stringify({ files: defaults.files }));
    }
    function touch(id) {
      if (id) dirty.add(id);
      timer ??= setTimeout(flush, 1000);
    }

    const entry = {
      room,
      lessons,
      defaults,
      defaultTexts,
      newLesson,
      touch,
      flush,
      remove(id) {
        lessons.delete(id);
        dirty.delete(id);
        deleteLesson.run(id);
      },
    };
    rooms.set(room.id, entry);
    return entry;
  }

  function createRoom() {
    const entry = openRoom({ id: `${code(4)}-${code(4)}`, key: code(24), live: null, blockCopy: 0 });
    const first = entry.newLesson('01 - First page');
    first.shown = true;
    entry.room.live = first.id;
    entry.touch(first.id);
    entry.flush();
    return entry;
  }

  for (const room of db.prepare('SELECT * FROM room').all()) openRoom({ ...room });
  if (!rooms.size) createRoom();

  return {
    rooms,
    createRoom,
    flush: () => rooms.forEach((r) => r.flush()),
  };
}
