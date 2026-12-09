# teach_code

Live-coding classroom: you code and preview; students watch read-only next to their own editor and preview.
Plain JavaScript, no build step. Needs Node 22.13+.

## Start

```bash
cd ~/Documents/programing/teach_code
npm install     # first time only
npm start
```

The terminal prints your **teacher link** (keep it private) and the **student links**.
Open the teacher link once; the browser remembers the key and removes it from the address bar.
**Don't project the terminal:** it shows that key, and anyone with it can act as you. Ctrl+C stops the server.
macOS may ask to allow incoming connections for `node`: choose Allow. Keep the laptop awake in class.

## Rooms
The server can hold several separate rooms (say, one per class), each with its own links, lessons and
students. Add one with `npm run new-room`, then restart the server.

## Teacher
- **Lessons**: click to open, **Go live** appears on hover, **⋯** (or right-click) for Rename, Duplicate
  (use as a checkpoint), Set starter, Set default code as starter, Export zip, Hide, Delete. ● = students can reopen it, ○ = hidden.
  Students only see lessons that have been live. Clicking a lesson lets you prepare it privately.
- **Set starter**: the code students begin with in that lesson. Set it *before* going live:
  anyone who has already opened the lesson keeps what they have.
- **Edit default code** (toolbar toggle): opens the room's default files in the editor. New lessons and
  **Set default code as starter** copy from it; existing lessons are unchanged. Students never see it.
- **Students**: click a name to peek (live, read-only). Text you select there is highlighted in
  their editor. **Reset to starter** (in the peek banner) replaces their code for that lesson. 💬 to chat, ✋ to lower a hand.
- **Block copying my code**: applies to students immediately (a deterrent only).
- Students see your cursor and selected text highlighted while "Follow teacher" is on or
  they are viewing the same file.
- **Panels:** the top-bar buttons hide and show Lessons, Students and Chat. A hidden panel's button
  turns amber for raised hands or new messages.
  Unread messages from other students also show on the Chat button and in a bar inside the chat.
- **Wrap lines**: wraps long lines in all your editors. Remembered in this browser.
- **Show join link**: big URL and QR code. Pick an IP address if the `.local` name fails.

## Students
- Type a first name (optional). Work saves automatically **in that browser**, per person and per lesson.
- **Wrap lines** wraps long lines in both editors.
- **Download my work** / **Open work** move or back up the current lesson.
- Work is tied to the exact address used. Always give out the same one (the `.local` link),
  or saved work appears to be missing.
- Prefer Chrome on lab Macs: Safari can delete site data after about 7 days without a visit.
- Names saved on a shared Mac are visible to whoever sits there next, along with their work.

## Loops
An unfinished loop (`while (i < 10)` before you type `i++`) can freeze your preview and every
student's copy of it. Untick **auto-run** while writing loops.

## Your data
Lessons are in `data/teach_code.sqlite`. Copy it to back up or move to another machine
(stop the server first). The room link and teacher key are stored in it too, so deleting `data/` gives you a new link.

Settings: `PORT`, `DATA_DIR`, `PUBLIC_URL` (for a server with a domain name).

## Developing
- `npm run dev` restarts on server changes; reload the page for `web/` changes.
- `npm test` runs a 30-student sync test on a throwaway database.
- `npm run vendor` rebuilds `web/vendor/` (only after upgrading browser libraries).

## Not done yet
Named checkpoints, whole-room export, follow-the-teacher's-cursor, preview scroll mirroring,
infinite-loop guard (a runaway loop freezes the tab), multi-page links between `.html` files,
images and other assets, regenerating the room link, a front page for creating rooms (before others
use it, that needs control over who may create one, limits and HTTPS).
