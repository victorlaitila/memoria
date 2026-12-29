export type Row = { kind: 'same' | 'add' | 'remove' | 'gap'; text: string };

/** Two parts longer than this together (lines times lines) would take too much memory to compare. */
const MAX_COMPARED = 250_000;

/** Line-by-line comparison. Very large differences are shown as everything removed and added. */
export function diff(before: string, after: string): Row[] {
  const a = before.split('\n');
  const b = after.split('\n');
  let top = 0;
  while (top < a.length && top < b.length && a[top] === b[top]) top++;
  let bottom = 0;
  while (bottom < a.length - top && bottom < b.length - top && a.at(-1 - bottom) === b.at(-1 - bottom)) bottom++;
  const x = a.slice(top, a.length - bottom);
  const y = b.slice(top, b.length - bottom);
  if (x.length * y.length > MAX_COMPARED) {
    const as =
      (kind: Row['kind']) =>
      (text: string): Row => ({ kind, text });
    return [
      ...a.slice(0, top).map(as('same')),
      ...x.map(as('remove')),
      ...y.map(as('add')),
      ...a.slice(a.length - bottom).map(as('same')),
    ];
  }
  // longest[i][j]: how many lines x from i and y from j have in common
  const longest = Array.from({ length: x.length + 1 }, () => new Array<number>(y.length + 1).fill(0));
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--)
      longest[i]![j] = x[i] === y[j] ? longest[i + 1]![j + 1]! + 1 : Math.max(longest[i + 1]![j]!, longest[i]![j + 1]!);

  const rows: Row[] = a.slice(0, top).map((text) => ({ kind: 'same', text }));
  let i = 0;
  let j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) (rows.push({ kind: 'same', text: x[i++]! }), j++);
    else if (i < x.length && (j >= y.length || longest[i + 1]![j]! >= longest[i]![j + 1]!))
      rows.push({ kind: 'remove', text: x[i++]! });
    else rows.push({ kind: 'add', text: y[j++]! });
  }
  rows.push(...a.slice(a.length - bottom).map((text): Row => ({ kind: 'same', text })));
  return rows;
}

/** Line-by-line comparison, where unchanged lines far from a change are folded into one gap. */
export function compare(before: string, after: string, context = 3): Row[] {
  const rows = diff(before, after);
  const near = (index: number) =>
    rows.slice(Math.max(0, index - context), index + context + 1).some((row) => row.kind !== 'same');
  return rows.flatMap((row, index) =>
    near(index)
      ? [row]
      : near(index + 1) || (index === rows.length - 1 && rows.length > 1)
        ? [{ kind: 'gap' as const, text: '' }]
        : [],
  );
}

/** The changed places: lines `from` up to `to` of the original become `lines`. */
function edits(before: string, after: string) {
  const found: { from: number; to: number; lines: string[] }[] = [];
  let at = 0;
  let open = false;
  for (const { kind, text } of diff(before, after)) {
    if (kind === 'same') {
      at++;
      open = false;
      continue;
    }
    if (!open) found.push({ from: at, to: at, lines: [] });
    open = true;
    if (kind === 'add') found.at(-1)!.lines.push(text);
    else found.at(-1)!.to = ++at;
  }
  return found;
}

/** Applies both sets of changes to `base`, or returns undefined if they touch the same lines or lines next to each other. */
export function merge(base: string, ours: string, theirs: string): string | undefined {
  const mine = edits(base, ours);
  const all = [...mine];
  for (const edit of edits(base, theirs)) {
    const touching = mine.filter((other) => edit.from <= other.to && other.from <= edit.to);
    if (!touching.length) all.push(edit);
    else if (touching.length > 1 || JSON.stringify(touching[0]) !== JSON.stringify(edit)) return undefined;
  }
  const lines = base.split('\n');
  for (const { from, to, lines: wanted } of all.sort((a, b) => b.from - a.from))
    lines.splice(from, to - from, ...wanted);
  return lines.join('\n');
}
