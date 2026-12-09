import type { Session, SessionStatus } from '@agent-relay/protocol';
import type { MessageKey, T } from './i18n';
import type { Theme } from './theme';

/** "5 minutes ago". */
export function relativeTime(ms: number, t: T, now = Date.now()): string {
  if (!ms) return '';
  const seconds = Math.max(0, Math.round((now - ms) / 1000));
  if (seconds < 45) return t('time.justNow');
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return t('time.minutesAgo', { count: minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 24) return t('time.hoursAgo', { count: hours });
  const days = Math.round(hours / 24);
  if (days < 30) return t('time.daysAgo', { count: days });
  return new Date(ms).toLocaleDateString(t('meta.dateLocale'));
}

const STATUS_KEY: Record<SessionStatus, MessageKey> = {
  running: 'status.running',
  waiting_answer: 'status.waitingAnswer',
  needs_approval: 'status.needsApproval',
  waiting_desktop: 'status.waitingDesktop',
  idle: 'status.idle',
  error: 'status.error',
};

export function statusLabel(status: SessionStatus, t: T): string {
  return t(STATUS_KEY[status]);
}

export function statusColors(status: SessionStatus, t: Theme): { fg: string; bg: string } {
  switch (status) {
    case 'running':
      return { fg: t.warn, bg: t.warnSoft };
    case 'waiting_answer':
    case 'needs_approval':
    case 'waiting_desktop':
      return { fg: t.attention, bg: t.attentionSoft };
    case 'error':
      return { fg: t.bad, bg: t.badSoft };
    default:
      return { fg: t.muted, bg: t.code };
  }
}

export function agentLabel(session: Session, t: T): string {
  if (session.source === 'antigravity') return 'Antigravity';
  if (session.source === 'codex') return 'Codex';
  const agent = session.agent === 'claude' ? 'Claude' : session.agent;
  return session.surface === 'terminal' ? t('agent.orcaTerminal', { agent }) : `${agent} · Orca`;
}

/** The agent's name: "Claude", "Antigravity", "Codex". */
export function agentName(session: Session): string {
  if (session.source === 'antigravity') return 'Antigravity';
  if (session.source === 'codex') return 'Codex';
  return session.agent === 'claude' ? 'Claude' : session.agent;
}
