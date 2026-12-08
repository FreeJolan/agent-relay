#!/usr/bin/env node
// Fills in the App Store Connect settings of eas.json's production submit profile from the
// environment, so the repository holds no account IDs or key paths. Used by the release workflow;
// locally, run it before `eas submit` and discard the change afterwards (git checkout eas.json).
//
//   ASC_APP_ID             the app's Apple ID in App Store Connect
//   EXPO_ASC_API_KEY_PATH  App Store Connect team API key (.p8)
//   EXPO_ASC_KEY_ID        its key ID
//   EXPO_ASC_ISSUER_ID     its issuer ID
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const file = join(dirname(fileURLToPath(import.meta.url)), '..', 'eas.json');
const names = ['ASC_APP_ID', 'EXPO_ASC_API_KEY_PATH', 'EXPO_ASC_KEY_ID', 'EXPO_ASC_ISSUER_ID'];
const missing = names.filter((name) => !process.env[name]);
if (missing.length) {
  console.error(`Missing: ${missing.join(', ')}`);
  process.exit(1);
}
const eas = JSON.parse(readFileSync(file, 'utf8'));
eas.submit ??= {};
eas.submit.production = {
  ...eas.submit.production,
  ios: {
    ascAppId: process.env.ASC_APP_ID,
    ascApiKeyPath: process.env.EXPO_ASC_API_KEY_PATH,
    ascApiKeyId: process.env.EXPO_ASC_KEY_ID,
    ascApiKeyIssuerId: process.env.EXPO_ASC_ISSUER_ID,
  },
};
writeFileSync(file, JSON.stringify(eas, null, 2) + '\n');
console.log('eas.json: submit.production.ios filled in from the environment');
