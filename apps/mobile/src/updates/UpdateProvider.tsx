import Constants from 'expo-constants';
import { Directory, File, Paths } from 'expo-file-system';
import * as IntentLauncher from 'expo-intent-launcher';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState, Linking, Platform } from 'react-native';
import { downloadInPieces } from './download';
import { availableUpdate, CHECK_INTERVAL_MS, parseManifest, type ReleaseManifest } from './manifest';

/** Where releases are announced; forks set AGENT_RELAY_UPDATE_URL at build time (app.config.ts). */
const UPDATE_URL: string | undefined = Constants.expoConfig?.extra?.updateUrl;
const CURRENT_VERSION = Constants.expoConfig?.version ?? '0.0.0';
const PLATFORM = Platform.OS === 'android' || Platform.OS === 'ios' ? Platform.OS : null;
/** Android's FLAG_GRANT_READ_URI_PERMISSION: lets the package installer read the downloaded APK. */
const GRANT_READ = 1;

export type UpdateError = 'check' | 'download' | 'checksum' | 'install';

export type UpdateState =
  | { phase: 'idle' }
  | { phase: 'checking' }
  | { phase: 'current'; checkedAt: number }
  | { phase: 'available'; release: ReleaseManifest; checkedAt: number }
  /** `progress` is 0–1, or null while the size is unknown. */
  | { phase: 'downloading'; release: ReleaseManifest; progress: number | null }
  | { phase: 'failed'; error: UpdateError; message: string; release?: ReleaseManifest };

interface UpdateValue {
  /** False on the web and in builds without an update URL. */
  supported: boolean;
  currentVersion: string;
  state: UpdateState;
  /** The release the home screen may point at, until the user dismisses it. */
  banner: ReleaseManifest | null;
  check(): void;
  /** Android: download and open the installer. iOS: open TestFlight or the App Store. */
  install(): void;
  dismissBanner(): void;
}

const UpdateContext = createContext<UpdateValue | null>(null);

async function fetchManifest(url: string): Promise<ReleaseManifest> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(url, { cache: 'no-store', signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const manifest = parseManifest(await response.json());
    if (!manifest) throw new Error('invalid manifest');
    return manifest;
  } finally {
    clearTimeout(timer);
  }
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Checks for a newer release on launch, when the app comes back after a while, and on demand. */
export function UpdateProvider({ children }: { children: ReactNode }) {
  const supported = PLATFORM !== null && !!UPDATE_URL && !__DEV__;
  const [state, setState] = useState<UpdateState>({ phase: 'idle' });
  const [dismissed, setDismissed] = useState<string | null>(null);
  const lastCheck = useRef(0);
  const busy = useRef(false);

  const check = useCallback(() => {
    if (!supported || !UPDATE_URL || !PLATFORM || busy.current) return;
    busy.current = true;
    lastCheck.current = Date.now();
    setState({ phase: 'checking' });
    fetchManifest(UPDATE_URL)
      .then((manifest) => {
        const release = availableUpdate(manifest, PLATFORM, CURRENT_VERSION);
        const checkedAt = Date.now();
        setState(release ? { phase: 'available', release, checkedAt } : { phase: 'current', checkedAt });
      })
      .catch((err: unknown) => {
        // Try again the next time the app comes to the front (on iOS's first launch the check
        // runs before the user has allowed network access).
        lastCheck.current = 0;
        setState({ phase: 'failed', error: 'check', message: messageOf(err) });
      })
      .finally(() => {
        busy.current = false;
      });
  }, [supported]);

  useEffect(() => {
    if (!supported) return;
    // Let the relay connect first; the check is not urgent.
    const timer = setTimeout(check, 5_000);
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active' && Date.now() - lastCheck.current > CHECK_INTERVAL_MS) check();
    });
    return () => {
      clearTimeout(timer);
      subscription.remove();
    };
  }, [supported, check]);

  const install = useCallback(() => {
    if (state.phase !== 'available' && !(state.phase === 'failed' && state.release)) return;
    const release = state.release!;
    if (PLATFORM === 'ios') {
      void Linking.openURL(release.ios?.url ?? 'itms-beta://');
      return;
    }
    const apk = release.android;
    if (!apk || busy.current) return;
    busy.current = true;
    setState({ phase: 'downloading', release, progress: null });
    void (async () => {
      let step: UpdateError = 'download';
      try {
        const folder = new Directory(Paths.cache, 'updates');
        folder.create({ intermediates: true, idempotent: true });
        const file = new File(folder, `agent-relay-${release.version}.apk`);
        // Keep only this release's download: a finished APK is reused when the installer was
        // cancelled, and a partial one is continued.
        for (const entry of folder.list()) if (!entry.name.startsWith(file.name)) entry.delete();
        if (apk.size) {
          if (!(file.exists && file.size === apk.size)) {
            await downloadInPieces(apk.url, file, apk.size, (progress) => setState({ phase: 'downloading', release, progress }));
          }
        } else {
          if (file.exists) file.delete();
          await File.downloadFileAsync(apk.url, file, {
            onProgress: ({ bytesWritten, totalBytes }) => {
              setState({ phase: 'downloading', release, progress: totalBytes > 0 ? Math.min(1, bytesWritten / totalBytes) : null });
            },
          });
        }
        if (apk.sha256) {
          step = 'checksum';
          const digest = await file.digest('SHA-256');
          if (digest !== apk.sha256.toLowerCase()) {
            file.delete();
            throw new Error('SHA-256 mismatch');
          }
        }
        step = 'install';
        setState({ phase: 'available', release, checkedAt: Date.now() });
        // Android checks that the APK is signed with the same key as this app before replacing it.
        await IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
          data: file.contentUri,
          type: 'application/vnd.android.package-archive',
          flags: GRANT_READ,
        });
      } catch (err) {
        setState({ phase: 'failed', error: step, message: messageOf(err), release });
      } finally {
        busy.current = false;
      }
    })();
  }, [state]);

  const banner =
    state.phase === 'available' && dismissed !== state.release.version && (PLATFORM === 'android' || !!state.release.ios)
      ? state.release
      : null;
  const dismissBanner = useCallback(() => {
    if (state.phase === 'available') setDismissed(state.release.version);
  }, [state]);

  const value = useMemo(
    () => ({ supported, currentVersion: CURRENT_VERSION, state, banner, check, install, dismissBanner }),
    [supported, state, banner, check, install, dismissBanner],
  );
  return <UpdateContext.Provider value={value}>{children}</UpdateContext.Provider>;
}

export function useAppUpdate(): UpdateValue {
  const value = useContext(UpdateContext);
  if (!value) throw new Error('useAppUpdate must be used inside <UpdateProvider>');
  return value;
}
