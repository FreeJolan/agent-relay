import { describe, expect, it } from 'vitest';
import { normalizeRelayUrl } from './config';

describe('relay URL', () => {
  it('accepts a domain, an https URL or the full WebSocket URL', () => {
    expect(normalizeRelayUrl('relay.example.com')).toBe('wss://relay.example.com/api/ws');
    expect(normalizeRelayUrl('https://relay.example.com/')).toBe('wss://relay.example.com/api/ws');
    expect(normalizeRelayUrl('wss://relay.example.com/api/ws')).toBe('wss://relay.example.com/api/ws');
    expect(normalizeRelayUrl('http://localhost:3000')).toBe('ws://localhost:3000/api/ws');
    expect(() => normalizeRelayUrl('ftp://x')).toThrow();
  });
});
