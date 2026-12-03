# teach_code — Architecture Plan (v0.5)

A live-coding classroom tool for teaching HTML, CSS and JavaScript. The teacher codes in one editor
with a live preview. Every student sees that editor and preview, read-only, in real time, next to
their own editor and preview where they can work on their own version.

Status: **first version built** (see README.md). This document is the original plan; where they differ,
the code wins. Differences so far:
- Sync sends one `{from, to, insert, v}` replacement per file (not CodeMirror ChangeSets).
- The server holds several isolated rooms; all room state is keyed by room id (`npm run new-room`).
- Student work is kept in `localStorage` (not IndexedDB), keyed per person so shared Macs work.
- No `shared/protocol.js`; message names are in `server/index.js`.
- Lab machines are all Macs; Chromebook testing is skipped for now.
- Not built yet: checkpoints, room export, regenerate link, loop guard, a create-room front page.

---

## 1. Decisions log

| Date | Decision |
|------|----------|
| 2026-12-03 | **No "copy teacher's code" button.** Students retype the code themselves (that's the point of the exercise). |
| 2026-12-03 | **Multiple files**: separate HTML / CSS / JS tabs (a small project per lesson), not one `index.html`. |
| 2026-12-03 | **Teacher can peek** at any student's code and preview (read-only). |
| 2026-12-03 | **Hosting:** start on the teacher's **laptop on the school LAN**; a school LAN server is the fallback; cloud must stay possible. The school firewall is restrictive, so use **one port, plain HTTP(S), and no external CDNs**. |
| 2026-12-03 | **Permanent room URL** (e.g. "my demo room"). The teacher loads different **lessons** inside the room without the URL changing. |
| 2026-12-03 | **Node server, plain JavaScript, no build step** (no TypeScript, React, Vite or bundling in day-to-day work). |
| 2026-12-03 | **One toggle only:** block copying from the teacher's code. Pasting into student editors is never blocked. |
| 2026-12-03 | **Student work is saved in the student's own browser**, not on the server. **No PINs.** |
| 2026-12-03 | Students may type an **optional first name** (kept in their browser); blank gets an automatic nickname. |
| 2026-12-03 | Old lessons: students can edit their own work and view the teacher's files. |
| 2026-12-03 | Students **can reopen old lessons**. Unactivated lessons stay **hidden**. |
| 2026-12-03 | Chat: **student ↔ teacher**, plus teacher broadcast to all. No student ↔ student. |
| 2026-12-03 | Devices: **Chromebooks, Windows and Mac** laptops/desktops. No iPads or touch layouts. |
| 2026-12-03 | Students **can reach the teacher's laptop**. Its IP may change, so the teacher UI shows the **current link and QR code**. |

## 2. Requirements

| # | Requirement | Notes |
|---|-------------|-------|
| R1 | Web app, backend + realtime connection | Must handle 30+ concurrent connections easily |
| R2 | HTML / CSS / JS teaching | Multi-file projects; preview runs code in a sandbox |
| R3 | Teacher view: editor + preview + side panes (students list, direct chat, console) | |
| R4 | Student view: teacher's editor + preview **read-only** (text selectable) **plus** their own editor + preview | |
| R5 | Panes resizable, dockable/movable | |
| R6 | Use an existing code-editor library | |
| R7 | One writer per document, no co-editing | No conflict-resolution layer (CRDT/OT) needed |
| R8 | No signup; permanent, hard-to-guess room link | |
| R9 | Save/restore for teacher and students | Per lesson |
| R10 | Runs on a laptop on a restrictive school LAN; portable to a server or the cloud later | |

## 3. Big-picture design

```
                ┌─────────────── Server (Node, ONE port) ───────────────────────┐
                │  HTTP: the web app itself, room/lesson API, export/import     │
 Teacher ◄─────►│  Socket.IO hub: one channel per room                          │◄────► Student ×30
 (writes the    │  Room state in memory  ──►  SQLite file (teacher's lessons)    │       (writes own
  teacher doc)  └────────────────────────────────────────────────────────────────┘        project only)
```

**Send code, not pixels.** The teacher's files reach each student as small text edits, and each
student's browser draws the teacher's preview locally in its own sandboxed iframe. Bandwidth stays
tiny, so a laptop handles 30 students easily.

### Who writes what
- **Teacher project** (the active lesson): only the teacher writes. The server relays edits to everyone in the room.
- **Student project** (per student, per lesson): only that student writes. Saved **in that
  student's browser**. Sent to the teacher (relayed, never stored) only during a peek.

## 4. Stack: plain JavaScript, no build step

Edit a file, restart the server or reload the page, done. Plain ES modules
(`<script type="module">`), with optional JSDoc comments for type hints.

| Layer | Choice | How it loads without a build |
|-------|--------|------------------------------|
| UI | **Plain HTML/CSS/JS** (no framework) | Served as files |
| Code editor | **CodeMirror 6** | It ships as many small npm modules, so we bundle it **once** into `web/vendor/codemirror.js` and commit that file. It's only redone to upgrade CodeMirror. (Zero-bundling alternative: CodeMirror 5, which is older and in maintenance mode.) |
| Docking layout | **dockview-core** | Ships a ready-made browser file (`dist/dockview-core.min.js`, checked in v8.11.0); copied into `web/vendor/` |
| Realtime | **Socket.IO** | The server serves its own client script. **Falls back to HTTP long-polling** if WebSockets are blocked |
| Server | **Node.js**, built-in `http` (or Express if routing gets messy) | `node server/index.js` |
| Storage | **SQLite** via Node's built-in `node:sqlite` | No native module to compile. **Needs Node 22.13+ or 24**; the laptop currently has 18.12, so upgrade first |
| QR code | `qrcode-generator` (single file) | Copied into `web/vendor/` |

**No CDNs.** Every library is served by our own server, so a filtered school network can't break
the app.

## 5. Rooms, lessons and identity

```
Room  (permanent URL, e.g. /r/k7f2-q9xm-3tb)
 ├─ Lesson "01 – First page"       teacher files {index.html, style.css, script.js} + checkpoints
 ├─ Lesson "02 – Buttons & events"
 ├─ Lesson "03 – Fetch API"   ◄── active lesson (what students see right now)
 (student projects are not here: each lives in that student's browser, keyed by room + lesson)
```

- **The room is permanent.** It has no expiry, and the student link never changes. The teacher can
  have several rooms (e.g. one per class), each with its own link.
- **Lessons** live inside the room. The teacher can create, rename, duplicate, delete, import or
  export them, and **switch the active lesson** from a Lessons pane. On a switch:
  - students' "Teacher" panes switch to the new lesson's files;
  - their "My code" panes switch to their own project for that lesson. A new project starts from a
    **starter template** the teacher picks per lesson (empty, or a skeleton). Their work from
    earlier lessons stays saved and can be reopened (read-only or editable — open question).
- **Links**
  - Student: `http://host/r/{roomId}`, with roomId about 10 random characters. The teacher can
    regenerate it if it leaks.
  - Teacher: `http://host/r/{roomId}#key={teacherKey}`. The key sits in the URL fragment (never
    sent in requests or logged by the server) and is then remembered in the teacher's browser.
- **Students: no accounts, no PINs.** A random `clientId` and an optional first name are kept in
  the browser. The name is only so the students list, chat and peek say who is who; leaving it
  blank gives an automatic nickname.
- Student work lives only in the browser (IndexedDB). Consequences:
  - It needs a **stable address** (§10); browser storage is tied to the address.
  - A different computer or browser, or cleared browsing data, means starting empty. **Download /
    Open my work** buttons (`.zip`) cover moving or backing up.
  - Shared or managed Chromebooks may wipe data at sign-out. To be tested.
  - Peek only works while the student is connected.
- Teacher controls: lock room, rename, kick.
- The **teacher** opens `http://localhost:8080/...` on the laptop itself.

### Current link and QR code (teacher only)
- The server reads the laptop's network addresses (`os.networkInterfaces()`) at startup and
  re-checks every ~30 s, so an IP change shows up while running.
- The teacher UI shows the **current student URL in a footer**. Clicking it (or "Show join link")
  opens a **full-screen popup** with the URL in large type and a QR code, for the projector.
- If the laptop has several addresses (Wi-Fi, Ethernet, VPN), the popup lets the teacher pick one.

### Copy restriction (teacher toggle, applied live)
- **"Block copying from my code"** stops copy, cut and drag out of the Teacher panes. Text can
  still be selected. It's a deterrent, not security.

## 6. Multi-file projects and the live preview

- A project is a **file map** (`{ "index.html": "...", "style.css": "...", "script.js": "..." }`).
  Each editor pane has **file tabs**. The teacher can add or rename files; students can too, in
  their own projects.
- **Building the preview:** take `index.html` and replace each `<link href="style.css">` and
  `<script src="script.js">` with the matching file's contents inlined. Load the result into
  `<iframe sandbox="allow-scripts allow-modals" srcdoc="…">`.
  - **Never `allow-same-origin`.** User code runs in an opaque origin and cannot reach the app,
    its storage or its connection, so peeking at a student's code is safe.
  - Links to other project `.html` files (multi-page sites) can be handled later.
- **Auto-run** after typing stops (about 500 ms), plus a **Run** button and an auto-run toggle.
- **Console pane** per preview: a small injected script forwards `console.*`, errors and unhandled
  rejections to the parent page via `postMessage`.
- **Teacher preview on student screens:** students re-render the teacher's files locally whenever
  the teacher's preview runs (not on every keystroke).
- **Mirror which file the teacher has open.** When the teacher switches to `script.js`, the
  student's Teacher pane follows (with a "follow teacher" toggle to turn that off).
- Later: guard against infinite loops (a frozen tab).

## 7. Sync protocol (sketch)

JSON over Socket.IO. Message names live in a shared `shared/protocol.js` module used by server and browser.

```
client → server
  join          { roomId, clientId, name?, teacherKey? }
  file:change   { lessonId, owner, path, baseVersion, changes }   // CodeMirror ChangeSet JSON
  file:create / file:rename / file:delete { lessonId, owner, path, ... }
  view          { path, selection }          // teacher only: active file + cursor (throttled)
  run           { lessonId }                 // teacher preview refreshed
  lesson:switch { lessonId }                 // teacher only
  peek:open / peek:close { clientId }        // teacher only
  settings      { blockCopy }             // teacher only; relayed to all
  chat:send     { to: clientId | "teacher" | "all", text }
  hand:raise    { raised }

server → client
  welcome       { you, room, activeLesson, teacherFiles }
  file:change   { lessonId, owner, path, version, changes }
  view / run / lesson:switch / settings  (relayed teacher events)
  join:urls     { urls }          // teacher only: current LAN addresses
  roster        { users: [{clientId, name, online, lastActivity, handRaised}] }   // teacher only
  peek:data     { clientId, files } + live file:change while the peek is open    // teacher only
  chat:msg      { from, to, text, ts }
```

- The server holds the authoritative `{version, text}` for every file. If a client's
  `baseVersion` doesn't match, the server sends a **full snapshot** instead. That one rule makes
  reconnects reliable.
- Teacher edits are sent in batches every 50–100 ms. Student files are sent only
  while the teacher is peeking at that student; the server relays them and keeps nothing.

## 8. Save / restore

| What | Where it's saved | How it's restored |
|------|------------------|-------------------|
| Teacher lesson files | Server (SQLite), continuously | Always there; switch to the lesson |
| Teacher **checkpoints** (named snapshots inside a lesson: "step 1", "step 2", …) | Server | Teacher rolls back, or shows a checkpoint to students |
| Student project (per lesson) | **Student's browser** (IndexedDB), continuously | Same browser, same address; or Open a downloaded `.zip` |
| Portable copies | **Export** a lesson or student project as `.zip` (real `index.html` / `style.css` / `script.js`, which open in any browser) | **Import** the `.zip`, or drop files into a lesson |
| Whole room backup | Copy the SQLite file, or "export room" `.zip` | Import on a new server (laptop → LAN server → cloud) |
| Pane layout | Browser localStorage | Automatic; "reset layout" button |

## 9. UI layout (default; every pane can be docked, resized or floated)

**Teacher**
```
┌─ Lessons ─┬──── My Code [index.html|style.css|script.js] ─┬─── My Preview ───┬─ Students ─┐
│ 01 …      │                                                │                  │ ● Ana   ✋ │
│ 02 …      │                                                ├──── Console ─────┤ ● Ben      │
│▶03 …      │                                                │                  │ ○ Caz      │
│ + new     │                                                │                  ├── Chat ────┤
└───────────┴────────────────────────────────────────────────┴──────────────────┴────────────┘
```
A footer shows the current join URL. Clicking a student opens a **peek** pane (their files + preview, read-only, live).

**Student**
```
┌── Teacher's Code (read-only) [tabs] ──┬── Teacher's Preview ──┐
├──── My Code [tabs] ───────────────────┼───── My Preview ──────┤   + Chat (with teacher) / Console tabs
└───────────────────────────────────────┴───────────────────────┘
```

## 10. Deployment: laptop first, then a server or the cloud

Same code everywhere; only configuration changes (`PORT`, `HOST`, `DATA_DIR`, `PUBLIC_URL`).

**Laptop on the school LAN (phase 1)**
- `node server/index.js` serves the app **and** the realtime connection on **one port** (8080).
- Students can already reach the laptop on this network (confirmed).
- Socket.IO falls back to HTTP long-polling if WebSockets are filtered.
- macOS: allow incoming connections for Node, and stop the laptop sleeping during class.
- **Stable address (required, since student work is saved per address).** Options:
  1. Ask IT for a **DHCP reservation and/or DNS name** for the laptop. Works on every device.
  2. **Bonjour name**, `http://cciadmin-macbook-2.local:8080` (renameable in macOS Sharing
     settings). No server setup, works on Macs and usually Windows, but **Chromebooks may not
     resolve `.local`** (evidence is dated; test it), and the network must pass multicast.
  3. **Cloud hosting** with a real domain. Stable everywhere.
- The on-screen link + QR popup still shows the current IP as a fallback. Work saved under one
  address does not appear under another.
  fixed IP or DNS name from IT would remove the problem altogether and is worth asking for.
- Plain `http://` is fine on the LAN.
- **Capacity:** 30 students is light work for a laptop.

**School LAN server (fallback):** same, run as a service, with a fixed IP or DNS name.

**Cloud (later):** a small VPS or similar behind HTTPS; copy the SQLite file across and set
`PUBLIC_URL`.

## 11. Security notes

- All user code runs in sandboxed, opaque-origin iframes (§6).
- Chat is shown as plain text, never as HTML; length limits and per-connection rate limits apply.
- Server-side checks: only the connection holding `teacherKey` can write teacher files, switch
  lessons, see the students list, peek, or use teacher controls. A student connection can write
  only its own project.
- Limits: file size (e.g. 200 KB), files per project, students per room, message size.
- The only personal data is the optional first name. Student code is not stored on the server.

## 12. Repo layout and build phases

```
teach_code/
  server/        index.js, rooms.js, db.js
  shared/        protocol.js
  web/           index.html, teacher.js, student.js, styles.css
    vendor/      codemirror.js, dockview-core, qrcode  (committed, not rebuilt)
  data/          teach_code.sqlite
  package.json   (only runtime dependency: socket.io)
  ARCHITECTURE.md
```

0. **Setup check** (short): upgrade Node, then a tiny server with a live counter over Socket.IO.
   From a Chromebook and a Windows machine test: does the `.local` name load, WebSocket or
   long-polling, and does browser storage survive sign-out?
1. **MVP**: one room, one lesson, multi-file teacher project broadcast, student read-only mirror +
   own project + previews, no-signup join, link/QR popup, fixed resizable layout, autosave, reconnect.
2. **Lessons and classroom tools**: lessons pane + switching, starter templates, Dockview layout,
   students list, peek, chat, raise hand, console panes, copy-block toggle.
3. **Persistence extras**: checkpoints, zip export/import, room backup.
4. **Polish**: follow-cursor, preview scroll mirroring, loop guard, projector font size and themes,
   multi-page projects.

## 13. Remaining items

- Which stable-address option (§10)? Depends on the `.local` test and what IT will do.
