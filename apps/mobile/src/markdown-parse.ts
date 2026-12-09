/** Block-level Markdown parsing for agent replies (pure, testable without React Native). */
import type { T } from './i18n';

export type Block =
  | { kind: 'code'; lang: string; text: string }
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'list'; ordered: boolean; items: { text: string; depth: number; marker: string }[] }
  | { kind: 'quote'; text: string }
  | { kind: 'table'; text: string }
  | { kind: 'rule' }
  | { kind: 'para'; text: string };

export function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: 'para', text: para.join('\n') });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = /^\s*(```|~~~)\s*([\w+-]*)/.exec(line);
    if (fence) {
      flush();
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i]!.trim().startsWith(fence[1]!); i++) code.push(lines[i]!);
      blocks.push({ kind: 'code', lang: fence[2] ?? '', text: code.join('\n') });
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: 'heading', level: heading[1]!.length, text: heading[2]! });
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      blocks.push({ kind: 'rule' });
      continue;
    }
    const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (item) {
      flush();
      const ordered = /\d/.test(item[2]!);
      // Task lists ("- [ ] todo", "- [x] done") show a box instead of the bullet.
      const task = ordered ? null : /^\[([ xX])\]\s+(.*)$/.exec(item[3]!);
      const marker = task ? (task[1] === ' ' ? '☐' : '☑') : ordered ? item[2]! : '•';
      const entry = { text: task ? task[2]! : item[3]!, depth: Math.min(Math.floor(item[1]!.length / 2), 3), marker };
      const last = blocks[blocks.length - 1];
      if (last?.kind === 'list' && last.ordered === ordered) last.items.push(entry);
      else blocks.push({ kind: 'list', ordered, items: [entry] });
      continue;
    }
    if (/^\s*>/.test(line)) {
      flush();
      const quote: string[] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]!); i++) quote.push(lines[i]!.replace(/^\s*>\s?/, ''));
      i--;
      blocks.push({ kind: 'quote', text: quote.join('\n') });
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      flush();
      const rows: string[] = [];
      for (; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]!); i++) {
        if (!/^\s*\|[\s:|-]+\|\s*$/.test(lines[i]!)) rows.push(lines[i]!.trim());
      }
      i--;
      blocks.push({ kind: 'table', text: rows.join('\n') });
      continue;
    }
    // A list item's continuation line joins the item.
    const last = blocks[blocks.length - 1];
    if (!para.length && last?.kind === 'list' && /^\s{2,}\S/.test(line)) {
      last.items[last.items.length - 1]!.text += ` ${line.trim()}`;
      continue;
    }
    para.push(line);
  }
  flush();
  return blocks;
}

/** One-line plain text for previews (session list): Markdown markers dropped, whitespace collapsed. */
export function plainPreview(source: string, t: T): string {
  return source
    .replace(/```[\w+-]*/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, (_, alt: string) => (alt ? t('markdown.imageLabel', { label: alt }) : t('markdown.imagePlain')))
    .replace(/\[([^\]]+)\]\([^)\s]+\)/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Cells of a Markdown table row (`| a | b |`); `\|` stays in the cell. */
export function splitTableRow(row: string): string[] {
  const inner = row.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let cell = '';
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i]!;
    if (c === '\\' && inner[i + 1] === '|') {
      cell += '|';
      i++;
    } else if (c === '|') {
      cells.push(cell.trim());
      cell = '';
    } else cell += c;
  }
  cells.push(cell.trim());
  return cells;
}
