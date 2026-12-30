export const DAEMON_VERSION = '0.10.2';
/** `orca agent list / read / send` shipped in Orca 1.4.290. */
export const MIN_ORCA_VERSION = '1.4.290';

/** `a >= b` for dotted numeric versions (`1.4.294` >= `1.4.290`). */
export function versionAtLeast(a: string, b: string): boolean {
  const pa = a.split(/[.-]/).map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(/[.-]/).map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y;
  }
  return true;
}
