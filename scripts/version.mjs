#!/usr/bin/env node
// The app and the daemon share one version.
//
//   node scripts/version.mjs              print it
//   node scripts/version.mjs 0.7.0        set it (app.json version and versionCode, daemon version)
//   node scripts/version.mjs --check v0.7.0
//                                         fail unless everything says 0.7.0 and both changelogs
//                                         have notes for it (CI, on a release tag)
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { missingNotes } from './changelog.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const APP_JSON = join(root, 'apps/mobile/app.json');
const DAEMON_VERSION = join(root, 'apps/daemon/src/version.ts');
const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

/** Android needs a growing integer: 0.7.0 → 700, 1.2.3 → 10203. */
function versionCode(version) {
  const [, major, minor, patch] = version.match(SEMVER).map(Number);
  if (minor > 99 || patch > 99) throw new Error(`minor and patch must stay below 100: ${version}`);
  return major * 10_000 + minor * 100 + patch;
}

function read() {
  const app = JSON.parse(readFileSync(APP_JSON, 'utf8')).expo;
  const daemon = readFileSync(DAEMON_VERSION, 'utf8').match(/DAEMON_VERSION = '([^']+)'/)?.[1];
  return { app: app.version, versionCode: app.android.versionCode, daemon };
}

const [arg, value] = process.argv.slice(2);

if (!arg) {
  console.log(read().app);
} else if (arg === '--check') {
  const expected = (value ?? '').replace(/^v/, '');
  const found = read();
  const problems = [];
  if (!SEMVER.test(expected)) problems.push(`not a version: ${value}`);
  else {
    if (found.app !== expected) problems.push(`apps/mobile/app.json says ${found.app}`);
    if (found.daemon !== expected) problems.push(`apps/daemon/src/version.ts says ${found.daemon}`);
    if (found.versionCode !== versionCode(expected)) problems.push(`android.versionCode is ${found.versionCode}, expected ${versionCode(expected)}`);
    for (const file of missingNotes(expected)) problems.push(`${file} has no "## ${expected}" section`);
  }
  if (problems.length) {
    console.error(`Not ready to release ${value}:\n  ${problems.join('\n  ')}\nRun node scripts/version.mjs ${expected}, write the release notes, and commit.`);
    process.exit(1);
  }
  console.log(`Version ${expected} OK`);
} else {
  if (!SEMVER.test(arg)) throw new Error(`Expected a version like 0.7.0, got ${arg}`);
  const app = JSON.parse(readFileSync(APP_JSON, 'utf8'));
  app.expo.version = arg;
  app.expo.android.versionCode = versionCode(arg);
  writeFileSync(APP_JSON, JSON.stringify(app, null, 2) + '\n');
  writeFileSync(DAEMON_VERSION, readFileSync(DAEMON_VERSION, 'utf8').replace(/DAEMON_VERSION = '[^']+'/, `DAEMON_VERSION = '${arg}'`));
  console.log(`Version set to ${arg} (versionCode ${versionCode(arg)})`);
  const missing = missingNotes(arg);
  if (missing.length) console.log(`Now add a "## ${arg}" section to ${missing.join(' and ')}.`);
}
