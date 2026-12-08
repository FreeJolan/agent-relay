import type { HealthCheck, HealthGroup, SessionSource, SourceError } from '@agent-relay/protocol';
import type { T } from './i18n';

const SOURCE_TITLE: Record<SessionSource, string> = { orca: 'Orca', antigravity: 'Antigravity', codex: 'Codex' };
/** The self-check item that repeats a source's listing failure. */
const LIST_CHECK: Record<SessionSource, string> = { orca: 'orca.list', antigravity: 'antigravity.list', codex: 'codex.data' };

/** A self-check group's title: "Mac", "Network", or the app's name. */
export function groupTitle(group: HealthGroup, t: T): string {
  switch (group) {
    case 'mac':
      return t('health.group.mac');
    case 'network':
      return t('health.group.network');
    default:
      return SOURCE_TITLE[group];
  }
}

export interface Problem {
  key: string;
  severe: boolean;
  title: string;
  detail?: string;
  fix?: string;
}

/** "Orca · Sessions", or just the label when it already names the group ("Orca 1.4.294"). */
export function checkTitle(check: HealthCheck, t: T): string {
  const group = groupTitle(check.group, t);
  return check.label.startsWith(group) ? check.label : `${group} · ${check.label}`;
}

/** Live listing failures first, then the self-check's problems (without repeating a failure). */
export function macProblems(errors: SourceError[], checks: HealthCheck[] | undefined, t: T): Problem[] {
  const failing = new Set(errors.map((e) => LIST_CHECK[e.source]));
  return [
    ...errors.map((e) => ({
      key: `error:${e.source}`,
      severe: true,
      title: t('health.listFailed', { source: SOURCE_TITLE[e.source] ?? e.source }),
      detail: e.message,
    })),
    ...(checks ?? [])
      .filter((c) => (c.level === 'warn' || c.level === 'fail') && !failing.has(c.id))
      .map((c) => ({
        key: c.id,
        severe: c.level === 'fail',
        title: checkTitle(c, t),
        ...(c.detail ? { detail: c.detail } : {}),
        ...(c.fix ? { fix: c.fix } : {}),
      })),
  ];
}

/** How to show a fix: commands are run on the Mac, everything else is an instruction. */
export function fixText(fix: string, t: T): string {
  return /^npm |^npx /.test(fix) ? t('health.fix.runOnMac', { command: fix }) : t('health.fix.do', { fix });
}
