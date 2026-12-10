import {
  pair,
  RelayClient,
  SessionStore,
  type ConnectionInfo,
  type HistoryView,
  type OutgoingMessage,
  type PairedMachine,
} from '@agent-relay/client';
import { describeHistory, type HealthReport, type MacMessage, type PhoneRequest, type Session, type SourceError } from '@agent-relay/protocol';
import Constants from 'expo-constants';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AppState, Platform } from 'react-native';
import { useI18n, type T } from '../i18n';
import { clearCached, readCached } from './history-cache';
import { newClientMsgId } from './ids';
import { Outbox, type Draft } from './outbox';
import { clearMachine, loadMachine, saveMachine } from './storage';

const APP_VERSION = Constants.expoConfig?.version ?? '0.0.0';
const ACTION_TIMEOUT_MS = 35_000;

export interface ActionResult {
  ok: boolean;
  error?: string;
  /** send_message: 'user' or 'system' delivery. stop_session: 'interrupted' when the turn was cut off, 'idle' when it had ended. */
  detail?: string;
}

/** Request payloads without reqId (the provider assigns it). */
type WithoutReqId<T> = T extends unknown ? Omit<T, 'reqId'> : never;
type ActionRequest = WithoutReqId<
  Extract<
    PhoneRequest,
    {
      type: 'send_message' | 'answer' | 'decide' | 'create_session' | 'stop_session' | 'upload_image' | 'compact_session' | 'rename_session' | 'mark_read';
    }
  >
>;
type QueryRequest = WithoutReqId<
  Extract<PhoneRequest, { type: 'list_targets' | 'session_changes' | 'read_change' | 'health' | 'read_image' | 'read_visual' | 'session_options' | 'set_session_option' }>
>;
/** Replies that carry the request's reqId. */
type Reply = Extract<MacMessage, { reqId?: string }>;

export { newClientMsgId };
/** How often sent messages and local changes are checked for having lapsed. */
const TICK_MS = 5_000;

interface RelayContextValue {
  /** Storage has been read. */
  loaded: boolean;
  /** Set when the Mac or relay rejected this phone and its pairing was wiped. */
  unpairedNotice: string | null;
  machine: PairedMachine | null;
  connection: ConnectionInfo;
  store: SessionStore;
  pairWith(code: string): Promise<void>;
  unpair(): Promise<void>;
  refresh(): boolean;
  watch(sessionId: string | null): void;
  /** Shows the phone's copy of a session (from last time) before it opens. */
  prime(sessionId: string): void;
  readSession(sessionId: string, limit?: number): boolean;
  /** Ask for the page before the oldest event held. False if there is nothing to ask for. */
  loadOlder(sessionId: string): boolean;
  /** send_message / answer / decide…; resolves with the Mac's verdict. Safe to retry a send with the same clientMsgId. */
  act(request: ActionRequest, timeoutMs?: number): Promise<ActionResult>;
  /** list_targets / session_changes / read_change: resolves with the reply, or throws with a readable message. */
  query(request: QueryRequest): Promise<Reply>;
  /** Shows a message in its conversation at once and sends it (see outbox.ts). */
  sendMessage(draft: Draft): void;
  retryMessage(id: string): void;
  /** A failed message taken back to be changed (it leaves the conversation). */
  takeBackMessage(id: string): Draft | undefined;
  discardMessage(id: string): void;
}

const RelayContext = createContext<RelayContextValue | null>(null);

