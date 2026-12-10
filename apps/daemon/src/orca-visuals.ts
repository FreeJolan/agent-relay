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
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{1,10});/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

/** One attribute of one tag (`tag` is a single, size-capped tag). */
function attribute(tag: string, name: string): string | undefined {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return match ? decode(match[1] ?? match[2] ?? match[3] ?? '') : undefined;
}

/** A src naming a file next to the page (no scheme, no absolute path, no parent folder). */
function localSrc(src: string): boolean {
  return !!src && !/^[a-z][a-z0-9+.-]*:/i.test(src) && !src.startsWith('/') && !src.startsWith('\\') && !src.split(/[/\\]/).includes('..');
}

/** Elements whose content is not markup: skipped whole. */
const RAW_TEXT = new Set(['script', 'style', 'template', 'noscript', 'textarea', 'title', 'xmp']);
/** Anything the Markdown cannot show: the page has more than its outline. */
const RICH = new Set(['script', 'svg', 'canvas', 'table', 'iframe', 'video', 'audio', 'object', 'embed', 'form', 'input', 'select', 'textarea', 'button', 'math', 'picture']);
/** Short text that labels what follows. */
const CAPTIONS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'figcaption', 'caption']);
const MAX_TAG_CHARS = 8 * 1024;
const MAX_OUTLINE = 200;
const MAX_CAPTION_CHARS = 300;

/**
 * Reads the page's parts the phone shows natively; `folder` resolves its local images. A single
 * forward scan (no backtracking patterns): a page is the agent's to write, and a crafted one must
 * not hold up the daemon.
 */
export function outlineVisual(html: string, folder: string): VisualPage {
  // Tag names compare in ASCII lower case; this copy keeps every index of `html`.
  const lower = html.replace(/[A-Z]+/g, (upper) => upper.toLowerCase());
  const images: VisualImage[] = [];
  const bySrc = new Map<string, VisualImage>();
  const outline: VisualPage['outline'] = [];
  let complete = true;
  let inHead = false;
  let caption: { name: string; text: string } | undefined;

  const text = (raw: string) => {
    if (inHead || !raw) return;
    if (caption) caption.text += raw;
    else if (decode(raw).trim()) complete = false;
  };
  const push = (part: VisualPage['outline'][number]) => {
    if (outline.length < MAX_OUTLINE) outline.push(part);
    else complete = false;
  };
  const endCaption = () => {
    const words = decode(caption!.text).replace(/\s+/g, ' ').trim().slice(0, MAX_CAPTION_CHARS);
    caption = undefined;
    if (words) push({ kind: 'text', text: words });
  };
  const image = (tag: string) => {
    const src = attribute(tag, 'src') ?? '';
    let name = src.split(/[?#]/)[0]!;
    try {
      name = decodeURIComponent(name);
    } catch {
      // as written
    }
    const path = localSrc(name) && IMAGE_FILE.test(name) ? inside(folder, name) : undefined;
    if (!path) {
      complete = false;
      return;
    }
    let found = bySrc.get(src);
    if (!found) {
      const alt = attribute(tag, 'alt')?.replace(/\s+/g, ' ').trim();
      found = { src, path, ...(alt ? { alt } : {}) };
      bySrc.set(src, found);
      images.push(found);
    }
    push({ kind: 'image', image: found });
  };

  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) {
      text(html.slice(i));
      break;
    }
    text(html.slice(i, lt));
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    const gt = html.indexOf('>', lt + 1);
    if (gt < 0) {
      text(html.slice(lt));
      break;
    }
    i = gt + 1;
    const tag = /^<(\/?)([a-z][a-z0-9-]*)/.exec(lower.slice(lt, Math.min(gt + 1, lt + 40)));
    if (!tag) {
      // `<!doctype …>`, `<?xml …?>`, or a lone "<" in the text.
      if (html[lt + 1] !== '!' && html[lt + 1] !== '?') text(html.slice(lt, gt + 1));
      continue;
    }
    const closing = tag[1] === '/';
    const name = tag[2]!;
    if (gt - lt > MAX_TAG_CHARS) {
      complete = false;
      continue;
    }
    if (name === 'head') {
      inHead = !closing;
      continue;
    }
    if (name === 'body' || name === 'html') {
      inHead = false;
      continue;
    }
    if (!closing && RAW_TEXT.has(name)) {
      if (name === 'script') complete = false;
      const end = lower.indexOf(`</${name}`, i);
      const after = end < 0 ? -1 : html.indexOf('>', end);
      i = after < 0 ? html.length : after + 1;
      continue;
    }
    if (inHead) continue;
    if (RICH.has(name)) complete = false;
    if (CAPTIONS.has(name)) {
      if (!closing && !caption) caption = { name, text: '' };
      else if (closing && caption?.name === name) endCaption();
      continue;
    }
    if (name === 'img' && !closing) {
      if (caption) endCaption();
      image(html.slice(lt, gt + 1));
    } else if (caption) {
      caption.text += ' ';
    }
  }
  if (caption) endCaption();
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

/**
 * A heading or caption as a paragraph of its own: a line that would start a list, quote, heading,
 * table, rule or code block gets an invisible first character, so it stays text.
 */
function paragraphSafe(text: string): string {
  return /^\s*(?:[#>|+*_~`=-]|\d+[.)])/.test(text) ? `\u200b${text}` : text;
}

/**
 * How the Markdown (and `read_visual`) name an image file for `read_image`: URI-encoded, with
 * parentheses too, so the link target has no space or ")" to end it early.
 */
export function imagePathRef(path: string): string {
  return encodeURI(path).replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29'));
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
  const outline = page?.outline ?? [];
  // A page often opens with its title as a heading: say it once.
  const first = outline[0];
  const skip = first?.kind === 'text' && first.text.trim() === title.trim() ? 1 : 0;
  for (const part of outline.slice(skip)) {
    if (part.kind === 'text') parts.push(paragraphSafe(part.text));
    else parts.push(`![${inlineSafe(part.image.alt ?? '')}](${imagePathRef(part.image.path)})`);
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
  /** Blank lines right after an inserted visual are dropped (it brings its own). */
  let afterVisual = false;
  const out: string[] = [];
  for (const line of text.split('\n')) {
    const bare = line.replace(/\r$/, '');
    if (fence) {
      const closer = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(bare)?.[1];
      if (closer && closer[0] === fence[0] && closer.length >= fence.length) fence = null;
      out.push(line);
      continue;
    }
    const opener = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/.exec(bare)?.[1];
    const directive = opener ? undefined : parseVisualLine(bare);
    if (directive) {
      // Paragraphs of its own: one blank line before and after, whatever was there.
      while (out.length && !out[out.length - 1]!.trim()) out.pop();
      if (out.length) out.push('');
      out.push(...visualMarkdown(directive, read(directive.file), options).split('\n'), '');
      afterVisual = true;
      changed = true;
      continue;
    }
    if (afterVisual && !bare.trim()) continue;
    afterVisual = false;
    if (opener) fence = opener;
    out.push(line);
  }
  if (!changed) return text;
  while (out.length && !out[out.length - 1]!.trim()) out.pop();
  return out.join('\n');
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
