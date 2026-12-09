/** True when `version` (x.y.z, the Mac's daemon) is at least `min`. */
export function daemonAtLeast(version: string | undefined, min: string): boolean {
  if (!version) return false;
  const [a, b] = [version, min].map((v) => v.split('.').map((n) => Number.parseInt(n, 10) || 0));
  for (let i = 0; i < 3; i++) if ((a![i] ?? 0) !== (b![i] ?? 0)) return (a![i] ?? 0) > (b![i] ?? 0);
  return true;
}
