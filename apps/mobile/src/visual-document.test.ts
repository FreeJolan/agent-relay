import { describe, expect, it } from 'vitest';
import { allowedInVisual, buildVisualDocument, inlineImages, parseVisualHref, visualCsp, type VisualTheme } from './visual-document';

const theme: VisualTheme = {
  dark: false,
  background: '#fff',
  foreground: '#111',
  muted: '#f5f5f5',
  mutedForeground: '#666',
  card: '#fff',
  border: '#e5e5e5',
  primary: '#171717',
  primaryForeground: '#fff',
  accent: '#225BE3',
  destructive: '#D70015',
  chart: ['#1', '#2', '#3', '#4', '#5'],
};
const PNG = 'data:image/jpeg;base64,AAAA';

describe('visual pages', () => {
  it('reads the link the Mac writes', () => {
    expect(parseVisualHref('agent-relay-visual:shots.html?title=Shots%20%282%29')).toEqual({ file: 'shots.html', title: 'Shots (2)' });
    expect(parseVisualHref('agent-relay-visual:新版本.html')).toEqual({ file: '新版本.html' });
    expect(parseVisualHref('agent-relay-visual:../x.html')).toBeUndefined();
    expect(parseVisualHref('agent-relay-visual:a/b.html')).toBeUndefined();
    expect(parseVisualHref('agent-relay-visual:a.png')).toBeUndefined();
    expect(parseVisualHref('https://example.com/a.html')).toBeUndefined();
  });

  it("points the page's own images at their data", () => {
    const html = `<img src="a.png" alt="x"><img class=c src='b&amp;c.png'><img src=a.png><img src="other.png"><p src="a.png">`;
    expect(inlineImages(html, { 'a.png': PNG, 'b&c.png': PNG })).toBe(`<img src="${PNG}" alt="x"><img class=c src="${PNG}"><img src="${PNG}"><img src="other.png"><p src="a.png">`);
    // Only image data, never markup.
    expect(inlineImages('<img src="a.png">', { 'a.png': 'data:image/png;base64,AA"><script>' })).toBe('<img src="a.png">');
  });

  it('puts the policy and theme before the page, which cannot loosen them', () => {
    const doc = buildVisualDocument({ html: '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><img src="a.png"></body></html>', images: { 'a.png': PNG }, isolated: true, theme });
    expect(doc.startsWith('<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"')).toBe(true);
    expect(doc.match(/<!doctype/gi)).toHaveLength(1);
    expect(doc).toContain(`<img src="${PNG}">`);
    expect(doc).toContain('--background:#fff');
    expect(doc).toContain('color-scheme:light');
  });

  it("follows Orca's policy: no scripts or network once the page holds the chat's images", () => {
    const isolated = visualCsp(true);
    expect(isolated).toContain("script-src 'none'");
    expect(isolated).not.toContain('https://');
    const open = visualCsp(false);
    expect(open).toContain("script-src 'unsafe-inline' data: blob: https://cdn.jsdelivr.net");
    for (const policy of [isolated, open]) {
      expect(policy).toContain("connect-src 'none'");
      expect(policy).toContain("default-src 'none'");
      expect(policy).toContain("form-action 'none'");
    }
  });

  it('lets the page load nothing but itself', () => {
    expect(allowedInVisual('about:blank')).toBe(true);
    expect(allowedInVisual('about:blank#section')).toBe(true);
    expect(allowedInVisual('https://example.com/')).toBe(false);
    expect(allowedInVisual('file:///etc/hosts')).toBe(false);
    expect(allowedInVisual('javascript:alert(1)')).toBe(false);
  });
});
