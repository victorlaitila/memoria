// Notes and chats are shown as text nodes, never as HTML, so nothing in them can run.
export const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(
    ...children
      .flat(Infinity)
      .filter((child) => child !== undefined && child !== null && child !== false && child !== ''),
  );
  return node;
};

const TOKENS =
  /(`[^`]+`|\*\*.+?\*\*|(?<![\w*])\*[^*\s][^*]*\*(?!\w)|!?\[\[[^\]]+\]\]|\[[^\]]+\]\([^)\s]+\)|https?:\/\/[^\s<>)\]]+[^\s<>)\].,;:!?'"])/g;

/**
 * `open(name)` returns the address of a note, or undefined if there is no such note.
 * `full` also shows where links lead, for text that the user has to judge.
 */
export function inline(text, open = () => undefined, full = false) {
  return text
    .split(TOKENS)
    .filter(Boolean)
    .map((part) => {
      if (/^`[^`]+`$/.test(part)) return el('code', {}, part.slice(1, -1));
      if (/^\*\*.+\*\*$/.test(part)) return el('strong', {}, inline(part.slice(2, -2), open, full));
      if (/^\*[^*].*\*$/.test(part)) return el('em', {}, inline(part.slice(1, -1), open, full));
      const wiki = /^!?\[\[([^\]|#]*)(#[^\]|]*)?(?:\|([^\]]*))?\]\]$/.exec(part);
      if (wiki) {
        const [, name, heading, label] = wiki;
        const shown = full && label ? `${label} (${name}${heading ?? ''})` : label || name || heading?.slice(1);
        const href = open(name.trim());
        return href ? el('a', { className: 'link', href }, shown) : shown;
      }
      const [, label, address] = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part) ?? [];
      const url = address ?? part;
      if (/^https?:\/\//.test(url))
        return el(
          'a',
          { className: 'link', href: url, target: '_blank', rel: 'noopener noreferrer' },
          label && full ? `${label} (${url})` : (label ?? url),
        );
      return full ? part : (label ?? part);
    });
}

const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const cells = (line) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replaceAll('\\|', '|'));

function list(lines, open) {
  const indent = LIST.exec(lines[0])[1].length;
  const items = [];
  for (const line of lines) {
    const item = LIST.exec(line);
    if (item && item[1].length <= indent) items.push({ text: [item[3]], below: [] });
    else if (item || items.at(-1).below.length) items.at(-1).below.push(line);
    else items.at(-1).text.push(line.trim());
  }
  const ordered = /\d/.test(LIST.exec(lines[0])[2]);
  return el(
    ordered ? 'ol' : 'ul',
    ordered ? { start: parseInt(LIST.exec(lines[0])[2], 10) } : {},
    items.map(({ text, below }) => {
      const [, done, rest] = /^\[([ xX])\]\s+(.*)$/.exec(text.join(' ')) ?? [];
      return el(
        'li',
        {},
        done !== undefined && (done === ' ' ? '☐ ' : '☑ '),
        inline(rest ?? text.join(' '), open),
        below.length > 0 && (LIST.test(below[0]) ? list(below, open) : markdown(below.join('\n'), open)),
      );
    }),
  );
}

/** Covers what the notes use: headings, lists, tables, quotes, code and links. */
export function markdown(text, open) {
  const lines = text.split('\n');
  const nodes = [];
  const take = (test) => {
    const taken = [];
    while (lines.length && test(lines[0], taken.length)) taken.push(lines.shift());
    return taken;
  };
  while (lines.length) {
    const line = lines[0];
    const heading = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
    const fence = /^\s*(```|~~~)/.exec(line)?.[1];
    if (!line.trim()) lines.shift();
    else if (fence) {
      lines.shift();
      nodes.push(el('pre', {}, el('code', {}, take((next) => !next.trim().startsWith(fence)).join('\n'))));
      lines.shift();
    } else if (heading) {
      lines.shift();
      nodes.push(el(heading[1].length <= 2 ? 'h2' : 'h3', {}, inline(heading[2], open)));
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      lines.shift();
      nodes.push(el('hr'));
    } else if (line.startsWith('>')) {
      const quote = take((next) => next.startsWith('>')).map((next) => next.replace(/^> ?/, ''));
      const [, title] = /^\[!\w+\][-+]?\s*(.*)$/.exec(quote[0]) ?? [];
      nodes.push(
        el(
          'blockquote',
          {},
          title && el('strong', {}, title),
          markdown((title === undefined ? quote : quote.slice(1)).join('\n'), open),
        ),
      );
    } else if (/^\s*\|/.test(line) && /^\s*\|?[\s:|-]+$/.test(lines[1] ?? '')) {
      const [head, , ...body] = take((next) => /^\s*\|/.test(next));
      nodes.push(
        el(
          'div',
          { className: 'scroll' },
          el(
            'table',
            {},
            el(
              'thead',
              {},
              el(
                'tr',
                {},
                cells(head).map((cell) => el('th', {}, inline(cell, open))),
              ),
            ),
            el(
              'tbody',
              {},
              body.map((entry) =>
                el(
                  'tr',
                  {},
                  cells(entry).map((cell) => el('td', {}, inline(cell, open))),
                ),
              ),
            ),
          ),
        ),
      );
    } else if (LIST.test(line)) {
      nodes.push(
        list(
          take((next, i) => i === 0 || LIST.test(next) || /^\s+\S/.test(next)),
          open,
        ),
      );
    } else {
      nodes.push(
        el(
          'p',
          {},
          inline(
            take(
              (next, i) =>
                i === 0 || (next.trim() && !/^(#{1,6}\s|>|\s*\||\s*(```|~~~))/.test(next) && !LIST.test(next)),
            ).join(' '),
            open,
          ),
        ),
      );
    }
  }
  return nodes;
}

/** One line of a suggested change, marked as added or removed. */
export function changeRow({ kind, text }) {
  if (kind === 'gap') return el('div', { className: 'row gap', ariaLabel: 'Unchanged text left out' }, '…');
  const [, title] = /^#{1,6}\s+(.*)$/.exec(text) ?? [];
  const [, indent, item] = /^(\s*)[-*+]\s+(.*)$/.exec(text) ?? [];
  const [, quoted] = /^>\s?(?:\[!\w+\][-+]?\s*)?(.*)$/.exec(text) ?? [];
  const content = inline(title ?? item ?? quoted ?? text, undefined, true);
  const mark = kind === 'add' ? 'ins' : kind === 'remove' ? 'del' : undefined;
  const node = el(
    'div',
    { className: `row${title ? ' title' : item ? ' item' : quoted !== undefined ? ' quote' : ''}` },
    mark && content.length ? el(mark, {}, content) : content,
  );
  if (indent) node.style.setProperty('--depth', Math.ceil(indent.length / 2));
  return node;
}
