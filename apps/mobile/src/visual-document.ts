/**
 * Orca chat visuals on the phone: the page a reply shows inline on the desktop
 * (`::orca-visual{file=…}`), opened full screen in a WebView. The Mac turns the reply's visual line
 * into Markdown ending in a link `agent-relay-visual:<file>?title=…`; the page and its images come
 * from the Mac (`read_visual`, `read_image`). Pure functions, testable without React Native.
 *
 * The page runs under Orca's own policy (native-chat-visual-csp.ts): never any network but a few
 * pinned script CDNs, and none at all, nor its own scripts, once it holds the chat's images.
 */

export const VISUAL_SCHEME = 'agent-relay-visual:';

/** The page a visual link opens, or undefined for any other link. */
export function parseVisualHref(href: string): { file: string; title?: string } | undefined {
  if (!href.startsWith(VISUAL_SCHEME)) return undefined;
  const rest = href.slice(VISUAL_SCHEME.length);
  const query = rest.indexOf('?');
  const file = query < 0 ? rest : rest.slice(0, query);
  if (!/^[^/\\?#]+\.html$/u.test(file) || file.includes('..')) return undefined;
  let title: string | undefined;
  if (query >= 0) {
    const raw = new URLSearchParamsLite(rest.slice(query + 1)).get('title');
    title = raw?.trim() || undefined;
  }
  return { file, ...(title ? { title } : {}) };
}

/** `a=b&c=d` with percent-decoding (URLSearchParams is not complete in every RN runtime). */
class URLSearchParamsLite {
  private readonly values = new Map<string, string>();
  constructor(query: string) {
    for (const pair of query.split('&')) {
      const eq = pair.indexOf('=');
      const key = eq < 0 ? pair : pair.slice(0, eq);
      try {
        this.values.set(decodeURIComponent(key), decodeURIComponent((eq < 0 ? '' : pair.slice(eq + 1)).replace(/\+/g, ' ')));
      } catch {
        // malformed escape: skip it
      }
    }
  }
  get(key: string): string | undefined {
    return this.values.get(key);
  }
}

const CDN_ORIGINS = ['https://cdn.jsdelivr.net', 'https://unpkg.com', 'https://cdnjs.cloudflare.com', 'https://esm.sh', 'https://fonts.googleapis.com', 'https://fonts.gstatic.com'];

/** Orca's policy for a visual: `isolated` once it holds the chat's own images (no scripts, no network). */
export function visualCsp(isolated: boolean): string {
  const assets = isolated ? "'unsafe-inline' data: blob:" : `'unsafe-inline' data: blob: ${CDN_ORIGINS.join(' ')}`;
  const media = isolated ? 'data: blob:' : `data: blob: ${CDN_ORIGINS.join(' ')}`;
  return [
    "default-src 'none'",
    `script-src ${isolated ? "'none'" : assets}`,
    `style-src ${assets}`,
    `font-src ${media}`,
    `img-src ${media}`,
    "connect-src 'none'",
    "frame-src 'none'",
    "child-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "media-src 'none'",
    "manifest-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ');
}

/** Colours and fonts a visual may style against (Orca's theme variables), from the app's theme. */
export interface VisualTheme {
  dark: boolean;
  background: string;
  foreground: string;
  muted: string;
  mutedForeground: string;
  card: string;
  border: string;
  primary: string;
  primaryForeground: string;
  accent: string;
  destructive: string;
  chart: [string, string, string, string, string];
}

function themeCss(theme: VisualTheme): string {
  const vars: Record<string, string> = {
    '--background': theme.background,
    '--foreground': theme.foreground,
    '--card': theme.card,
    '--card-foreground': theme.foreground,
    '--popover': theme.card,
    '--popover-foreground': theme.foreground,
    '--muted': theme.muted,
    '--muted-foreground': theme.mutedForeground,
    '--secondary': theme.muted,
    '--secondary-foreground': theme.foreground,
    '--border': theme.border,
    '--input': theme.border,
    '--ring': theme.accent,
    '--primary': theme.primary,
    '--primary-foreground': theme.primaryForeground,
    '--accent': theme.muted,
    '--accent-foreground': theme.foreground,
    '--destructive': theme.destructive,
    '--radius': '8px',
    '--font-sans': '-apple-system, system-ui, "PingFang SC", "Noto Sans CJK SC", Roboto, sans-serif',
    '--font-mono': 'ui-monospace, Menlo, "Roboto Mono", monospace',
  };
  theme.chart.forEach((color, i) => (vars[`--chart-${i + 1}`] = color));
  const declarations = Object.entries(vars).map(([name, value]) => `${name}:${value.replace(/[{}<>;\\]/g, '')}`);
  return (
    `:root{color-scheme:${theme.dark ? 'dark' : 'light'};${declarations.join(';')}}` +
    'html{background:var(--background);color:var(--foreground);font-family:var(--font-sans);font-size:14px;line-height:1.5;-webkit-text-size-adjust:100%}' +
    // Pages are written for the desktop's wider column: fixed-size images and charts fit the phone.
    'body{margin:0;padding:16px}code,pre,kbd,samp{font-family:var(--font-mono)}img,canvas,video{max-width:100%;height:auto}svg{max-width:100%}'
  );
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (text: string) => text.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => ENTITIES[name]!);
/** Longer tags are left as they are (no page needs one; a crafted one must not cost a scan each). */
const MAX_TAG_CHARS = 8 * 1024;

/**
 * Calls `edit` with each `<name …>` start tag of `html` (single forward scan, so a crafted page
 * cannot make it slow) and puts back what it returns.
 */
function editTags(html: string, name: string, edit: (tag: string) => string): string {
  const lower = html.replace(/[A-Z]+/g, (upper) => upper.toLowerCase());
  const open = `<${name}`;
  const out: string[] = [];
  let from = 0;
  /** The first ">" at or after `at`, kept while `at` has not passed it (each one is found once). */
  let end = -1;
  let at = lower.indexOf(open);
  while (at >= 0) {
    if (/[\s/>]/.test(lower[at + open.length] ?? '')) {
      if (end < at) end = html.indexOf('>', at);
      if (end < 0) break;
      if (end - at <= MAX_TAG_CHARS) {
        out.push(html.slice(from, at), edit(html.slice(at, end + 1)));
        from = end + 1;
      }
    }
    at = lower.indexOf(open, Math.max(at + 1, from));
  }
  out.push(html.slice(from));
  return out.join('');
}

/** `html` with each `<img src>` found in `images` (as the page writes it) pointing at its data URL. */
export function inlineImages(html: string, images: Readonly<Record<string, string>>): string {
  if (!Object.keys(images).length) return html;
  return editTags(html, 'img', (tag) =>
    tag.replace(/(\ssrc\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i, (whole, before: string, dq?: string, sq?: string, bare?: string) => {
      const url = images[decode(dq ?? sq ?? bare ?? '')];
      return url && /^data:image\/[a-z+.-]+;base64,[A-Za-z0-9+/=]*$/i.test(url) ? `${before}"${url}"` : whole;
    }),
  );
}

/** Without `<meta http-equiv="refresh">`: a page is a document and never navigates by itself. */
export function withoutRefresh(html: string): string {
  return editTags(html, 'meta', (tag) => (/http-equiv\s*=\s*["']?\s*refresh/i.test(tag) ? '' : tag));
}

/**
 * The document the WebView shows: the policy and the theme before anything of the page (so the page
 * cannot loosen them), then the page with its images inlined.
 */
export function buildVisualDocument(input: { html: string; images: Readonly<Record<string, string>>; isolated: boolean; theme: VisualTheme }): string {
  const page = withoutRefresh(inlineImages(input.html, input.images)).replace(/^\uFEFF?\s*<!doctype[^>]*>/i, '');
  return (
    '<!doctype html><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${visualCsp(input.isolated)}">` +
    '<meta name="viewport" content="width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=5, user-scalable=yes">' +
    '<meta name="referrer" content="no-referrer">' +
    `<style>${themeCss(input.theme)}</style>` +
    page
  );
}

/** Prefix of the message a click on a web link sends to the app (with this load's token). */
const LINK_MESSAGE = 'agent-relay-link:';

/**
 * Runs in the page before its content, whatever the policy allows: links go to the app (which opens
 * web links in the browser after asking) instead of navigating; the page cannot open windows,
 * submit forms or use the camera. Only a real tap on a link reaches the app: the message carries
 * `token`, which this closure holds and the page's own scripts never see (it captures the bridge
 * before they run, and builds the message without anything they could replace).
 */
export function visualBootstrap(token: string): string {
  if (!/^[A-Za-z0-9]{16,64}$/.test(token)) throw new Error('bad token');
  return `(function () {
  var prefix = '${LINK_MESSAGE}${token}:';
  var bridge = window.ReactNativeWebView;
  var post = bridge && typeof bridge.postMessage === 'function' ? bridge.postMessage.bind(bridge) : null;
  try { window.open = function () { return null; }; } catch (e) {}
  // No camera or microphone for a page (the app holds the camera permission for pairing).
  try { Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: false }); } catch (e) {}
  try { navigator.getUserMedia = undefined; navigator.webkitGetUserMedia = undefined; } catch (e) {}
  document.addEventListener('click', function (event) {
    var node = event.target;
    while (node && node.nodeType !== 1) node = node.parentNode;
    var anchor = node && node.closest ? node.closest('a[href]') : null;
    if (!anchor) return;
    var href = anchor.getAttribute('href') || '';
    if (href.charAt(0) === '#') return;
    event.preventDefault();
    if (!event.isTrusted || !post) return;
    if (/^https?:\\/\\/[^\\s]+$/i.test(href) && href.length <= 2048) post(prefix + href);
  }, true);
  document.addEventListener('submit', function (event) { event.preventDefault(); }, true);
})(); true;`;
}

/** The web link a page message asks to open, when it comes from this load's bootstrap. */
export function linkFromMessage(data: string, token: string): string | undefined {
  const prefix = `${LINK_MESSAGE}${token}:`;
  if (!data.startsWith(prefix)) return undefined;
  const url = data.slice(prefix.length);
  return /^https?:\/\/\S+$/i.test(url) && url.length <= 2048 ? url : undefined;
}

/**
 * What the page may load in place: only the document itself (the WebView shows it as about:blank)
 * and its own anchors. A data: or web document would carry none of the page's policy.
 */
export function allowedInVisual(url: string): boolean {
  return url === 'about:blank' || url.startsWith('about:blank#');
}
