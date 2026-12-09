import { basicSetup, EditorView, EditorState, Compartment, keymap, indentWithTab, StateField, StateEffect, Decoration, WidgetType, html, css, javascript } from '/vendor/codemirror.js';
import { zipSync, unzipSync, strToU8, strFromU8 } from '/vendor/fflate.js';

/** Tiny DOM builder. Strings become text nodes, never HTML. */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'class') node.className = v;
    else node[k] = v;
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

export const request = (socket, event, payload) =>
  new Promise((resolve, reject) =>
    socket.timeout(8000).emit(event, payload, (err, res) => (err ? reject(new Error('No answer from server')) : res?.error ? reject(new Error(res.error)) : resolve(res))),
  );

export function toast(text) {
  const t = el('div', { class: 'toast' }, text);
  document.body.append(t);
  setTimeout(() => t.remove(), 4000);
}

/** The smallest single replacement that turns a into b. */
export function diff(a, b) {
  if (a === b) return null;
  let from = 0;
  while (from < a.length && from < b.length && a[from] === b[from]) from++;
  let end = 0;
  while (end < a.length - from && end < b.length - from && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return { from, to: a.length - end, insert: b.slice(from, b.length - end) };
}

export const PATH_RE = /^[\w-]{1,40}\.(html|css|js)$/;
const lang = (path) => (path.endsWith('.css') ? css() : path.endsWith('.js') ? javascript() : html());
const order = (paths) => paths.sort((a, b) => (a === 'index.html' ? -1 : b === 'index.html' ? 1 : a.localeCompare(b)));

// ---------- the teacher's cursor, as seen by students ----------
const setRemote = StateEffect.define();
const caret = new (class extends WidgetType {
  toDOM() { return el('span', { class: 'cm-remote-cursor' }); }
})();
const remoteField = StateField.define({
  create: () => Decoration.none,
  update(marks, tr) {
    marks = marks.map(tr.changes);
    for (const effect of tr.effects) {
      if (!effect.is(setRemote)) continue;
      const clamp = (n) => Math.max(0, Math.min(tr.state.doc.length, n | 0));
      const decorations = [];
      for (const [anchor, head] of effect.value) {
        const a = clamp(anchor);
        const h = clamp(head);
        if (a !== h) decorations.push(Decoration.mark({ class: 'cm-remote-selection' }).range(Math.min(a, h), Math.max(a, h)));
        decorations.push(Decoration.widget({ widget: caret, side: 1 }).range(h));
      }
      marks = Decoration.set(decorations, true);
    }
    return marks;
  },
  provide: (field) => EditorView.decorations.from(field),
});

// ---------- word wrap (one setting for every editor in this browser) ----------
let wrapOn = localStorage.getItem('tc:wrap') === '1';
const workspaces = new Set();
const wrapExt = () => (wrapOn ? EditorView.lineWrapping : []);

/** File tabs plus one CodeMirror view. Each file keeps its own state (and undo history). */
export class Workspace {
  constructor({ readOnly = false, onChange, onSelect, onCursor, onAdd, onDelete } = {}) {
    Object.assign(this, { readOnly, onChange, onSelect, onCursor, onAdd, onDelete });
    this.remote = null; // {path, ranges}
    this.states = new Map();
    this.active = null;
    this.copyBlocked = false;
    this.guard = new Compartment();
    this.wrapper = new Compartment();
    workspaces.add(this);
    this.tabs = el('div', { class: 'tabs' });
    this.host = el('div', { class: 'editor' });
    this.el = el('div', { class: `workspace${readOnly ? ' readonly' : ''}` }, this.tabs, this.host);
    this.view = new EditorView({
      parent: this.host,
      dispatch: (tr) => {
        this.view.update([tr]);
        if (!this.active) return;
        this.states.set(this.active, this.view.state);
        if (tr.docChanged && !this.silent) this.onChange?.(this.active);
        if ((tr.docChanged || tr.selection) && !this.silent) this.onCursor?.();
      },
    });
  }

  guardExt() {
    if (!this.copyBlocked) return [];
    const block = (e) => {
      e.preventDefault();
      toast('Copying is turned off. Type it yourself!');
      return true;
    };
    return EditorView.domEventHandlers({ copy: block, cut: block, dragstart: block });
  }

  createState(path, text) {
    return EditorState.create({
      doc: text,
      extensions: [
        this.guard.of(this.guardExt()),
        this.wrapper.of(wrapExt()),
        basicSetup,
        remoteField,
        keymap.of([indentWithTab]),
        lang(path),
        this.readOnly ? EditorState.readOnly.of(true) : [],
      ],
    });
  }

  setCopyBlocked(on) {
    if (on === this.copyBlocked) return;
    this.copyBlocked = on;
    for (const [path, state] of this.states) this.states.set(path, state.update({ effects: this.guard.reconfigure(this.guardExt()) }).state);
    if (this.active) this.view.setState(this.states.get(this.active));
  }

  applyWrap() {
    const effects = this.wrapper.reconfigure(wrapExt());
    for (const [path, state] of this.states) if (path !== this.active) this.states.set(path, state.update({ effects }).state);
    // dispatch rather than setState, so the open file keeps its scroll position
    this.view.dispatch({ effects });
  }

  /** Replace the whole project. */
  setFiles(files) {
    this.states = new Map(Object.entries(files).map(([p, t]) => [p, this.createState(p, t)]));
    const next = this.states.has(this.active) ? this.active : order([...this.states.keys()])[0];
    this.active = null;
    if (next) this.show(next);
    else this.renderTabs();
  }

  /** Create or update one file without reporting it as a local edit. */
  setText(path, text) {
    const state = this.states.get(path);
    if (!state) {
      this.states.set(path, this.createState(path, text));
      if (!this.active) this.show(path);
      else this.renderTabs();
      return;
    }
    const change = diff(state.doc.toString(), text);
    if (!change) return;
    if (path === this.active) {
      this.silent = true;
      this.view.dispatch({ changes: change });
      this.silent = false;
    } else this.states.set(path, state.update({ changes: change }).state);
  }

  removeFile(path) {
    if (!this.states.delete(path)) return;
    if (this.active === path) {
      this.active = null;
      const next = order([...this.states.keys()])[0];
      if (next) return this.show(next);
    }
    this.renderTabs();
  }

  show(path) {
    if (!this.states.has(path)) return;
    this.active = path;
    this.view.setState(this.states.get(path));
    this.renderTabs();
    this.paintRemote();
    this.onCursor?.();
  }

  /** Cursor and selections as [[anchor, head], ...] */
  ranges() {
    return this.view.state.selection.ranges.slice(0, 20).map((r) => [r.anchor, r.head]);
  }

  /** Highlight someone else's cursor. With scroll, keep it in view. */
  showRemote(path, ranges, scroll) {
    this.remote = { path, ranges };
    this.paintRemote(scroll);
  }

  paintRemote(scroll) {
    if (!this.active) return;
    const ranges = this.remote?.path === this.active ? this.remote.ranges : [];
    const effects = [setRemote.of(ranges)];
    if (scroll && ranges.length) effects.push(EditorView.scrollIntoView(Math.max(0, Math.min(this.view.state.doc.length, ranges[0][1])), { y: 'nearest' }));
    this.view.dispatch({ effects });
  }

  text(path) {
    return this.states.get(path)?.doc.toString();
  }

  files() {
    return Object.fromEntries(order([...this.states.keys()]).map((p) => [p, this.text(p)]));
  }

  renderTabs() {
    this.tabs.replaceChildren(
      ...order([...this.states.keys()]).map((path) =>
        el(
          'span',
          { class: `tab${path === this.active ? ' on' : ''}` },
          el('button', { onclick: () => { this.show(path); this.onSelect?.(path); } }, path),
          this.onDelete && path === this.active && path !== 'index.html'
            ? el('button', { class: 'x', title: 'Delete file', onclick: () => confirm(`Delete ${path}?`) && this.onDelete(path) }, '×')
            : null,
        ),
      ),
      this.onAdd
        ? el('button', {
            class: 'add',
            title: 'New file',
            onclick: () => {
              const path = prompt('New file name (ending in .html, .css or .js):')?.trim();
              if (!path) return;
              if (!PATH_RE.test(path)) return toast('Use letters, numbers, - or _ and end in .html, .css or .js');
              if (this.states.has(path)) return toast('That file already exists');
              this.onAdd(path);
            },
          }, '+')
        : '',
      this.readOnly ? el('span', { class: 'badge' }, 'read-only') : '',
    );
  }
}

// ---------- preview ----------
const SHIM = `<script>(()=>{
let n=0,t=0;const send=(level,args)=>{const now=Date.now();if(now-t>1000){t=now;n=0}if(++n>200)return;parent.postMessage({tc:1,level,text:args.map(a=>{
  if(typeof a==='string')return a; if(a instanceof Error)return a.stack||String(a);
  try{const j=JSON.stringify(a);return j===undefined?String(a):j}catch{return String(a)}}).join(' ').slice(0,2000)},'*')};
for(const l of ['log','info','warn','error','debug']){const o=console[l].bind(console);console[l]=(...a)=>{o(...a);send(l,a)}}
addEventListener('error',e=>send('error',[e.message+(e.lineno?' (line '+e.lineno+')':'')]));
addEventListener('unhandledrejection',e=>send('error',['Unhandled promise rejection: '+e.reason]));
})()</scr` + `ipt>`;

/** Inline the project's own CSS and JS into index.html. */
export function buildPage(files) {
  const has = (name) => Object.hasOwn(files, name.replace(/^\.\//, ''));
  const get = (name) => files[name.replace(/^\.\//, '')];
  let page = files['index.html'] ?? '';
  page = page.replace(/<link\b[^>]*?\bhref\s*=\s*["']([^"']+)["'][^>]*>/gi, (tag, href) =>
    has(href) && href.endsWith('.css') ? `<style>\n${get(href).replace(/<\/style/gi, '<\\/style')}\n</style>` : tag,
  );
  const deferred = [];
  page = page.replace(/<script\b([^>]*?)\bsrc\s*=\s*["']([^"']+)["']([^>]*)>\s*<\/script>/gi, (tag, before, src, after) => {
    if (!has(src)) return tag;
    const attrs = `${before} ${after}`;
    const body = get(src).replace(/<\/script/gi, '<\\/script');
    if (/\btype\s*=\s*["']module/i.test(attrs)) return `<script type="module">\n${body}\n</script>`;
    const script = `<script>\n${body}\n</script>`;
    // Inline scripts ignore "defer", so move them to the end of the page instead.
    if (!/\bdefer\b/i.test(attrs)) return script;
    deferred.push(script);
    return '';
  });
  if (deferred.length) {
    const end = page.toLowerCase().lastIndexOf('</body>');
    const at = end < 0 ? page.length : end;
    page = page.slice(0, at) + deferred.join('\n') + page.slice(at);
  }
  const head = page.match(/<head(\s[^>]*)?>/i) || page.match(/<!doctype[^>]*>/i);
  const at = head ? head.index + head[0].length : 0;
  return page.slice(0, at) + SHIM + page.slice(at);
}

/** A sandboxed preview and its console. User code never gets allow-same-origin. */
export class Preview {
  constructor(getFiles, { onRun } = {}) {
    Object.assign(this, { getFiles, onRun });
    this.auto = el('input', { type: 'checkbox', checked: true });
    this.holder = el('div', { class: 'frame' });
    this.log = el('div', { class: 'log' });
    this.el = el('div', { class: 'preview' },
      el('div', { class: 'bar' },
        el('button', { onclick: () => this.run() }, '▶ Run'),
        el('label', {}, this.auto, ' auto-run')),
      this.holder);
    this.consoleEl = el('div', { class: 'console' },
      el('div', { class: 'bar' }, el('button', { onclick: () => this.log.replaceChildren() }, 'Clear')),
      this.log);
    addEventListener('message', (e) => {
      if (!this.frame || e.source !== this.frame.contentWindow || e.data?.tc !== 1) return;
      const line = el('div', { class: `line ${String(e.data.level)}` }, String(e.data.text));
      this.log.append(line);
      while (this.log.childElementCount > 300) this.log.firstChild.remove();
      this.log.scrollTop = this.log.scrollHeight;
    });
  }

  run() {
    clearTimeout(this.timer);
    const frame = el('iframe', { title: 'preview' });
    frame.setAttribute('sandbox', 'allow-scripts allow-modals allow-forms allow-popups');
    const files = this.getFiles();
    frame.srcdoc = buildPage(files);
    this.onTitle?.(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(files['index.html'] ?? '')?.[1].replace(/\s+/g, ' ').trim() || null);
    this.log.replaceChildren();
    this.holder.replaceChildren(frame);
    this.frame = frame;
    this.onRun?.();
  }

  schedule(delay = 700) {
    clearTimeout(this.timer);
    if (this.auto.checked) this.timer = setTimeout(() => this.run(), delay);
  }
}

// ---------- layout ----------
/**
 * Dockable panes. panels: [{id, title, element, position?, width?, height?}]
 * The layout is remembered in this browser.
 */
export function makeDock(container, panels, storageKey) {
  const { createDockview, themeLight } = window['dockview-core'];
  const elements = new Map(panels.map((p) => [p.id, p.element]));
  const api = createDockview(container, {
    theme: themeLight,
    defaultRenderer: 'always', // keeps previews from reloading when tabs change
    createComponent: ({ id }) => {
      const tone = panels.find((p) => p.id === id)?.tone;
      const element = el('div', { class: `pane${tone ? ` tone-${tone}` : ''}` });
      return { element, init: () => { const body = elements.get(id); if (body) element.append(body); } };
    },
    createTabComponent: ({ name }) => {
      if (name === 'peek') {
        // Own tab so it can be coloured; keeps a close button.
        const label = el('span', {});
        let panel;
        const close = el('button', { title: 'Stop peeking', onpointerdown: (e) => e.preventDefault(), onclick: () => panel.close() }, '×');
        const element = el('div', { class: 'fixed-tab peek-tab' }, label, close);
        return { element, init: ({ title, api: tabApi }) => {
          panel = tabApi;
          label.textContent = title;
          tabApi.onDidTitleChange((e) => (label.textContent = e.title));
        } };
      }
      if (name !== 'fixed') return undefined;
      const element = el('div', { class: 'fixed-tab' });
      return { element, init: ({ title, api: tabApi }) => {
        const tone = panels.find((p) => p.id === tabApi.id)?.tone;
        if (tone) element.classList.add(`tone-${tone}`);
        element.textContent = title;
        tabApi.onDidTitleChange((e) => (element.textContent = e.title));
      } };
    },
  });
  const defaults = () => {
    for (const p of panels) {
      api.addPanel({
        id: p.id, component: p.id, tabComponent: 'fixed', title: p.title,
        position: p.position, initialWidth: p.width, initialHeight: p.height, inactive: p.inactive,
      });
    }
    // Sizes are applied once every pane exists, so later splits don't undo them.
    for (const p of [...panels].sort((a, b) => (a.sizeLast ? 1 : 0) - (b.sizeLast ? 1 : 0))) if (p.width || p.height) api.getPanel(p.id).api.setSize({ width: p.width, height: p.height });
  };
  let restored = false;
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (saved && panels.every((p) => saved.panels?.[p.id])) {
      api.fromJSON(saved);
      restored = true;
    }
  } catch { api.clear(); }
  if (!restored) { api.clear(); defaults(); }
  const save = () => {
    const layout = api.toJSON();
    // Temporary panes (peek) are not remembered.
    if (Object.keys(layout.panels).every((id) => elements.has(id) && id !== 'peek'))
      localStorage.setItem(storageKey, JSON.stringify(layout));
  };
  api.onDidLayoutChange(save);
  // Iframes swallow mouse events, which breaks dragging and resizing.
  addEventListener('pointerdown', (e) => {
    if (e.target.closest?.('.dv-sash, .dv-tab, .dv-tabs-and-actions-container, .dv-resize-container')) document.body.classList.add('dragging');
  }, true);
  for (const ev of ['pointerup', 'pointercancel', 'dragend', 'drop']) addEventListener(ev, () => document.body.classList.remove('dragging'), true);

  return {
    api,
    elements,
    isShown: (id) => api.getPanel(id)?.group.api.isVisible ?? false,
    /** Hide or show the area holding a side pane, keeping the arrangement. */
    setShown(id, shown, hideable) {
      const group = api.getPanel(id)?.group;
      if (!group) return;
      if (!shown && group.panels.some((p) => !hideable.includes(p.id)))
        return toast('That pane shares a tab area with your code or preview. Drag it out first.');
      // Side panes keep their own widths; only code and preview grow or shrink.
      // Dockview forgets hidden sizes on reload, so we keep them.
      const sizesKey = `${storageKey}:sizes`;
      let sizes = {};
      try { sizes = JSON.parse(localStorage.getItem(sizesKey)) || {}; } catch { /* start fresh */ }
      const visible = () => hideable.filter((other) => this.isShown(other));
      const stacked = (g) => hideable.some((other) => {
        const o = api.getPanel(other)?.group;
        return o && o !== g && o.api.isVisible && Math.abs(o.element.getBoundingClientRect().left - g.element.getBoundingClientRect().left) < 5;
      });
      for (const other of visible()) {
        const g = api.getPanel(other).group;
        sizes[other] = { ...sizes[other], width: g.api.width };
        if (stacked(g)) sizes[other].height = g.api.height; // a lone pane's full height isn't worth keeping
      }
      localStorage.setItem(sizesKey, JSON.stringify(sizes));
      group.api.setVisible(shown);
      if (shown) api.getPanel(id).api.setActive();
      for (const other of visible()) if (sizes[other]) api.getPanel(other).group.api.setSize({ width: sizes[other].width });
      for (const other of visible()) {
        const g = api.getPanel(other).group;
        if (sizes[other]?.height && stacked(g)) g.api.setSize({ height: sizes[other].height });
      }
      save();
    },
    reset() { localStorage.removeItem(storageKey); localStorage.removeItem(`${storageKey}:sizes`); location.reload(); },
  };
}

export function fontButtons() {
  const apply = (size) => {
    document.documentElement.style.setProperty('--code-size', `${size}px`);
    localStorage.setItem('tc:font', size);
  };
  let size = Number(localStorage.getItem('tc:font')) || 14;
  apply(size);
  const step = (d) => apply((size = Math.min(32, Math.max(10, size + d))));
  return el('span', {}, el('button', { title: 'Smaller code', onclick: () => step(-2) }, 'A−'), el('button', { title: 'Bigger code', onclick: () => step(2) }, 'A+'));
}

export function wrapButton() {
  const button = el('button', {
    title: 'Wrap long lines in the editors',
    onclick: () => {
      wrapOn = !wrapOn;
      localStorage.setItem('tc:wrap', wrapOn ? '1' : '0');
      for (const workspace of workspaces) workspace.applyWrap();
      show();
    },
  }, 'Wrap lines');
  const show = () => {
    button.className = `toggle${wrapOn ? ' on' : ''}`;
    button.setAttribute('aria-pressed', wrapOn);
  };
  show();
  return button;
}

// ---------- zip ----------
export function downloadZip(name, files) {
  const data = zipSync(Object.fromEntries(Object.entries(files).map(([p, t]) => [p, strToU8(t)])));
  const url = URL.createObjectURL(new Blob([data], { type: 'application/zip' }));
  el('a', { href: url, download: `${name.replace(/[^\w -]+/g, '').trim() || 'project'}.zip` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function pickZip(onFiles) {
  const input = el('input', {
    type: 'file', accept: '.zip',
    onchange: async () => {
      try {
        const file = input.files[0];
        if (file.size > 2e6) throw new Error('That zip is too large');
        const files = {};
        for (const [path, bytes] of Object.entries(unzipSync(new Uint8Array(await file.arrayBuffer())))) {
          const name = path.split('/').pop();
          if (!path.startsWith('__MACOSX') && PATH_RE.test(name)) files[name] = strFromU8(bytes);
        }
        if (!Object.hasOwn(files, 'index.html')) throw new Error('The zip has no index.html');
        onFiles(files, file.name.replace(/\.zip$/i, ''));
      } catch (err) { toast(err.message); }
    },
  });
  input.click();
}

// ---------- chat ----------
/** Message text with web addresses made clickable. Only http(s); everything else stays plain text. */
export function linkify(text) {
  return text.split(/(\b(?:https?:\/\/|www\.)[^\s<>"']+)/gi).flatMap((part, i) => {
    if (i % 2 === 0) return [part];
    // Leave sentence punctuation, and any unmatched closing bracket, outside the link.
    let url = part;
    const count = (c) => url.split(c).length - 1;
    for (;;) {
      const last = url.at(-1);
      const open = { ')': '(', ']': '[', '}': '{' }[last];
      if (!'.,;:!?'.includes(last) && !(open && count(last) > count(open))) break;
      url = url.slice(0, -1);
    }
    const href = /^www\./i.test(url) ? `https://${url}` : url;
    if (!URL.canParse(href)) return [part];
    return [el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, url), part.slice(url.length)];
  });
}

export class Chat {
  constructor(onSend) {
    this.list = el('div', { class: 'log' });
    this.input = el('input', { type: 'text', placeholder: 'Message…', maxLength: 2000 });
    this.header = el('div', { class: 'bar' });
    this.el = el('div', { class: 'chat' }, this.header, this.list,
      el('form', {
        onsubmit: (e) => {
          e.preventDefault();
          const text = this.input.value.trim();
          if (!text) return;
          onSend(text);
          this.input.value = '';
        },
      }, this.input, el('button', {}, 'Send')));
  }
  line(who, text, mine) {
    return el('div', { class: `line${mine ? ' mine' : ''}` }, el('b', {}, `${who}: `), ...linkify(text));
  }
  add(who, text, mine) {
    this.list.append(this.line(who, text, mine));
    this.list.scrollTop = this.list.scrollHeight;
  }
}