export function RelayProvider({ children }: { children: ReactNode }) {
  const { locale, t } = useI18n();
  const [loaded, setLoaded] = useState(false);
  const [machine, setMachine] = useState<PairedMachine | null>(null);
  const [connection, setConnection] = useState<ConnectionInfo>({ status: 'stopped' });
  const [wasUnpaired, setWasUnpaired] = useState(false);
  const store = useMemo(() => new SessionStore(), []);
  const clientRef = useRef<RelayClient | null>(null);
  const waiters = useRef(new Map<string, (m: Reply) => void>());
  // Read by the client and by stable callbacks; kept current after each language change.
  const localeRef = useRef(locale);
  const tRef = useRef<T>(t);
  useEffect(() => {
    localeRef.current = locale;
    tRef.current = t;
    // The Mac renders its texts (health checks, errors) in the language the phone says.
    clientRef.current?.setLocale(locale);
  }, [locale, t]);

  useEffect(() => {
    loadMachine()
      .then(setMachine)
      .finally(() => setLoaded(true));
  }, []);

  // One client per paired Mac; connected only while the app is in the foreground.
  useEffect(() => {
    if (!machine) return;
    let reqSeq = 0;
    const client = new RelayClient({
      machine,
      app: `agent-relay-${Platform.OS}`,
      version: APP_VERSION,
      locale: localeRef.current,
      features: ['rich-history', 'visuals'],
      describeHeld: (sessionId) => {
        const held = store.history(sessionId);
        return held?.stable && held.events.length ? describeHistory(held.events) : undefined;
      },
      onStatus: (info) => {
        setConnection(info);
        if (info.status === 'not_paired') {
          // Revoked on the Mac (or keys no longer match): wipe the keys and everything shown,
          // so a lost or shared phone keeps nothing once it is revoked.
          store.clear();
          clearCached();
          void clearMachine().finally(() => {
            setWasUnpaired(true);
            setMachine(null);
          });
        }
      },
      onMessage: (message) => {
        const reqId = 'reqId' in message ? message.reqId : undefined;
        if (reqId && waiters.current.has(reqId) && message.type !== 'history') {
          waiters.current.get(reqId)!(message as Reply);
          // A self-check answer also updates the problems shown above the session list.
          if (message.type !== 'health') return;
        }
        if (store.apply(message).resync) client.request({ type: 'list_sessions', reqId: `resync-${++reqSeq}` });
      },
    });
    clientRef.current = client;
    if (AppState.currentState !== 'background') client.start();
    const subscription = AppState.addEventListener('change', (state) => {
      // 'inactive' (iOS control center, app switcher) keeps the connection; background drops it.
      if (state === 'active') client.start();
      else if (state === 'background') client.stop();
    });
    return () => {
      subscription.remove();
      client.stop();
      clientRef.current = null;
    };
  }, [machine, store]);

  const pairWith = useCallback(
    async (code: string) => {
      const deviceName = Constants.deviceName ?? `${Platform.OS} phone`;
      const paired = await pair(code, { deviceName, locale: localeRef.current });
      await saveMachine(paired);
      store.clear();
      clearCached();
      setWasUnpaired(false);
      setMachine(paired);
    },
    [store],
  );

  const unpair = useCallback(async () => {
    clientRef.current?.stop();
    await clearMachine();
    store.clear();
    clearCached();
    setMachine(null);
    setConnection({ status: 'stopped' });
  }, [store]);

  // Stable identities: screens put these in effect deps, and `connection` changes on every
  // Mac message. A changing `watch` re-ran the detail screen's focus effect on each push,
  // which re-sent watch_session, which made the Mac push again (a feedback loop).
  const refresh = useCallback(
    () => clientRef.current?.request({ type: 'list_sessions', reqId: `refresh-${Date.now()}` }) ?? false,
    [],
  );
  // A session about to open: show the phone's copy from last time (if any) on its first frame.
  const prime = useCallback(
    (sessionId: string) => {
      if (store.history(sessionId)) return;
      const cached = readCached(sessionId)?.history;
      if (cached) store.seedHistory(sessionId, cached);
    },
    [store],
  );
  // Tell the Mac what the phone holds of the session, so it sends only what changed.
  const watch = useCallback(
    (sessionId: string | null) => {
      if (!sessionId) return clientRef.current?.watch(null);
      prime(sessionId);
      const held = store.history(sessionId);
      clientRef.current?.watch(sessionId, held?.stable && held.events.length ? describeHistory(held.events) : undefined);
    },
    [prime, store],
  );
  const readSession = useCallback(
    (sessionId: string, limit = 50) =>
      clientRef.current?.request({ type: 'read_session', reqId: `read-${Date.now()}`, sessionId, limit }) ?? false,
    [],
  );

  const act = useCallback((request: ActionRequest, timeoutMs = ACTION_TIMEOUT_MS): Promise<ActionResult> => {
    const reqId = `act-${newClientMsgId()}`;
    return new Promise<ActionResult>((resolve) => {
      const timer = setTimeout(() => {
        waiters.current.delete(reqId);
        resolve({ ok: false, error: tRef.current('relay.actionTimeout') });
      }, timeoutMs);
      waiters.current.set(reqId, (m) => {
        clearTimeout(timer);
        waiters.current.delete(reqId);
        if (m.type === 'action_result') resolve({ ok: m.ok, ...(m.error ? { error: m.error } : {}), ...(m.detail ? { detail: m.detail } : {}) });
        else resolve({ ok: false, error: m.type === 'error' ? m.message : tRef.current('relay.unexpectedReply') });
      });
      const sent = clientRef.current?.request({ ...request, reqId } as PhoneRequest);
      if (!sent) {
        clearTimeout(timer);
        waiters.current.delete(reqId);
        resolve({ ok: false, error: tRef.current('relay.notConnected') });
      }
    });
  }, []);

  const query = useCallback((request: QueryRequest): Promise<Reply> => {
    const reqId = `q-${newClientMsgId()}`;
    return new Promise<Reply>((resolve, reject) => {
      const timer = setTimeout(() => {
        waiters.current.delete(reqId);
        reject(new Error(tRef.current('relay.queryTimeout')));
      }, ACTION_TIMEOUT_MS);
      waiters.current.set(reqId, (m) => {
        clearTimeout(timer);
        waiters.current.delete(reqId);
        if (m.type === 'error') reject(new Error(m.message));
        else resolve(m);
      });
      if (!clientRef.current?.request({ ...request, reqId } as PhoneRequest)) {
        clearTimeout(timer);
        waiters.current.delete(reqId);
        reject(new Error(tRef.current('relay.notConnected')));
      }
    });
  }, []);

  // Made on first use (it sends through `act`, which must not run while rendering).
  const outboxRef = useRef<Outbox | null>(null);
  const outbox = useCallback(() => (outboxRef.current ??= new Outbox(store, act)), [store, act]);
  useEffect(() => {
    store.setDeliveredListener((delivered) => outbox().delivered(delivered));
    // Sent messages that never show up, and local changes the Mac never confirmed, lapse.
    const timer = setInterval(() => {
      if (store.hasLocalState) store.tick();
      outboxRef.current?.prune();
    }, TICK_MS);
    return () => {
      clearInterval(timer);
      store.setDeliveredListener(undefined);
    };
  }, [outbox, store]);
  const sendMessage = useCallback((draft: Draft) => void outbox().send(draft), [outbox]);
  const retryMessage = useCallback((id: string) => outbox().retry(id), [outbox]);
  const takeBackMessage = useCallback((id: string) => outbox().takeBack(id), [outbox]);
  const discardMessage = useCallback((id: string) => outbox().discard(id), [outbox]);

  const loadOlder = useCallback(
    (sessionId: string) => {
      const history = store.history(sessionId);
      const oldest = history?.events[0]?.seq;
      if (!history?.stable || !history.hasMore || oldest === undefined) return false;
      return clientRef.current?.request({ type: 'read_session', reqId: `older-${Date.now()}`, sessionId, limit: 50, before: oldest }) ?? false;
    },
    [store],
  );

  const unpairedNotice = wasUnpaired ? t('relay.unpaired') : null;
  const value = useMemo<RelayContextValue>(
    () => ({
      loaded,
      unpairedNotice,
      machine,
      connection,
      store,
      pairWith,
      unpair,
      refresh,
      watch,
      prime,
      readSession,
      loadOlder,
      act,
      query,
      sendMessage,
      retryMessage,
      takeBackMessage,
      discardMessage,
    }),
    [loaded, unpairedNotice, machine, connection, store, pairWith, unpair, refresh, watch, prime, readSession, loadOlder, act, query, sendMessage, retryMessage, takeBackMessage, discardMessage],
  );

  return <RelayContext.Provider value={value}>{children}</RelayContext.Provider>;
}

