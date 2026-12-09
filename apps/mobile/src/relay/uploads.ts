import { UPLOAD_CHUNK_BYTES } from '@agent-relay/protocol';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { newClientMsgId } from './ids';
import type { useRelay } from './RelayProvider';

/** Long edge of images the phone sends (the agent gets plenty of detail; the upload stays small). */
const SEND_EDGE = 1600;

export interface PreparedImage {
  /** Local preview. */
  uri: string;
  base64: string;
  bytes: number;
  width: number;
  height: number;
}

/** Downscales a picked image to a JPEG of at most SEND_EDGE px. */
export async function prepareImage(uri: string, width: number, height: number): Promise<PreparedImage> {
  const context = ImageManipulator.manipulate(uri);
  if (Math.max(width, height) > SEND_EDGE) {
    context.resize(width >= height ? { width: SEND_EDGE } : { height: SEND_EDGE });
  }
  const rendered = await context.renderAsync();
  const saved = await rendered.saveAsync({ format: SaveFormat.JPEG, compress: 0.78, base64: true });
  const base64 = saved.base64 ?? '';
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return { uri: saved.uri, base64, bytes: (base64.length * 3) / 4 - padding, width: saved.width, height: saved.height };
}

type Act = ReturnType<typeof useRelay>['act'];

/**
 * Sends a prepared image to the Mac in pieces (each retried once) and returns its upload id for
 * `send_message.images`. `onProgress` gets 0..1.
 */
export async function uploadImage(act: Act, image: PreparedImage, onProgress?: (fraction: number) => void): Promise<string> {
  const uploadId = `img-${newClientMsgId()}`;
  // Base64 pieces aligned to whole 3-byte groups, so each decodes on its own.
  const chunkChars = (UPLOAD_CHUNK_BYTES / 3) * 4;
  for (let start = 0; start < image.base64.length; start += chunkChars) {
    const data = image.base64.slice(start, start + chunkChars);
    const request = { type: 'upload_image' as const, uploadId, offset: (start / 4) * 3, total: image.bytes, data, mimeType: 'image/jpeg' as const };
    let result = await act(request, 60_000);
    if (!result.ok) result = await act(request, 60_000);
    if (!result.ok) throw new Error(result.error ?? 'upload failed');
    onProgress?.(Math.min(1, (start + data.length) / image.base64.length));
  }
  return uploadId;
}
