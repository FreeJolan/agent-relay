import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { outlineVisual, parseVisualLine, readVisual, scratchFolder, visualMarkdown, withoutVisualLines, withVisualsAsMarkdown, type VisualPage } from './orca-visuals';

const data = mkdtempSync(join(tmpdir(), 'ar-visual-'));
afterAll(() => rmSync(data, { recursive: true, force: true }));

describe('Orca chat visuals', () => {
  it("reads Orca's directive grammar", () => {
    expect(parseVisualLine('::orca-visual{file="shots.html" title="Screenshots"}')).toEqual({ file: 'shots.html', title: 'Screenshots' });
    expect(parseVisualLine('   ::orca-visual{file="新版本.html"}  \r')).toEqual({ file: '新版本.html' });
    expect(parseVisualLine('::orca-visual{file="a.html" future="x"}')).toEqual({ file: 'a.html' });
    for (const line of [
      '    ::orca-visual{file="a.html"}', // four spaces: code
      'see ::orca-visual{file="a.html"}',
      '::orca-visual{file="../a.html"}',
      '::orca-visual{file="dir/a.html"}',
      '::orca-visual{file="a.htm"}',
      '::orca-visual{title="no file"}',
      '::orca-visual{file="a.html" file="b.html"}',
      '::orca-visual{file="a.html"title="x"}',
      '::orca-visual{file="a.html"',
    ]) {
      expect(parseVisualLine(line)).toBeUndefined();
    }
  });

  it("finds a chat's scratch folder the way Orca names it", () => {
    expect(scratchFolder('8eb27b6d-0d02-47bd-bb28-4b73f3fb871b', '/orca')).toBe('/orca/chat-scratch/a4ae943bba9afa0dbfeb860e9f1079c9');
  });

  it("outlines a page's headings and local images, and says when that is all of it", () => {
    const folder = join(data, 'outline');
    mkdirSync(folder);
    writeFileSync(join(folder, 'one.png'), 'png');
    writeFileSync(join(folder, 'two.jpg'), 'jpg');
    writeFileSync(join(data, 'outside.png'), 'png');
    symlinkSync(join(data, 'outside.png'), join(folder, 'link.png'));
    const shots = outlineVisual(
      `<!doctype html><html><head><title>t</title><style>h3{color:red}</style></head><body>
       <h3>First &amp; foremost</h3><img src="one.png" alt="The first">
       <figure><img src='two.jpg'><figcaption>Second <b>one</b></figcaption></figure>
       <img src="one.png"></body></html>`,
      folder,
    );
    expect(shots.images.map((i) => i.src)).toEqual(['one.png', 'two.jpg']);
    expect(shots.images[0]!.alt).toBe('The first');
    expect(shots.outline.map((p) => (p.kind === 'text' ? p.text : p.image.src))).toEqual(['First & foremost', 'one.png', 'two.jpg', 'Second one', 'one.png']);
    expect(shots.complete).toBe(true);

    const rich = (html: string) => outlineVisual(html, folder).complete;
    expect(rich('<p>Some words</p><img src="one.png">')).toBe(false);
    expect(rich('<script>draw()</script><canvas></canvas>')).toBe(false);
    expect(rich('<table><tr><td>1</td></tr></table>')).toBe(false);
    expect(rich('<img src="https://example.com/a.png">')).toBe(false);
    expect(rich('<img src="data:image/png;base64,AAAA">')).toBe(false);
    // Images outside the folder (by path or symlink) are not the page's.
    const outside = outlineVisual('<img src="../outside.png"><img src="/etc/a.png"><img src="link.png"><img src="missing.png">', folder);
    expect(outside.images).toEqual([]);
    expect(outside.complete).toBe(false);
  });

  it('reads a visual of a chat, and refuses what is not one', () => {
    const folder = scratchFolder('chat-1', data);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'page.html'), '<h1>Hi</h1><img src="shot.png">');
    writeFileSync(join(folder, 'shot.png'), 'png');
    writeFileSync(join(folder, 'huge.html'), 'x'.repeat(600 * 1024));
    const page = readVisual('chat-1', 'page.html', data);
    // Real paths (the temp folder itself sits behind a symlink on macOS).
    expect(page.images.map((i) => i.path.endsWith('/chat-scratch/' + folder.split('/').pop() + '/shot.png'))).toEqual([true]);
    expect(readVisual('chat-1', 'page.html', data)).toBe(page);
    expect(() => readVisual('chat-1', 'huge.html', data)).toThrow();
    expect(() => readVisual('chat-1', 'missing.html', data)).toThrow();
    expect(() => readVisual('chat-1', '../chat-1/page.html', data)).toThrow();
    expect(() => readVisual('chat-2', 'page.html', data)).toThrow();
  });

  it('turns visual lines into Markdown, with a link for apps that open the page', () => {
    const page: VisualPage = {
      html: '',
      images: [],
      outline: [
        { kind: 'text', text: 'Before' },
        { kind: 'image', image: { src: 'a b.png', path: '/data/chat scratch/a b.png', alt: 'A [shot]' } },
      ],
      complete: true,
    };
    const text = 'Here they are:\n\n::orca-visual{file="shots.html" title="Shots (2)"}\n\n- one\n\n```\n::orca-visual{file="code.html"}\n```';
    const read = (file: string) => (file === 'shots.html' ? page : undefined);
    const old = withVisualsAsMarkdown(text, read, { locale: 'en', canOpen: false });
    expect(old).toBe('Here they are:\n\n**Shots (2)**\n\nBefore\n\n![A shot](/data/chat%20scratch/a%20b.png)\n\n- one\n\n```\n::orca-visual{file="code.html"}\n```');
    const fresh = withVisualsAsMarkdown(text, read, { locale: 'zh', canOpen: true });
    expect(fresh).toContain('[打开完整页面](agent-relay-visual:shots.html?title=Shots%20%282%29)');
    expect(withVisualsAsMarkdown('no visuals', read, { locale: 'en', canOpen: true })).toBe('no visuals');

    expect(visualMarkdown({ file: 'gone.html' }, undefined, { locale: 'en', canOpen: true })).toBe('**gone**\n\n_This page is no longer on the Mac._');
    expect(visualMarkdown({ file: 'chart.html' }, { ...page, outline: [], complete: false }, { locale: 'en', canOpen: false })).toBe(
      '**chart**\n\n_Part of this page shows only in Orca on the Mac._',
    );
  });

  it('leaves visual lines out of one-line previews', () => {
    expect(withoutVisualLines('Done.\n\n::orca-visual{file="a.html"}\n\nAll good.')).toBe('Done.\n\nAll good.');
    expect(withoutVisualLines(undefined)).toBeUndefined();
  });
});
