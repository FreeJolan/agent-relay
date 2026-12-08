import { describe, expect, it } from 'vitest';
import { artifactRelativePath } from './artifact-path';

const cid = 'aafcdbf3-b5da-49e3-aea8-786519aaebb6';

describe('artifactRelativePath', () => {
  it('maps absolute and file:// paths inside the conversation folder', () => {
    expect(artifactRelativePath(`/Users/me/.gemini/antigravity/brain/${cid}/bot.jpg`, cid, 'notes.md')).toBe('bot.jpg');
    expect(artifactRelativePath(`file:///Users/me/.gemini/antigravity/brain/${cid}/browser_sandbox/screenshots/step%201.png`, cid, 'notes.md')).toBe(
      'browser_sandbox/screenshots/step 1.png',
    );
  });

  it('resolves relative references against the document folder', () => {
    expect(artifactRelativePath('./shot.png', cid, 'walkthrough.md')).toBe('shot.png');
    expect(artifactRelativePath('../a.png', cid, 'docs/w.md')).toBe('a.png');
  });

  it('refuses anything outside the folder or on the web', () => {
    expect(artifactRelativePath('/Users/me/Downloads/x.png', cid, 'w.md')).toBeUndefined();
    expect(artifactRelativePath('../../etc/passwd', cid, 'w.md')).toBeUndefined();
    expect(artifactRelativePath('https://example.com/a.png', cid, 'w.md')).toBeUndefined();
  });
});