export function useRelay(): RelayContextValue {
  const value = useContext(RelayContext);
  if (!value) throw new Error('useRelay must be used inside <RelayProvider>');
  return value;
}

/** Re-renders when the store changes. */
function useStoreVersion(store: SessionStore): number {
  return useSyncExternalStore(store.subscribe, store.getVersion, store.getVersion);
}

export function useSessions(): Session[] {
  const { store } = useRelay();
  useStoreVersion(store);
  return store.list();
}

export function useSession(sessionId: string): Session | undefined {
  const { store } = useRelay();
  useStoreVersion(store);
  return store.get(sessionId);
}

export function useHistory(sessionId: string): HistoryView | undefined {
  const { store } = useRelay();
  useStoreVersion(store);
  return store.history(sessionId);
}

/** Messages sent to the session that its history does not show yet. */
export function useOutgoing(sessionId: string): readonly OutgoingMessage[] {
  const { store } = useRelay();
  useStoreVersion(store);
  return store.outgoing(sessionId);
}

/** Problems to show above the session list: sources that failed to list, and the Mac's self-check. */
export function useMacHealth(): { errors: SourceError[]; health: HealthReport | undefined } {
  const { store } = useRelay();
  useStoreVersion(store);
  return { errors: store.errors, health: store.health };
}

/** Re-render on an interval, for relative times. */
export function useNow(intervalMs = 10_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
