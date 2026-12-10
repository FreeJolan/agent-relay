/**
 * Orca chat visuals: a reply line `::orca-visual{file="shots.html" title="Screenshots"}` that Orca's
 * desktop shows as an inline HTML page. The page lives in the chat's scratch folder
 * (`<Orca data>/chat-scratch/<sha256(session id)[:32]>/`), next to the images it links by name.
 *
 * The phone gets the line as Markdown: the title, the page's headings and its local images (which
 * load from the Mac like any linked image), and, for apps that can show the page itself
 * (`visuals`), a link that opens it. See Orca's native-chat-visual-directive.ts for the grammar.
 */
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import { IMAGE_FILE } from './images';
import { LocalizedError, m, render, type Locale } from './i18n';

const ORCA_DATA = join(homedir(), 'Library', 'Application Support', 'orca');
const MARKER = '::orca-visual{';
const MAX_LINE = 512;
const MAX_FILE_NAME = 128;
const MAX_TITLE = 120;
/** Orca's own limit for a visual file. */
export const MAX_VISUAL_BYTES = 512 * 1024;
/** The scheme of the link that opens a visual on the phone (`agent-relay-visual:<file>?title=…`). */
export const VISUAL_LINK_SCHEME = 'agent-relay-visual:';

// Letters, digits and marks of any script, then . _ -; one folder entry ending in .html.
const FILE_NAME = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}._-]*\.html$/u;
const ATTRIBUTE = /^([a-z]+)="([^"]*)"/;

export interface VisualDirective {
  file: string;
  title?: string;
}

export function isVisualFileName(name: string): boolean {
  return name.length > 0 && name.length <= MAX_FILE_NAME && FILE_NAME.test(name) && !name.includes('..');
}

/** The visual a whole line names, or undefined for any other line. */
export function parseVisualLine(raw: string): VisualDirective | undefined {
  const line = raw.replace(/\r$/, '');
  if (line.length > MAX_LINE) return undefined;
  const indent = /^ {0,3}/.exec(line)![0].length;
  if (!line.startsWith(MARKER, indent)) return undefined;
  const trimmed = line.replace(/[ \t]+$/, '');
  if (!trimmed.endsWith('}')) return undefined;
  let rest = trimmed.slice(indent + MARKER.length, -1).replace(/^[ \t]*/, '');
  const attributes = new Map<string, string>();
  while (rest.length) {
    const match = ATTRIBUTE.exec(rest);
    // eslint-disable-next-line no-control-regex
    if (!match || attributes.has(match[1]!) || /[\u0000-\u001f\u007f\\]/.test(match[2]!)) return undefined;
    attributes.set(match[1]!, match[2]!);
    rest = rest.slice(match[0].length);
    const gap = /^[ \t]*/.exec(rest)![0];
    if (rest.length && !gap) return undefined;
    rest = rest.slice(gap.length);
  }
  const file = attributes.get('file');
  if (file === undefined || !isVisualFileName(file)) return undefined;
  const title = attributes.get('title')?.trim() ?? '';
  if (title.length > MAX_TITLE) return undefined;
  return { file, ...(title ? { title } : {}) };
}

/** Where Orca keeps a chat's scratch files (and so its visuals). */
export function scratchFolder(orcaSessionId: string, dataDir = ORCA_DATA): string {
  return join(dataDir, 'chat-scratch', createHash('sha256').update(orcaSessionId, 'utf8').digest('hex').slice(0, 32));
}

/** An image of the page: the `src` as written, and the file it names inside the scratch folder. */
export interface VisualImage {
  src: string;
  path: string;
  alt?: string;
}

export interface VisualPage {
  html: string;
  /** Local images in page order, each `src` once. */
  images: VisualImage[];
  /** Headings, captions and images in page order: what the Markdown shows. */
  outline: ({ kind: 'text'; text: string } | { kind: 'image'; image: VisualImage })[];
  /** The outline is all there is to see (no scripts, charts, tables, text or remote images besides). */
  complete: boolean;
}

