import { changeRow, el, inline, markdown } from './markdown.js';
import { createNetwork } from './network.js';

const $ = (id) => document.getElementById(id);
const DRAWINGS = {
  home: 'M4 11.5 12 5l8 6.5M6 10v9h12v-9M10 19v-5h4v5',
  inbox: 'M4 13.5 6.5 6h11l2.5 7.5V18a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zM4 13.5h4.5l1.2 2.2h4.6l1.2-2.2H20',
  notes: 'M7 4h7l4 4v11a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM14 4v4h4M9 12.5h6M9 16h4',
  folder: 'M4 7.5a1 1 0 0 1 1-1h4.2l1.8 2H19a1 1 0 0 1 1 1V17a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z',
  connections: 'M9 8V4M15 8V4M6.5 8h11v3.5a5.5 5.5 0 0 1-11 0zM12 17v3',
  search: 'M11 17a6 6 0 1 0 0-12 6 6 0 0 0 0 12zM15.5 15.5 20 20',
  back: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
};
const icon = (name) => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', DRAWINGS[name]);
  svg.append(path);
  return svg;
};

const drafts = new Map(); // id -> { changes, preview, editing, rejecting }
let state;
let shown = '';
let current; // id of the suggestion on screen
let opened; // the note on screen: { path, text, version }
const edits = new Map(); // path -> { text, version, before, leaving }, for the notes in edit mode
let change; // the approved change on screen
let query = '';
let results = [];
let busy = false;
let timer;

