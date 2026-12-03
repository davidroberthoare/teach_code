# teach_code: notes for future development

Live-coding classroom for teaching HTML/CSS/JS. The teacher edits and previews; students see that
read-only next to their own editor and preview. Usage is in [README.md](README.md).

## Decisions (from the owner; don't reverse without asking)
- **Plain JavaScript, no build step.** No TypeScript, framework or bundler in day-to-day work.
- **No CDNs.** The school network is restrictive: one port, everything served by this app.
- **No signup, accounts or PINs.** Students may give an optional first name.
- **Student work stays in the student's browser.** The server relays it only during a peek, never stores it.
- **No "copy teacher's code" button.** Students type it. The only restriction is a teacher toggle that
  blocks copying from the teacher's panes; never block pasting into student editors.
- Room links are permanent; lessons change inside a room.
- Chat is student to teacher, or teacher to one or all. Never student to student.
- Runs on the teacher's laptop; the lab is all Macs (no iPads; Chromebooks skipped for now).
  A school server or cloud should stay possible.
- A create-room front page for other teachers is a possible later stage. Don't start it unasked,
  and don't add anything that assumes a single room.

## Layout
```
server/index.js   HTTP static files + all Socket.IO handlers (message names live here)
server/db.js      node:sqlite storage; one object per room
web/app.js        picks teacher or student (?student forces the student view)
web/common.js     Workspace (editors), Preview, dock layout, chat, zip, DOM helper el()
web/teacher.js    web/student.js    web/styles.css
web/vendor/       committed browser libraries (npm run vendor, only to upgrade or add exports)
tools/loadtest.js `npm test`
data/             SQLite database (git-ignored; holds teacher keys)
```
Node 22.13+. The only runtime dependency is `socket.io`.

## How it works
- **Rooms** are isolated: every server handler acts on `socket.data.roomId`, and Socket.IO channels
  are prefixed with it (`channel()`). Never emit to an unprefixed channel.
- **Auth:** the teacher key arrives in the URL fragment, is kept in localStorage and stripped from
  the address bar. Teacher handlers are registered with role `'teacher'`; keep that check.
- **Lessons:** students can read only lessons with `shown: true` (set when first made live).
  `starter` seeds a student's first visit to a lesson.
- **Sync:** one writer per document, so no CRDT. The teacher sends `{from,to,insert,v}` per file;
  a version mismatch falls back to sending the whole file (students reload the lesson).
  Teacher flushes are serialized, and cursor/run messages are sent only after a flush.
  After a disconnect, the teacher's unsent edits win.
- **Preview:** the project's CSS/JS is inlined into `index.html` and loaded via `srcdoc`.
  **Never add `allow-same-origin` to the sandbox.** Deferred scripts are moved to the end of the
  body as classic scripts (not modules). Use function replacements so `$&` in user code survives.
- **Browser storage** keys start `tc:{roomId}:`. Work is per person and lesson (lab Macs are shared).
- Render user text with `el()` / text nodes, never `innerHTML`.

## Gotchas
- Dockview: use `web/vendor/dockview.js` (UMD, global `dockview-core`); the ES build has no CSS.
- Dockview parks inactive tab panes below the window: keep `overflow: clip` on `main`.
- Dockview forgets hidden pane sizes, so `setShown()` stores them itself.
- CodeMirror must stay a single bundle (duplicate `@codemirror/state` breaks it).
- Work is tied to the exact origin, so a changed hostname or port looks like lost work.

## Testing
- `npm test`: 30 students, sync, permissions, lesson actions, room isolation. Extend it for any new
  server message.
- It does not cover the UI. Check UI changes in a browser on a throwaway server, so the owner's
  server on 8080 and real data are untouched:
  `PORT=8190 DATA_DIR=<temp dir> node server/index.js`
  Open the teacher at `localhost` and a student at `127.0.0.1` (separate storage).
- Server changes need a restart; `web/` changes only a page reload.
- Not yet verified: Safari, or a real second Mac over the `.local` address.

## Not built
Named checkpoints, whole-room export, regenerating a room link, infinite-loop guard (the next
suggested item: a runaway loop in the teacher's code freezes every student's teacher preview),
links between `.html` files, images/assets.

Before a public front page: control over who creates rooms, rate and storage limits, room expiry,
HTTPS, lost-key recovery, and student-data policy.
