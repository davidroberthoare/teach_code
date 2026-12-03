// Adds another room (e.g. one per class). Restart the server afterwards.
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { openStore } from '../server/db.js';

const store = openStore(process.env.DATA_DIR || join(fileURLToPath(new URL('..', import.meta.url)), 'data'));
const { room } = store.createRoom();
console.log(`Added room ${room.id}. Restart the server to see its links.`);