// ---- Talking to the server
async function call(path, body) {
  let response;
  try {
    response = await fetch(path, {
      redirect: 'manual',
      ...(body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
  } catch {
    throw new Error(
      location.hostname === 'localhost'
        ? "Memoria isn't running. Open the Memoria app and try again."
        : "Memoria can't be reached. Check your internet connection.",
    );
  }
  // Online, Cloudflare answers with its login page once the login has run out.
  if (response.type === 'opaqueredirect')
    throw new Error('Your login has run out. Copy any unsaved text, then reload the page.');
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

function say(message) {
  $('status').textContent = message;
  clearTimeout(timer);
  timer = setTimeout(() => ($('status').textContent = ''), 5000);
}

async function act(work) {
  if (busy) return;
  busy = true;
  try {
    await work();
  } catch (error) {
    say(error.message);
  } finally {
    busy = false;
  }
}

async function refresh() {
  const next = await call('api/state');
  const text = JSON.stringify(next);
  if (text === shown) return;
  shown = text;
  const place = state?.waiting.findIndex((item) => item.id === current) ?? 0;
  state = next;
  for (const id of drafts.keys()) if (!state.waiting.some((item) => item.id === id)) drafts.delete(id);
  if (!state.waiting.some((item) => item.id === current))
    current = state.waiting[Math.min(Math.max(place, 0), state.waiting.length - 1)]?.id;
  await show();
}

// ---- Addresses, so that the back button works
const address = (...parts) => `#/${parts.map(encodeURIComponent).join('/')}`;
const route = () => location.hash.slice(2).split('/').map(decodeURIComponent);
const noteAddress = (name) => {
  const wanted = name.split('/').at(-1).toLowerCase();
  const note = state.notes.find((entry) => entry.name.toLowerCase() === wanted);
  return note && address('note', note.path);
};

// ---- Small pieces
const day = (value) =>
  value && !Number.isNaN(Date.parse(value))
    ? new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
    : '';
const moment = (value) =>
  Number.isNaN(Date.parse(value))
    ? ''
    : new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
/** "01-Career" is sorted by its number but shown as "Career". */
const title = (folder) => folder.replace(/^\d+[-_ ]+/, '') || 'General';
const folderOf = (path) => path.split('/').slice(0, -1);
/** "Projects > Plant Watering Robot" */
const fullName = (path) => `${title(folderOf(path)[0] ?? '')} > ${path.split('/').at(-1).replace(/\.md$/, '')}`;
const heading = (text) => el('h1', { tabIndex: -1 }, text);
const block = (name, ...lines) =>
  el('section', { className: 'block' }, name && el('h2', {}, name), el('div', { className: 'group' }, lines));
const line = (href, name, detail, drawing) =>
  el('a', { className: 'line', href }, drawing && icon(drawing), el('div', {}, name, detail), icon('next'));
const noteLine = (note, detail) =>
  line(address('note', note.path), note.name, detail && el('div', { className: 'quiet' }, detail));

/** Top-level folders. The ones that chats can add to come first, supporting folders after them. */
function folders() {
  const found = new Map();
  for (const note of state.notes) {
    const name = folderOf(note.path)[0] ?? '';
    const folder = found.get(name) ?? { name, notes: [], editable: false };
    folder.notes.push(note);
    folder.editable ||= note.editable;
    found.set(name, folder);
  }
  return [...found.values()].sort(
    (a, b) => b.editable - a.editable || (a.name === '') - (b.name === '') || a.name.localeCompare(b.name),
  );
}
const folderLines = () =>
  folders().map((folder) =>
    line(
      address('folder', folder.name),
      title(folder.name),
      el('div', { className: 'quiet' }, plural(folder.notes.length, 'note')),
      'folder',
    ),
  );

const clashes = () => state.sync?.clashes ?? [];
const toReview = () => state.waiting.length + clashes().length;

// ---- Home
const SHOWN_PROBLEMS = 6;
function home() {
  const count = toReview();
  const links = new Set(
    state.notes.flatMap((note) =>
      note.links.filter((to) => to !== note.name).map((to) => [note.name, to].sort().join('\n')),
    ),
  ).size;
  const recent = state.notes
    .filter((note) => note.updated)
    .sort((a, b) => b.updated.localeCompare(a.updated) || a.name.localeCompare(b.name));
  return el(
    'div',
    { className: 'view' },
    el(
      'header',
      {},
      heading(
        count
          ? `${plural(count, clashes().length ? 'thing' : 'suggestion')} to review`
          : state.problems.length
            ? 'Nothing to review'
            : 'Everything is up to date',
      ),
      el(
        'p',
        { className: 'quiet' },
        `${plural(state.notes.length, 'note')} and ${plural(links, 'link')} in your knowledge bank`,
      ),
      count > 0 &&
        el('div', { className: 'actions' }, el('a', { className: 'pill main', href: address('inbox') }, 'Review')),
    ),
    state.problems.length > 0 &&
      block(
        'Worth fixing',
        state.problems.slice(0, SHOWN_PROBLEMS).map(({ path, text }) => {
          const note = state.notes.find((entry) => entry.path === path);
          return noteLine(note, text);
        }),
        state.problems.length > SHOWN_PROBLEMS &&
          el('div', { className: 'line quiet' }, `And ${state.problems.length - SHOWN_PROBLEMS} more`),
      ),
    recent.length > 0 &&
      block(
        'Recently updated',
        recent.slice(0, 6).map((note) => noteLine(note, day(note.updated))),
      ),
    el('div', { className: 'phone' }, block('Folders', folderLines())),
  );
}

// ---- Notes
function resultLines() {
  const seen = new Set();
  const lines = results
    .filter(({ path }) => !seen.has(path) && seen.add(path))
    .flatMap(({ path, section, excerpt }) => {
      const note = state.notes.find((entry) => entry.path === path);
      if (!note) return [];
      const plain = excerpt
        .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
        .replace(/[*`>#|]|^\s*[-+]\s/gm, ' ')
        .replace(/\s+/g, ' ');
      return line(
        address('note', path),
        note.name,
        el(
          'div',
          { className: 'quiet' },
          section && section.replaceAll(' > ', ', '),
          el('div', { className: 'excerpt' }, plain),
        ),
      );
    });
  return lines.length
    ? block('Results', lines)
    : block('', el('div', { className: 'line quiet' }, 'Nothing found. Try other words, or browse the folders.'));
}

function notes() {
  const list = el('div', {});
  const fill = () => list.replaceChildren(query.trim() ? resultLines() : block('Folders', folderLines()));
  const input = el('input', {
    type: 'search',
    placeholder: 'Search your notes',
    ariaLabel: 'Search your notes',
    value: query,
  });
  input.oninput = async () => {
    const asked = (query = input.value);
    try {
      const found = asked.trim() ? await call('api/search', { query: asked }) : [];
      if (asked !== query) return; // an older, slower answer
      results = found;
      fill();
    } catch (error) {
      say(error.message);
    }
  };
  fill();
  return el(
    'div',
    { className: 'view' },
    heading('Notes'),
    el('div', { className: 'search' }, icon('search'), input),
    list,
  );
}

function folder(name) {
  const inside = state.notes.filter((note) => (folderOf(note.path)[0] ?? '') === name);
  const groups = Map.groupBy(inside, (note) => folderOf(note.path).slice(1).map(title).join(', '));
  return el(
    'div',
    { className: 'view' },
    el(
      'header',
      {},
      el('nav', { className: 'crumbs quiet', ariaLabel: 'Location' }, el('a', { href: address('notes') }, 'Notes')),
      heading(title(name)),
    ),
    inside.length
      ? [...groups]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([group, list]) =>
            block(
              group,
              list.map((note) => noteLine(note, day(note.updated))),
            ),
          )
      : block('', el('div', { className: 'line quiet' }, 'This folder has no notes.')),
  );
}

function noteEditor(entry, draft) {
  const stop = () => {
    edits.delete(entry.path);
    render();
  };
  const text = el('textarea', { className: 'page', value: draft.text, ariaLabel: `Text of ${entry.name}` });
  text.oninput = () => (draft.text = text.value);
  const save = () =>
    act(async () => {
      await call('api/edit', { path: entry.path, text: draft.text, version: draft.version });
      edits.delete(entry.path);
      shown = ''; // fetch the note again even if nothing changed
      await refresh();
      say(draft.text === draft.before ? 'Nothing to save' : 'Saved');
    });
  const cancel = () => {
    if (draft.text === draft.before) return stop();
    draft.leaving = true;
    render();
  };
  return [
    el('p', { className: 'quiet' }, '# starts a heading, - a list item, **text** is bold and [[Note name]] is a link.'),
    text,
    el(
      'div',
      { className: 'actions floating' },
      draft.leaving
        ? [
            el('span', { className: 'quiet' }, 'Discard your changes?'),
            el('button', { className: 'pill', onclick: stop }, 'Discard'),
            el(
              'button',
              {
                className: 'pill',
                onclick: () => {
                  draft.leaving = false;
                  render();
                },
              },
              'Keep editing',
            ),
          ]
        : [
            el('button', { className: 'pill main', onclick: save }, 'Save'),
            el('button', { className: 'pill', onclick: cancel }, 'Cancel'),
          ],
    ),
  ];
}

function note() {
  const entry = state.notes.find(({ path }) => path === opened?.path);
  if (!entry)
    return el(
      'div',
      { className: 'view reading' },
      heading('This note is gone'),
      el(
        'p',
        {},
        'It may have been moved or renamed. ',
        el('a', { className: 'link', href: address('notes') }, 'Browse your notes'),
      ),
    );
  const [top, ...rest] = folderOf(entry.path);
  const text = opened.text.replace(/^#\s+.*\n?/, ''); // the name is already the heading
  const linked = state.notes.filter(
    (other) => other !== entry && (entry.links.includes(other.name) || other.links.includes(entry.name)),
  );
  const status = entry.status && entry.status[0].toUpperCase() + entry.status.slice(1);
  const updated = day(entry.updated);
  const draft = edits.get(entry.path);
  const edit = () => {
    edits.set(entry.path, { text: opened.text, before: opened.text, version: opened.version });
    render();
    const area = document.querySelector('textarea');
    area.setSelectionRange(0, 0);
    area.focus({ preventScroll: true });
  };
  return el(
    'div',
    { className: 'view reading' },
    el(
      'header',
      {},
      el(
        'nav',
        { className: 'crumbs quiet', ariaLabel: 'Location' },
        el('a', { href: address('notes') }, 'Notes'),
        icon('next'),
        el('a', { href: address('folder', top ?? '') }, title(top ?? '')),
        rest.map((part) => [icon('next'), title(part)]),
      ),
      el(
        'div',
        { className: 'top' },
        heading(entry.name),
        !draft && el('button', { className: 'pill', onclick: edit }, 'Edit'),
      ),
      (status || updated) &&
        el(
          'p',
          { className: 'quiet' },
          [status, updated && `${status ? 'updated' : 'Updated'} ${updated}`].filter(Boolean).join(', '),
        ),
    ),
    draft ? noteEditor(entry, draft) : el('article', { className: 'prose' }, markdown(text, noteAddress)),
    !draft &&
      linked.length > 0 &&
      block(
        'Linked notes',
        linked.map((other) => noteLine(other, title(folderOf(other.path)[0] ?? ''))),
      ),
  );
}

// ---- Inbox
const sheet = (changed) =>
  el(
    'div',
    { className: 'change' },
    el('a', { className: 'quiet', href: address('note', changed.path) }, fullName(changed.path)),
    changed.isNew && el('p', { className: 'new' }, 'New note'),
    // Line by line, because the formatted view leaves out link addresses and parts of code blocks.
    changed.rows.map(changeRow),
    changed.metadata.length > 0 &&
      el(
        'details',
        { open: 'version' in changed }, // in a sync, more than the source and date can differ
        el('summary', {}, 'version' in changed ? 'Metadata' : 'Source and date'),
        changed.metadata.map(changeRow),
      ),
  );

function editor(item, draft) {
  const field = (name, control) => el('label', {}, name, control);
  const choose = (options, value, onchange) => {
    const select = el(
      'select',
      {},
      ['', ...options].map((option) => el('option', { value: option, selected: option === value }, option || 'Choose')),
    );
    select.onchange = () => onchange(select.value);
    return select;
  };
  const forms = draft.changes.map((change, index) => {
    const text = el('textarea', { value: change.text });
    text.oninput = () => (change.text = text.value);
    const options = state.notes.filter((entry) => entry.editable);
    const known = options.find((entry) => entry.name === change.note);
    const add = change.action === 'add';
    const create = change.action === 'create';
    if (known && !known.sections.length) change.section = undefined; // the text goes at the end
    const name = create && el('input', { className: 'plain', value: change.note, maxLength: 100 });
    if (create) name.oninput = () => (change.note = name.value);
    const folders = [
      ...new Set(
        state.notes
          .filter((entry) => entry.editable)
          .map((entry) => folderOf(entry.path).join('/'))
          .filter(Boolean),
      ),
    ].sort();
    // Only for text that the AI tool didn't place itself.
    const swap =
      draft.unplaced &&
      el(
        'div',
        {},
        el(
          'button',
          {
            className: 'pill',
            onclick: () => {
              Object.assign(
                change,
                create
                  ? { action: 'add', note: '', section: '', folder: undefined }
                  : { action: 'create', note: item.title, section: undefined },
              );
              render();
            },
          },
          create ? 'Add to an existing note' : 'Make a new note',
        ),
      );
    return el(
      'fieldset',
      {},
      swap,
      create && field('Name', name),
      create &&
        field(
          'Folder',
          choose(
            folders,
            folders.find((folder) => folder.toLowerCase() === change.folder?.toLowerCase()),
            (value) => (change.folder = value),
          ),
        ),
      add &&
        field(
          'Note',
          choose(
            options.map((entry) => entry.name),
            known?.name,
            (value) => {
              change.note = value;
              change.section = '';
              render();
            },
          ),
        ),
      add &&
        known?.sections.length !== 0 &&
        field(
          'Section',
          choose(known?.sections ?? [], change.section, (value) => (change.section = value)),
        ),
      field(create ? 'Text' : add ? 'Text to add' : `New text in ${change.note}`, text),
      draft.changes.length > 1 &&
        el(
          'div',
          {},
          el(
            'button',
            {
              className: 'pill',
              onclick: () => {
                draft.changes.splice(index, 1);
                render();
              },
            },
            'Leave out this change',
          ),
        ),
    );
  });
  return [
    forms,
    el(
      'div',
      { className: 'actions' },
      el(
        'button',
        {
          className: 'pill main',
          onclick: () =>
            act(async () => {
              draft.preview = await call('api/preview', { id: item.id, changes: draft.changes });
              draft.editing = false;
              render();
            }),
        },
        'Show the result',
      ),
      el(
        'button',
        {
          className: 'pill',
          onclick: () => {
            drafts.delete(item.id);
            render();
          },
        },
        'Discard my edits',
      ),
    ),
  ];
}

function startEditing(item) {
  const before = drafts.get(item.id);
  const changes = structuredClone(before?.changes ?? item.changes);
  if (!changes.length)
    changes.push({
      action: 'add',
      note: state.notes.find((entry) => entry.name === item.note)?.name ?? '',
      section: '',
      text: item.text,
    });
  // The section may be given in short form, but the list shows full names.
  for (const change of changes) {
    const sections = state.notes.find((entry) => entry.name === change.note)?.sections ?? [];
    if (change.section && !sections.includes(change.section))
      change.section =
        sections.find((name) => name.split(' > ').at(-1).toLowerCase() === change.section.toLowerCase()) ?? '';
  }
  drafts.set(item.id, { changes, preview: before?.preview, editing: true, unplaced: !item.changes.length });
  render();
}

/** Related lines of a suggestion, folded away under a summary. */
const lineList = (lines, summary) =>
  lines?.length > 0 &&
  el(
    'details',
    { className: 'quiet' },
    el('summary', {}, summary(plural(lines.length, 'related line'))),
    lines.map(({ place, line }) =>
      el(
        'div',
        { className: 'line' },
        el(
          'div',
          {},
          place,
          el('div', { className: 'quiet' }, inline(line.replace(/^\s*[-*+]\s+/, ''), noteAddress, true)),
        ),
      ),
    ),
  );

function suggestion(item) {
  const count = state.waiting.length;
  const index = state.waiting.indexOf(item);
  const draft = drafts.get(item.id);
  const preview = draft?.preview ?? item.preview;
  const problem = draft?.preview ? undefined : item.problem;
  const move = (by, drawing, name) =>
    el(
      'button',
      {
        className: 'round',
        ariaLabel: name,
        title: name,
        onclick: () => {
          current = state.waiting[(index + by + count) % count].id;
          render();
        },
      },
      icon(drawing),
    );
  const reject = () =>
    act(async () => {
      await call('api/reject', { id: item.id });
      await refresh();
      say('Rejected');
    });
  const approve = () =>
    act(async () => {
      try {
        await call('api/approve', { id: item.id, changes: draft?.changes ?? item.changes, version: preview.version });
        say('Approved and saved');
      } finally {
        if (draft) draft.preview = undefined; // an outdated preview must not stay on screen
        await refresh();
      }
    });
  const buttons = draft?.rejecting
    ? [
        el('span', { className: 'quiet' }, 'Delete this suggestion?'),
        el('button', { className: 'pill', onclick: reject }, 'Reject'),
        el(
          'button',
          {
            className: 'pill',
            onclick: () => {
              drafts.delete(item.id);
              render();
            },
          },
          'Keep',
        ),
      ]
    : [
        preview && el('button', { className: 'pill main', onclick: approve }, 'Approve'),
        el(
          'button',
          { className: 'pill', onclick: () => startEditing(item) },
          item.changes.length || draft ? 'Edit' : 'Write the change',
        ),
        el(
          'button',
          {
            className: 'pill',
            onclick: () => {
              drafts.set(item.id, {
                rejecting: true,
                changes: draft?.changes ?? structuredClone(item.changes),
                preview: draft?.preview,
              });
              render();
            },
          },
          'Reject',
        ),
      ];
  return el(
    'section',
    { className: 'card' },
    el(
      'div',
      { className: 'top' },
      el('h2', {}, item.title),
      count > 1 &&
        el(
          'div',
          { className: 'pager quiet' },
          move(-1, 'back', 'Previous suggestion'),
          `${index + 1} of ${count}`,
          move(1, 'next', 'Next suggestion'),
        ),
    ),
    el('p', { className: 'quiet' }, [`From ${item.from}`, moment(item.created)].filter(Boolean).join(', ')),
    el('p', { className: 'said' }, inline(item.text, noteAddress, true)),
    problem && el('p', { className: 'notice problem' }, problem),
    draft?.editing
      ? editor(item, draft)
      : [
          preview?.notes.map(sheet),
          preview?.warnings.map((text) => el('p', { className: 'notice' }, text)),
          // After an edit by the user, the review is about an older version.
          !draft?.preview &&
            (item.review === 'failed'
              ? el('p', { className: 'quiet' }, 'The second AI could not check this.')
              : item.review?.length === 0
                ? el('p', { className: 'quiet' }, 'A second AI found no problems.')
                : item.review?.map((text) =>
                    el('p', { className: 'notice' }, 'Second AI: ', inline(text, noteAddress, true)),
                  )),
          lineList(item.unchecked, (count) => `${item.from} didn't check ${count}`),
          lineList(
            item.checked,
            (count) => `${item.from} checked ${count} that ${item.checked.length === 1 ? 'stays' : 'stay'} the same`,
          ),
          el('div', { className: 'actions' }, buttons),
        ],
  );
}

/** Notes that changed both on the Mac and online, where only the user can say which version is right. */
function clashCards() {
  const all = clashes();
  const choose = (notes, keep) =>
    act(async () => {
      await call('api/resolve', { notes: notes.map(({ path, version }) => ({ path, version })), keep });
      await refresh();
      say(
        clashes().some((clash) => notes.some((note) => note.path === clash.path))
          ? (state.sync.problem ?? 'Not saved yet, try again')
          : 'Saved',
      );
    });
  const buttons = (notes, suffix = '') =>
    el(
      'div',
      { className: 'actions' },
      el('button', { className: 'pill', onclick: () => choose(notes, 'mac') }, `Keep Mac version${suffix}`),
      el('button', { className: 'pill', onclick: () => choose(notes, 'online') }, `Keep online version${suffix}`),
    );
  return [
    all.length > 1 &&
      el(
        'section',
        { className: 'card' },
        el('h2', {}, `${all.length} notes differ`),
        el('p', { className: 'quiet' }, 'Choose for each note below, or for all of them at once.'),
        buttons(all, 's'),
      ),
    ...all.map((clash) =>
      el(
        'section',
        { className: 'card' },
        el('h2', {}, clash.name),
        el(
          'p',
          { className: 'quiet' },
          clash.deleted
            ? `Deleted ${clash.deleted === 'mac' ? 'on the Mac' : 'online'}. Keep the ${clash.deleted === 'mac' ? 'online version' : "Mac's version"} to bring it back.`
            : 'Different on the Mac and online. Green is only on the Mac, crossed out is only online.',
        ),
        !clash.deleted && sheet(clash),
        buttons([clash]),
      ),
    ),
  ];
}

function inbox() {
  const item = state.waiting.find((entry) => entry.id === current);
  return el(
    'div',
    { className: 'view reading' },
    heading('Inbox'),
    clashCards(),
    item
      ? suggestion(item)
      : !clashes().length &&
          block(
            '',
            el(
              'div',
              { className: 'line' },
              el(
                'div',
                {},
                'Nothing to review',
                el(
                  'div',
                  { className: 'quiet' },
                  'Say "save this to Memoria" in a connected chat, and it shows up here.',
                ),
              ),
            ),
          ),
    state.history.length > 0 &&
      block(
        'Changes',
        state.history.map(({ id, title: name, paths, date, undone }) =>
          line(
            address('change', id),
            name,
            el(
              'div',
              { className: 'quiet' },
              [...paths.map(fullName), moment(date), undone && 'undone'].filter(Boolean).join(', '),
            ),
          ),
        ),
      ),
  );
}

function approved() {
  const undo = () =>
    act(async () => {
      await call('api/undo', { id: change.id });
      await refresh();
      say('Undone');
    });
  return el(
    'div',
    { className: 'view reading' },
    el(
      'header',
      {},
      el('nav', { className: 'crumbs quiet', ariaLabel: 'Location' }, el('a', { href: address('inbox') }, 'Inbox')),
      heading(change?.title ?? 'This change is no longer listed'),
      change &&
        el(
          'p',
          { className: 'quiet' },
          `${change.from ? `From ${change.from}, approved` : 'Saved'} ${moment(change.date)}${change.undone ? ', undone' : ''}`,
        ),
    ),
    change &&
      el(
        'section',
        { className: 'card' },
        change.notes.map(sheet),
        !change.undone &&
          el('div', { className: 'actions' }, el('button', { className: 'pill', onclick: undo }, 'Undo this change')),
      ),
  );
}

// ---- Connections
const ABILITIES = {
  overview: 'See a list of the notes',
  search: 'Search the notes',
  read: 'Read the notes',
  suggest: 'Suggest changes for you to approve',
};

function connection({ client, tools, started, used, sees }) {
  const seen = new Set(sees);
  const full = state.notes.every((entry) => !entry.editable || seen.has(entry.path));
  const parts = folders().map((folder) => ({ ...folder, open: folder.notes.filter((entry) => seen.has(entry.path)) }));
  const amount = ({ name, notes, open }) =>
    `${title(name)} (${open.length === notes.length ? `all\u00a0${notes.length}` : `${open.length}\u00a0of\u00a0${notes.length}`})`;
  const closed = parts.filter(({ open }) => !open.length).map(({ name }) => title(name));
  const fact = (name, ...value) => el('div', {}, el('dt', { className: 'quiet' }, name), el('dd', {}, value));
  return el(
    'section',
    { className: 'card' },
    el(
      'div',
      { className: 'top' },
      el('h2', {}, client),
      el('span', { className: `tag${full ? ' full' : ''}` }, full ? 'Full scope' : 'Limited scope'),
    ),
    el(
      'p',
      { className: 'quiet' },
      used ? `Last used ${moment(used)}` : `Last started ${moment(started)}, no use recorded since tracking began`,
    ),
    el(
      'dl',
      {},
      fact(
        'Can see',
        parts
          .filter(({ open }) => open.length)
          .map(amount)
          .join(', ') || 'Nothing',
      ),
      closed.length > 0 && fact("Can't see", closed.join(', ')),
      fact(
        'Tools',
        el(
          'ul',
          {},
          tools.map((tool) => el('li', {}, ABILITIES[tool] ?? tool, ' ', el('code', { className: 'quiet' }, tool))),
        ),
      ),
    ),
    el(
      'details',
      {},
      el('summary', {}, `Show the ${plural(sees.length, 'note')} it can see`),
      el(
        'ul',
        { className: 'names' },
        state.notes
          .filter((entry) => seen.has(entry.path))
          .map((entry) => el('li', {}, el('a', { className: 'link', href: address('note', entry.path) }, entry.name))),
      ),
    ),
  );
}

const connectionsPage = () =>
  el(
    'div',
    { className: 'view reading' },
    el(
      'header',
      {},
      heading('Connections'),
      el(
        'p',
        { className: 'quiet' },
        'AI tools that have connected to Memoria. None of them can change or delete your notes.',
      ),
    ),
    state.sync &&
      el(
        'section',
        { className: 'card' },
        el('h2', {}, 'Online version'),
        el(
          'p',
          { className: 'quiet' },
          [state.sync.last && `Last synced ${moment(state.sync.last)}`, state.sync.problem]
            .filter(Boolean)
            .join('. ') || 'Syncing for the first time',
        ),
      ),
    state.connections.length
      ? state.connections.map(connection)
      : block('', el('div', { className: 'line quiet' }, 'No AI tool has connected yet.')),
  );

// ---- The page
function navigation(place, name) {
  const count = toReview();
  const inNotes = ['notes', 'folder', 'note'].includes(place);
  const folderName = place === 'folder' ? name : place === 'note' ? (folderOf(name)[0] ?? '') : undefined;
  const tab = (href, drawing, text, active, extra) => {
    const link = el('a', { className: 'tab', href }, icon(drawing), text, extra);
    if (active) link.setAttribute('aria-current', 'page');
    return link;
  };
  // On a phone the folder list is hidden, so Notes stays marked there; on a computer the folder is marked too.
  $('nav').replaceChildren(
    el('a', { className: 'brand', href: '#/' }, el('img', { src: 'icon.svg', alt: '' }), 'Memoria'),
    tab('#/', 'home', 'Home', !place),
    tab(
      address('inbox'),
      'inbox',
      'Inbox',
      ['inbox', 'change'].includes(place),
      count > 0 && el('span', { className: 'badge', ariaLabel: `${count} waiting` }, count),
    ),
    tab(address('notes'), 'notes', 'Notes', inNotes),
    tab(address('connections'), 'connections', 'Connections', place === 'connections'),
    el(
      'div',
      { className: 'folders' },
      folders().map((folder) =>
        tab(
          address('folder', folder.name),
          'folder',
          title(folder.name),
          folder.name === folderName,
          el('span', { className: 'count' }, folder.notes.length),
        ),
      ),
    ),
  );
}

function render() {
  const [place = '', name = ''] = route();
  const count = toReview();
  document.title = `${count ? `(${count}) ` : ''}Memoria`;
  navigation(place, name);
  const views = { inbox, notes, note, change: approved, connections: connectionsPage, folder: () => folder(name) };
  $('main').replaceChildren((views[place] ?? home)());
  document.body.classList.toggle('calm', place in views);
}

/** Fetches the note first when one is on screen, so an old version is never shown. */
async function show() {
  const [place, path] = route();
  if (place === 'note') opened = await call('api/note', { path }).catch(() => undefined);
  if (place === 'change') change = await call('api/change', { id: path }).catch(() => undefined);
  render();
}

addEventListener('hashchange', async () => {
  if (!state) return;
  try {
    await show();
  } catch (error) {
    say(error.message);
  }
  scrollTo(0, 0);
  document.querySelector('h1')?.focus({ preventScroll: true });
});

createNetwork($('network'));
await act(refresh);
// Waits while something is being written or decided, so nothing moves under the user's hands.
const check = () => {
  const writing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '');
  if (
    !busy &&
    !document.hidden &&
    !writing &&
    !edits.has(route()[1]) &&
    ![...drafts.values()].some((draft) => draft.editing || draft.rejecting)
  )
    act(refresh);
};
setInterval(check, 10_000);
document.addEventListener('visibilitychange', check);
addEventListener('beforeunload', (event) => {
  if ([...edits.values()].some((draft) => draft.text !== draft.before)) event.preventDefault();
});
