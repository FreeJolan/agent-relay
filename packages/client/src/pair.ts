import { decodeOffer, generateKeyPair, pairingProof } from '@agent-relay/crypto';
import type { PairRequest, PlainMacMessage, PhoneToRelay, RelayToPhone, UiLocale } from '@agent-relay/protocol';

/** What the phone keeps (in secure storage) after pairing with one Mac. */
export interface PairedMachine {
  url: string;
  machineId: string;
  machineName: string;
  macPub: string;
  deviceId: string;
  token: string;
  /** Phone static X25519 key pair (base64url). */
  devicePublicKey: string;
  deviceSecretKey: string;
  pairedAt: number;
}

/**
 * Why pairing failed. The app shows its own text for `code` (in the user's language);
 * `message` is English, or the Mac's text in the requested locale for `mac_refused`.
 */
export type PairingErrorCode =
  | 'invalid_code'
  | 'expired'
  | 'no_answer'
  | 'relay_unreachable'
  | 'rejected'
  | 'closed'
  | 'mac_offline'
  | 'relay_error'
  | 'mac_refused';

export class PairingError extends Error {
  constructor(
    readonly code: PairingErrorCode,
    message: string,
    readonly params: Record<string, string | number> = {},
  ) {
    super(message);
    this.name = 'PairingError';
  }
}

export interface PairOptions {
  deviceName: string;
  timeoutMs?: number;
  now?: () => number;
  /** Language for the Mac's answer. */
  locale?: UiLocale;
}

/**
 * Completes pairing from the QR text: connects with the pre-registered token,
 * sends the proof bound to a freshly generated device key, and waits for the
 * Mac's verdict.
 */
export function pair(offerText: string, options: PairOptions): Promise<PairedMachine> {
  let offer: ReturnType<typeof decodeOffer>;
  try {
    offer = decodeOffer(offerText);
  } catch (err) {
    return Promise.reject(new PairingError('invalid_code', err instanceof Error ? err.message : 'Not an Agent Relay pairing code.'));
  }
  const now = options.now ?? Date.now;
  if (offer.exp < now()) {
    return Promise.reject(new PairingError('expired', 'This pairing code has expired. Run `npm run agent-relay -- pair` on the Mac again.'));
  }
  const keys = generateKeyPair();

  return new Promise((resolve, reject) => {
    const ws = new WebSocket(offer.url);
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ws.close(1000, 'pairing done');
      if (error) {
        reject(error);
      } else {
        resolve({
          url: offer.url,
          machineId: offer.machineId,
          machineName: offer.machineName,
          macPub: offer.macPub,
          deviceId: offer.deviceId,
          token: offer.token,
          devicePublicKey: keys.publicKey,
          deviceSecretKey: keys.secretKey,
          pairedAt: now(),
        });
      }
    };
    const timer = setTimeout(
      () => finish(new PairingError('no_answer', 'No answer from the Mac. Is the agent-relay daemon running there?')),
      options.timeoutMs ?? 20_000,
    );
    const send = (frame: PhoneToRelay) => ws.send(JSON.stringify(frame));

    ws.onopen = () => send({ t: 'auth', deviceId: offer.deviceId, token: offer.token });
    ws.onerror = () =>
      finish(new PairingError('relay_unreachable', `Cannot reach the relay at ${offer.url}. Check the network and try again.`, { url: offer.url }));
    ws.onclose = (ev) => {
      if (ev.code === 4401) finish(new PairingError('rejected', 'The relay rejected this pairing code (expired or already used). Create a new one on the Mac.'));
      else finish(new PairingError('closed', `The connection closed (${ev.code}). Try again.`, { code: ev.code }));
    };
    ws.onmessage = (ev) => {
      const frame = JSON.parse(String(ev.data)) as RelayToPhone;
      if (frame.t === 'ready') {
        const request: PairRequest = {
          type: 'pair',
          deviceId: offer.deviceId,
          devicePub: keys.publicKey,
          name: options.deviceName,
          proof: pairingProof(offer.secret, offer.machineId, offer.deviceId, keys.publicKey),
          ...(options.locale ? { locale: options.locale } : {}),
        };
        send({ t: 'msg', d: JSON.stringify(request) });
      } else if (frame.t === 'mac' && !frame.online) {
        finish(new PairingError('mac_offline', 'The Mac is offline. Start agent-relay there and try again.'));
      } else if (frame.t === 'error') {
        finish(new PairingError('relay_error', frame.message, { message: frame.message }));
      } else if (frame.t === 'msg') {
        let message: PlainMacMessage;
        try {
          message = JSON.parse(frame.d) as PlainMacMessage;
        } catch {
          return;
        }
        if (message.type !== 'pair_result') return;
        finish(message.ok ? undefined : new PairingError('mac_refused', message.error, { message: message.error, reason: message.code ?? '' }));
      }
    };
  });
}