/** The file `name` inside `folder` (real path), or undefined when it is outside or missing. */
function inside(folder: string, name: string): string | undefined {
  try {
    const root = realpathSync(folder);
    const real = realpathSync(join(root, name));
    return real.startsWith(root + sep) ? real : undefined;
  } catch {
    return undefined;
  }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

function plain(html: string): string {
  return decode(html.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function attribute(tag: string, name: string): string | undefined {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return match ? decode(match[1] ?? match[2] ?? match[3] ?? '') : undefined;
}

/** A src naming a file next to the page (no scheme, no absolute path, no parent folder). */
function localSrc(src: string): boolean {
  return !!src && !/^[a-z][a-z0-9+.-]*:/i.test(src) && !src.startsWith('/') && !src.startsWith('\\') && !src.split(/[/\\]/).includes('..');
}

const RICH = /<(script|svg|canvas|table|iframe|video|audio|object|embed|form|input|math)\b/i;

/** Reads the page's parts the phone shows natively; `folder` resolves its local images. */
export function outlineVisual(html: string, folder: string): VisualPage {
  const body = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<head\b[\s\S]*?<\/head\s*>/gi, '')
    .replace(/<(style|script|template|noscript)\b[\s\S]*?<\/\1\s*>/gi, (_whole, tag: string) => (tag.toLowerCase() === 'script' ? '<script>' : ''));
  const images: VisualImage[] = [];
  const bySrc = new Map<string, VisualImage>();
  const outline: VisualPage['outline'] = [];
  let complete = !RICH.test(body);
  const PART = /<(h[1-6]|figcaption|caption)\b[^>]*>([\s\S]*?)<\/\1\s*>|<img\b[^>]*>/gi;
  const leftover = body.replace(PART, (whole, tag: string | undefined, inner: string | undefined) => {
    if (tag) {
      const text = plain(inner ?? '');
      if (text) outline.push({ kind: 'text', text });
      return ' ';
    }
    const src = attribute(whole, 'src') ?? '';
    const path = localSrc(src) && IMAGE_FILE.test(src.split(/[?#]/)[0]!) ? inside(folder, src.split(/[?#]/)[0]!) : undefined;
    if (!path) {
      complete = false;
      return ' ';
    }
    let image = bySrc.get(src);
    if (!image) {
      const alt = attribute(whole, 'alt')?.trim();
      image = { src, path, ...(alt ? { alt } : {}) };
      bySrc.set(src, image);
      images.push(image);
    }
    outline.push({ kind: 'image', image });
    return ' ';
  });
  if (plain(leftover)) complete = false;
  return { html, images, outline, complete };
}

/** Small cache of parsed pages by path and modification, so each history read parses a page once. */
const parsed = new Map<string, { stamp: string; page: VisualPage }>();

/** Reads a visual of an Orca chat (throws a LocalizedError when it is gone, too large or not a page). */
export function readVisual(orcaSessionId: string, file: string, dataDir = ORCA_DATA): VisualPage {
  if (!isVisualFileName(file)) throw new LocalizedError(m('error.visualNotFound'));
  const folder = scratchFolder(orcaSessionId, dataDir);
  const path = inside(folder, file);
  if (!path) throw new LocalizedError(m('error.visualNotFound'));
  const st = statSync(path);
  if (!st.isFile()) throw new LocalizedError(m('error.visualNotFound'));
  if (st.size > MAX_VISUAL_BYTES) throw new LocalizedError(m('error.visualTooLarge'));
  const stamp = `${st.mtimeMs}:${st.size}`;
  const hit = parsed.get(path);
  if (hit?.stamp === stamp) return hit.page;
  const page = outlineVisual(readFileSync(path, 'utf8'), folder);
  parsed.delete(path);
  parsed.set(path, { stamp, page });
  while (parsed.size > 64) parsed.delete(parsed.keys().next().value!);
  return page;
}

/** Text for a bold title or an image's alt: without the characters that would end them early. */
function inlineSafe(text: string): string {
  return text.replace(/[*[\]]/g, '').trim();
}

/** `(`, `)` and spaces never appear in the link target, so the phone's Markdown finds its end. */
function linkTarget(file: string, title?: string): string {
  const encoded = title ? encodeURIComponent(title).replace(/[()'!*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`) : '';
  return `${VISUAL_LINK_SCHEME}${file}${encoded ? `?title=${encoded}` : ''}`;
}

export interface VisualMarkdownOptions {
  locale: Locale;
  /** The phone can open the page itself (app with the `visuals` feature). */
  canOpen: boolean;
}

/** One visual as Markdown paragraphs. */
export function visualMarkdown(directive: VisualDirective, page: VisualPage | undefined, options: VisualMarkdownOptions): string {
  const parts: string[] = [];
  const title = directive.title ?? directive.file.replace(/\.html$/, '');
  parts.push(`**${inlineSafe(title)}**`);
  for (const part of page?.outline ?? []) {
    if (part.kind === 'text') parts.push(part.text);
    else parts.push(`![${inlineSafe(part.image.alt ?? '')}](${encodeURI(part.image.path)})`);
  }
  if (!page) parts.push(`_${render(options.locale, m('visual.missing'))}_`);
  else if (options.canOpen) parts.push(`[${render(options.locale, m('visual.open'))}](${linkTarget(directive.file, directive.title)})`);
  else if (!page.complete) parts.push(`_${render(options.locale, m('visual.onMac'))}_`);
  return parts.join('\n\n');
}

/**
 * `text` with each visual line replaced by its Markdown (lines in fenced code stay as written).
 * Returns `text` itself when it names no visual.
 */
export function withVisualsAsMarkdown(text: string, read: (file: string) => VisualPage | undefined, options: VisualMarkdownOptions): string {
  if (!text.includes(MARKER)) return text;
  let fence: string | null = null;
  let changed = false;
  const lines = text.split('\n').map((line) => {
    const bare = line.replace(/\r$/, '');
    if (fence) {
      const closer = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(bare)?.[1];
      if (closer && closer[0] === fence[0] && closer.length >= fence.length) fence = null;
      return line;
    }
    const opener = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/.exec(bare)?.[1];
    if (opener) {
      fence = opener;
      return line;
    }
    const directive = parseVisualLine(bare);
    if (!directive) return line;
    changed = true;
    // Blank lines around it: the Markdown is paragraphs of its own.
    return `\n${visualMarkdown(directive, read(directive.file), options)}\n`;
  });
  return changed ? lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() : text;
}

/** A reply for a one-line preview: without its visual lines (as Orca's own previews show it). */
export function withoutVisualLines(text: string | undefined): string | undefined {
  if (!text?.includes(MARKER)) return text;
  return text
    .split('\n')
    .filter((line) => !parseVisualLine(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
