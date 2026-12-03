import { io } from '/socket.io/socket.io.esm.min.js';
import { startTeacher } from '/teacher.js';
import { startStudent } from '/student.js';

const roomId = location.pathname.split('/').pop();
const keyName = `tc:${roomId}:teacherKey`;
const fromHash = new URLSearchParams(location.hash.slice(1)).get('key');
if (fromHash) {
  localStorage.setItem(keyName, fromHash);
  // Keep the key off the projector.
  history.replaceState(null, '', location.pathname + location.search);
}
// "?student" lets the teacher try the student view in the same browser.
const key = new URLSearchParams(location.search).has('student') ? null : fromHash || localStorage.getItem(keyName);

const socket = io();
if (key) startTeacher(socket, roomId, key);
else startStudent(socket, roomId);
