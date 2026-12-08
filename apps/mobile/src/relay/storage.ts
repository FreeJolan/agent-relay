import type { PairedMachine } from '@agent-relay/client';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

const KEY = 'agent-relay.machine.v1';

/**
 * The pairing (relay token + device secret key) lives in the Keychain / Android
 * Keystore. Web has no secure store; localStorage is used there for testing only.
 */
export async function loadMachine(): Promise<PairedMachine | null> {
  const raw = Platform.OS === 'web' ? globalThis.localStorage?.getItem(KEY) : await SecureStore.getItemAsync(KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as PairedMachine;
  } catch {
    return null;
  }
}

export async function saveMachine(machine: PairedMachine): Promise<void> {
  const raw = JSON.stringify(machine);
  if (Platform.OS === 'web') globalThis.localStorage?.setItem(KEY, raw);
  else await SecureStore.setItemAsync(KEY, raw, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY });
}

export async function clearMachine(): Promise<void> {
  if (Platform.OS === 'web') globalThis.localStorage?.removeItem(KEY);
  else await SecureStore.deleteItemAsync(KEY);
}
