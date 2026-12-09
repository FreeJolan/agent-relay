import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { claudeImage, entryToEvents } from './adapters/claude-transcript';
import { mediaPath, stepsToEvents } from './adapters/antigravity';
import { fitSize, ImageCache, readLineAt, resolveLinkedImage, toPhoneImage } from './images';

const dir = mkdtempSync(join(tmpdir(), 'ar-images-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// 2×1 PNG
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAEElEQVR4nGP4z8DAwMDAAAAJ/gF/v7wJuQAAAABJRU5ErkJggg==';

describe('images', () => {
  it('only shrinks images that are larger than the edge', () => {
    expect(fitSize(200, 100, 1280)).toEqual({ width: 200, height: 100, scaled: false });
    expect(fitSize(3000, 1500, 1280)).toEqual({ width: 1280, height: 640, scaled: true });
    expect(fitSize(1000, 4000, 1280)).toEqual({ width: 320, height: 1280, scaled: true });
  });

  it('serves linked images only from inside the given folders', () => {
    const root = join(dir, 'ws');
    mkdirSync(join(root, 'docs'), { recursive: true });
    writeFileSync(join(root, 'docs', 'shot.png'), Buffer.from(PNG, 'base64'));
    writeFileSync(join(dir, 'outside.png'), Buffer.from(PNG, 'base64'));
    symlinkSync(join(dir, 'outside.png'), join(root, 'link.png'));
    expect(resolveLinkedImage('docs/shot.png', [root])).toMatch(/docs\/shot\.png$/);
    expect(resolveLinkedImage(`file://${join(root, 'docs', 'shot.png')}`, [root])).toMatch(/docs\/shot\.png$/);
    expect(() => resolveLinkedImage('../outside.png', [root])).toThrow();
    expect(() => resolveLinkedImage(join(dir, 'outside.png'), [root])).toThrow();
    expect(() => resolveLinkedImage('link.png', [root])).toThrow(); // symlink pointing out
    expect(() => resolveLinkedImage('docs/notes.md', [root])).toThrow();
  });

  it('reads one long line at a byte offset', async () => {
    const path = join(dir, 'lines.jsonl');
    const long = 'x'.repeat(3 * 1024 * 1024);
    writeFileSync(path, `first\n${long}\nlast\n`);
    expect(await readLineAt(path, 0)).toBe('first');
    expect((await readLineAt(path, 6)).length).toBe(long.length);
    expect(await readLineAt(path, 6 + long.length + 1)).toBe('last');
  });

  it('finds Claude images pasted by the user and returned by tools', async () => {
    const lines = [
      { type: 'user', message: { content: [{ type: 'text', text: 'this one [Image #1]' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }] } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/a.png' } }] } },
      {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }] }] },
      },
    ];
    const text = lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
    const path = join(dir, 'claude.jsonl');
    writeFileSync(path, text);
    const names = new Map<string, string>();
    let offset = 0;
    const events = lines.flatMap((entry) => {
      const out = entryToEvents('orca:s', offset, entry, names);
      offset += Buffer.byteLength(JSON.stringify(entry)) + 1;
      return out;
    });
    const user = events.find((e) => e.kind === 'user_msg')!;
    const result = events.find((e) => e.kind === 'tool_result')!;
    // The size comes from the PNG header, so the phone can size the placeholder before loading it.
    expect(user.images).toEqual([{ id: '0.1', width: 2, height: 1 }]);
    expect(result.images).toHaveLength(1);
    const a = await claudeImage(path, user.images![0]!.id);
    expect('data' in a && a.data.equals(Buffer.from(PNG, 'base64'))).toBe(true);
    const b = await claudeImage(path, result.images![0]!.id);
    expect('data' in b && b.mediaType).toBe('image/png');
    await expect(claudeImage(path, '0.0')).rejects.toThrow(); // a text block
    await expect(claudeImage(path, '../../etc')).rejects.toThrow();
  });

  it('lists Antigravity step media as images', () => {
    const events = stepsToEvents('antigravity:x', [
      { step_index: 3, type: 'USER_INPUT', content: 'look', media: [{ mime_type: 'image/png', uri: '/brain/x/.user_uploaded/a.png' }] },
      { step_index: 4, type: 'GENERIC', status: 'DONE', media: [{ mime_type: 'image/jpeg', uri: 'file:///brain/x/media/b%20c.jpg' }] },
    ]);
    expect(events[0]!.images).toEqual([{ id: '3.0' }]);
    expect(events[1]!.images).toEqual([{ id: '4.0' }]);
    expect(mediaPath('file:///brain/x/media/b%20c.jpg')).toBe('/brain/x/media/b c.jpg');
  });

  it('keeps the cache under its size by dropping the least recently used', () => {
    const cache = new ImageCache(100);
    cache.set('a', { dataUrl: 'x'.repeat(40), width: 1, height: 1 });
    cache.set('b', { dataUrl: 'x'.repeat(40), width: 1, height: 1 });
    cache.get('a');
    cache.set('c', { dataUrl: 'x'.repeat(40), width: 1, height: 1 });
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBeDefined();
    expect(cache.get('c')).toBeDefined();
  });

  it.runIf(existsSync('/usr/bin/sips'))('converts to a JPEG without enlarging small images', async () => {
    const image = await toPhoneImage({ data: Buffer.from(PNG, 'base64'), mediaType: 'image/png' });
    expect(image.dataUrl.startsWith('data:image/jpeg;base64,')).toBe(true);
    expect([image.width, image.height]).toEqual([2, 1]);
  });
});
