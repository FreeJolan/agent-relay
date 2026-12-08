import { getRandomValues } from 'expo-crypto';

// @noble/* (end-to-end encryption) needs crypto.getRandomValues, which Hermes lacks.
const g = globalThis as { crypto?: { getRandomValues?: unknown } };
g.crypto ??= {};
if (typeof g.crypto.getRandomValues !== 'function') {
  g.crypto.getRandomValues = getRandomValues;
}
