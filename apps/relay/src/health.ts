/** Plain HTTPS reachability check, also used by the V5 probe page. */
export function GET(): Response {
  return Response.json(
    { ok: true, region: process.env.VERCEL_REGION ?? 'local', now: Date.now() },
    { headers: { 'cache-control': 'no-store' } },
  );
}
