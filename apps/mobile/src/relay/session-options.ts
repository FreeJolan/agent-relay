import type { SessionOptions } from '@agent-relay/protocol';
import { useCallback, useEffect, useState } from 'react';
import { useRelay } from './RelayProvider';

/**
 * What the phone can change about a session (model, effort, plan mode, images, commands), loaded
 * from the Mac when the session opens. `set` changes one option and takes the Mac's answer.
 */
export function useSessionOptions(sessionId: string, enabled: boolean) {
  const { query, connection } = useRelay();
  const online = connection.status === 'online';
  const [state, setState] = useState<{ id: string; options?: SessionOptions; error?: string }>({ id: sessionId });
  const [attempt, setAttempt] = useState(0);
  if (state.id !== sessionId) setState({ id: sessionId });
  const loaded = state.id === sessionId && state.options !== undefined;

  useEffect(() => {
    if (!enabled || !online || loaded) return;
    let alive = true;
    query({ type: 'session_options', sessionId }).then(
      (reply) => alive && reply.type === 'session_options' && setState({ id: sessionId, options: reply.options }),
      (err: unknown) => alive && setState({ id: sessionId, error: err instanceof Error ? err.message : String(err) }),
    );
    return () => {
      alive = false;
    };
  }, [enabled, online, loaded, query, sessionId, attempt]);

  const set = useCallback(
    async (key: 'model' | 'effort' | 'plan', value: string) => {
      const reply = await query({ type: 'set_session_option', sessionId, key, value });
      if (reply.type === 'session_options') setState({ id: sessionId, options: reply.options });
    },
    [query, sessionId],
  );
  const reload = useCallback(() => {
    setState({ id: sessionId });
    setAttempt((n) => n + 1);
  }, [sessionId]);

  return { options: state.id === sessionId ? state.options : undefined, error: state.error, set, reload };
}
