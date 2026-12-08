import type { HealthCheck } from '@agent-relay/protocol';
import { describe, expect, it } from 'vitest';
import { checkTitle, fixText, macProblems } from './health-text';
import { translatorFor } from './i18n/translate';

const en = translatorFor('en');
const zh = translatorFor('zh');

const check = (id: string, level: HealthCheck['level'], label: string, extra: Partial<HealthCheck> = {}): HealthCheck => ({
  id,
  group: id.split('.')[0] as HealthCheck['group'],
  label,
  level,
  ...extra,
});

describe('health text', () => {
  it('titles a check without repeating its group', () => {
    expect(checkTitle(check('orca.app', 'warn', 'Orca 1.4.294'), en)).toBe('Orca 1.4.294');
    expect(checkTitle(check('orca.list', 'fail', 'Sessions'), en)).toBe('Orca · Sessions');
    expect(checkTitle(check('mac.hooks_server', 'fail', 'Question forwarding'), en)).toBe('Mac · Question forwarding');
    expect(checkTitle(check('mac.hooks_server', 'fail', '提问转发'), zh)).toBe('电脑 · 提问转发');
  });

  it('lists listing failures first and drops the self-check item that repeats one', () => {
    const items = macProblems(
      [{ source: 'orca', message: 'orca agent list: timed out after 15 s' }],
      [
        check('orca.app', 'ok', 'Orca 1.4.294'),
        check('orca.list', 'fail', 'Sessions', { detail: 'Cannot read' }),
        check('antigravity.sidecar', 'warn', 'Sending as you', { detail: 'The extension is not running', fix: 'Restart Antigravity' }),
        check('codex.data', 'skip', 'Codex'),
      ],
      en,
    );
    expect(items.map((i) => [i.key, i.severe])).toEqual([
      ['error:orca', true],
      ['antigravity.sidecar', false],
    ]);
    expect(items[0]).toMatchObject({ title: "Couldn't read Orca sessions", detail: 'orca agent list: timed out after 15 s' });
    expect(items[1]).toMatchObject({ title: 'Antigravity · Sending as you', fix: 'Restart Antigravity' });
    expect(macProblems([], undefined, en)).toEqual([]);
  });

  it('says where a fix is done', () => {
    expect(fixText('npm run agent-relay -- hooks install', en)).toBe('Run on the Mac: npm run agent-relay -- hooks install');
    expect(fixText('Open Orca', en)).toBe('Fix: Open Orca');
    expect(fixText('npm run agent-relay -- hooks install', zh)).toBe('在电脑上运行：npm run agent-relay -- hooks install');
  });
});
