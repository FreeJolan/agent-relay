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
    'body{margin:0;padding:16px}code,pre,kbd,samp{font-family:var(--font-mono)}img{max-width:100%;height:auto}'
  );
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (text: string) => text.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => ENTITIES[name]!);

/** `html` with each `<img src>` found in `images` (as the page writes it) pointing at its data URL. */
export function inlineImages(html: string, images: Readonly<Record<string, string>>): string {
  if (!Object.keys(images).length) return html;
  return html.replace(/<img\b[^>]*>/gi, (tag) =>
    tag.replace(/(\ssrc\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i, (whole, before: string, dq?: string, sq?: string, bare?: string) => {
      const url = images[decode(dq ?? sq ?? bare ?? '')];
      return url && /^data:image\/[a-z+.-]+;base64,[A-Za-z0-9+/=]*$/i.test(url) ? `${before}"${url}"` : whole;
    }),
  );
}

/**
 * The document the WebView shows: the policy and the theme before anything of the page (so the page
 * cannot loosen them), then the page with its images inlined.
 */
export function buildVisualDocument(input: { html: string; images: Readonly<Record<string, string>>; isolated: boolean; theme: VisualTheme }): string {
  const page = inlineImages(input.html, input.images).replace(/^﻿?\s*<!doctype[^>]*>/i, '');
  return (
    '<!doctype html><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${visualCsp(input.isolated)}">` +
    '<meta name="viewport" content="width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=5, user-scalable=yes">' +
    '<meta name="referrer" content="no-referrer">' +
    `<style>${themeCss(input.theme)}</style>` +
    page
  );
}

/**
 * Runs in the page before its content, whatever the policy allows: links go to the app (which opens
 * web links in the browser) instead of navigating, and the page cannot open windows or submit forms.
 */
export const VISUAL_BOOTSTRAP = `(function () {
  try { window.open = function () { return null; }; } catch (e) {}
  document.addEventListener('click', function (event) {
    var node = event.target;
    while (node && node.nodeType !== 1) node = node.parentNode;
    var anchor = node && node.closest ? node.closest('a[href]') : null;
    if (!anchor) return;
    var href = anchor.getAttribute('href') || '';
    if (href.charAt(0) === '#') return;
    event.preventDefault();
    if (!event.isTrusted || !window.ReactNativeWebView) return;
    var url;
    try { url = new URL(href, 'https://invalid.invalid/'); } catch (e) { return; }
    if ((url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== 'invalid.invalid') {
      window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'link', url: url.href }));
    }
  }, true);
  document.addEventListener('submit', function (event) { event.preventDefault(); }, true);
})(); true;`;

/** What the page may load in place: only the document itself and in-page anchors. */
export function allowedInVisual(url: string): boolean {
  return url === 'about:blank' || url.startsWith('about:blank#') || url.startsWith('about:srcdoc') || url.startsWith('data:');
}
