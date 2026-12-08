# Self-hosting the relay

The relay is a Vercel project (`apps/relay`) with two functions: `api/ws` (the WebSocket gateway) and `api/health`. It keeps no state of its own; device records and messages go through an Upstash Redis database that the daemon on your Mac uses too.

## What you need

- A [Vercel](https://vercel.com) account. WebSocket functions run for up to `maxDuration` seconds (800 in `apps/relay/vercel.json`), which needs a paid plan; on Hobby, lower `maxDuration` in `vercel.json` and `RELAY_MAX_DURATION_MS` (the app reconnects before the limit either way).
- An [Upstash](https://upstash.com) Redis database. The free plan (500K commands and 10 GB a month) is plenty for one person; see [usage](how-it-works.md#usage-and-cost).
- Optionally a domain of your own (recommended, see [mainland China](#mainland-china)).

Put the relay and the Redis database in the same region, close to your Mac (the default is Singapore, `sin1`).

## Steps

1. Fork or clone this repository and install it:

   ```sh
   npm install
   ```

2. Create the Vercel project from `apps/relay` and link it:

   ```sh
   cd apps/relay
   npx vercel@68.6.0 link        # create a new project, e.g. "agent-relay"
   ```

3. Create the Redis database through the Vercel Marketplace (Storage → Upstash → Redis), connected to the project. That sets `KV_REST_API_URL` and `KV_REST_API_TOKEN` on the project. (A database created directly on upstash.com works too: add `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` as project environment variables.)

4. Pull the environment into a git-ignored file. The daemon reads its Upstash credentials from it:

   ```sh
   npx vercel@68.6.0 env pull .env.local
   ```

5. Deploy. The functions are bundled locally with esbuild and uploaded prebuilt, so Vercel never has to install npm packages:

   ```sh
   cd ../..
   npm run relay:deploy
   ```

6. Check it: open `https://<your-domain>/check` on your phone. The page tests HTTPS, a WebSocket, 20 round trips and a 60-second hold from the phone's network.

7. On the Mac, point the daemon at it:

   ```sh
   npm run agent-relay -- init --env-file apps/relay/.env.local --relay-url wss://<your-domain>/api/ws
   ```

   The relay URL goes into every pairing QR code, so phones connect to your relay. (`--relay-url` also accepts `https://<your-domain>` or just the domain.)

## Mainland China

`*.vercel.app` names are DNS-poisoned by mainland Chinese resolvers, so phones there cannot reach the default Vercel domain. Vercel's IP addresses themselves are reachable: add a custom domain to the project (Settings → Domains) and use it as the relay URL. Upstash's REST endpoints (`*.upstash.io`) resolve normally, so the Mac side needs nothing special.

## Downloads

Each deploy also serves the latest Android release at `/dl/` with the update manifest `/dl/latest.json` (fetched from the GitHub releases of `AGENT_RELAY_REPO`, by default the official repository), and the home page links to it. The official app checks the official manifest for updates whichever relay it is paired with, so you don't need to serve downloads yourself; set `AGENT_RELAY_REPO` to your fork if you publish your own builds, and build them with `AGENT_RELAY_UPDATE_URL=https://<your-domain>/dl/latest.json`.

## Updating

Pull the new version and run `npm run relay:deploy` again. Phones reconnect on their own.
