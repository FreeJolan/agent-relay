#!/usr/bin/env node
// Puts the latest release's Android APK and the update manifest the app checks (dl/latest.json)
// into public/, so every relay deployment also serves the current download. Runs before each deploy.
//
//   AGENT_RELAY_REPO      GitHub repository with the releases (default: $GITHUB_REPOSITORY, then FreeJolan/agent-relay)
//   AGENT_RELAY_SITE_URL  where this deployment is served (default https://agent-relay.site)
//   AGENT_RELAY_ANDROID_MIRROR_URL  optional HTTPS origin serving the same APK under /dl/
//   AGENT_RELAY_IOS_URL   optional TestFlight or App Store link for iPhone users
//   GITHUB_TOKEN          optional, avoids the API's anonymous rate limit
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readChangelogs, releaseNotes } from '../../../scripts/changelog.mjs';

const DL = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'dl');
const repo = process.env.AGENT_RELAY_REPO || process.env.GITHUB_REPOSITORY || 'FreeJolan/agent-relay';
const site = (process.env.AGENT_RELAY_SITE_URL || 'https://agent-relay.site').replace(/\/+$/, '');
const headers = { accept: 'application/vnd.github+json', 'user-agent': 'agent-relay-deploy' };
if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;

const response = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers });
if (response.status === 404) {
  console.log(`No releases in ${repo} yet; deploying without downloads.`);
  rmSync(DL, { recursive: true, force: true });
  process.exit(0);
}
if (!response.ok) {
  const hint = response.status === 403 || response.status === 429 ? ' (rate limited? set GITHUB_TOKEN or sign in with gh)' : '';
  throw new Error(`GitHub API: HTTP ${response.status} for ${repo}${hint}`);
}
const release = await response.json();
const version = release.tag_name.replace(/^v/, '');
const asset = release.assets.find((a) => /^agent-relay-.*\.apk$/.test(a.name));
if (!asset) throw new Error(`Release ${release.tag_name} has no agent-relay-*.apk`);

mkdirSync(DL, { recursive: true });
// Only the current release is served from here; older ones stay on GitHub Releases.
for (const name of readdirSync(DL)) if (name !== asset.name) rmSync(join(DL, name), { recursive: true, force: true });

const apk = join(DL, asset.name);
if (!existsSync(apk) || statSync(apk).size !== asset.size) {
  console.log(`Downloading ${asset.name} (${(asset.size / 1e6).toFixed(1)} MB) from ${release.tag_name}…`);
  const download = await fetch(asset.browser_download_url, { headers: { 'user-agent': headers['user-agent'] } });
  if (!download.ok) throw new Error(`Download failed: HTTP ${download.status}`);
  await writeFile(apk, Buffer.from(await download.arrayBuffer()));
  if (statSync(apk).size !== asset.size) throw new Error(`${asset.name}: size mismatch`);
}

const sha256 = await new Promise((resolve, reject) => {
  const hash = createHash('sha256');
  createReadStream(apk)
    .on('data', (chunk) => hash.update(chunk))
    .on('end', () => resolve(hash.digest('hex')))
    .on('error', reject);
});

// What changed in this and earlier releases, in both languages, so the app can show it before an
// update (from CHANGELOG.md / CHANGELOG.zh-CN.md; never newer than the release being served).
const releases = releaseNotes(readChangelogs(), { upTo: version });

const android = { url: `${site}/dl/${asset.name}`, size: asset.size, sha256 };
const mirror = process.env.AGENT_RELAY_ANDROID_MIRROR_URL?.trim();
if (mirror) {
  const url = new URL(mirror);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('AGENT_RELAY_ANDROID_MIRROR_URL must be a public HTTPS origin');
  }
  if (url.origin !== new URL(site).origin) android.mirrors = [`${url.origin}/dl/${asset.name}`];
}
const manifest = {
  version,
  publishedAt: release.published_at,
  notesUrl: release.html_url,
  ...(releases.length ? { releases } : {}),
  android,
  ...(process.env.AGENT_RELAY_IOS_URL ? { ios: { url: process.env.AGENT_RELAY_IOS_URL } } : {}),
};
writeFileSync(join(DL, 'latest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`dl/latest.json: ${version}, ${asset.name}, sha256 ${sha256.slice(0, 12)}…, notes for ${releases.length} releases`);
