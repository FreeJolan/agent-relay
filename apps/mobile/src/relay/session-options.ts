import type { SessionOptions } from '@agent-relay/protocol';
import { useCallback, useEffect, useState } from 'react';
import { readCached, writeCached } from './history-cache';
import { useRelay } from './RelayProvider';

interface OptionsState {
  id: string;
  options?: SessionOptions;
  /** The Mac answered (not just the phone's copy from last time). */
  fresh: boolean;
  error?: string;
}

const initial = (id: string): OptionsState => {
  const options = readCached(id)?.options;
  return { id, ...(options ? { options } : {}), fresh: false };
};

/**
 * What the phone can change about a session (model, effort, plan mode, images, commands): the
 * phone's copy from last time at once, then the Mac's answer when the session opens. `set` changes
 * one option and takes the Mac's answer. `pending`: nothing to show yet, but options are coming.
 */
export function useSessionOptions(sessionId: string, enabled: boolean) {
  const { query, connection } = useRelay();
  const online = connection.status === 'online';
  const [state, setState] = useState<OptionsState>(() => initial(sessionId));
  const [attempt, setAttempt] = useState(0);
  if (state.id !== sessionId) setState(initial(sessionId));
  const loaded = state.id === sessionId && state.fresh;

  useEffect(() => {
    if (!enabled || !online || loaded) return;
    let alive = true;
    query({ type: 'session_options', sessionId }).then(
      (reply) => {
        if (!alive || reply.type !== 'session_options') return;
        setState({ id: sessionId, options: reply.options, fresh: true });
        writeCached(sessionId, { options: reply.options });
      },
      // Not `fresh`: the request runs again when the connection comes back (or on reload). Cached
      // options stay on screen meanwhile.
      (err: unknown) => alive && setState((prev) => ({ ...prev, error: err instanceof Error ? err.message : String(err) })),
    );
    return () => {
      alive = false;
    };
  }, [enabled, online, loaded, query, sessionId, attempt]);

  // The chip shows the choice at once; the Mac's answer then settles it (or puts the old one back).
  const set = useCallback(
    async (key: 'model' | 'effort' | 'plan', value: string) => {
      let before: SessionOptions | undefined;
      setState((prev) => {
        before = prev.options;
        if (prev.id !== sessionId || !prev.options) return prev;
        const chosen = key === 'plan' ? { plan: value === 'true' } : { [key]: value };
        return { ...prev, options: { ...prev.options, ...chosen } };
      });
      try {
        const reply = await query({ type: 'set_session_option', sessionId, key, value });
        if (reply.type === 'session_options') {
          setState({ id: sessionId, options: reply.options, fresh: true });
          writeCached(sessionId, { options: reply.options });
        }
      } catch (err) {
        setState((prev) => (prev.id === sessionId ? { ...prev, ...(before ? { options: before } : {}) } : prev));
        throw err;
      }
    },
    [query, sessionId],
  );
  const reload = useCallback(() => {
    setState({ id: sessionId, fresh: false });
    setAttempt((n) => n + 1);
  }, [sessionId]);

  const current = state.id === sessionId ? state : undefined;
  return {
    options: current?.options,
    error: current?.error,
    pending: enabled && !current?.options && !current?.error && !current?.fresh,
    set,
    reload,
  };
}
