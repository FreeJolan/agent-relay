import type { ConfigContext, ExpoConfig } from 'expo/config';

/**
 * Build settings that differ between the official builds and forks, read from the environment
 * (see docs/releasing.md). Everything else is in app.json.
 *
 * - EXPO_OWNER, EAS_PROJECT_ID: the Expo account and EAS project that build and submit the app.
 * - AGENT_RELAY_UPDATE_URL: the release manifest the app checks for updates.
 */
export default ({ config }: ConfigContext): ExpoConfig => {
  const projectId = process.env.EAS_PROJECT_ID;
  return {
    ...(config as ExpoConfig),
    ...(process.env.EXPO_OWNER ? { owner: process.env.EXPO_OWNER } : {}),
    locales: { en: './locales/en.json', zh: './locales/zh.json', 'zh-Hans': './locales/zh.json' },
    extra: {
      ...config.extra,
      updateUrl: process.env.AGENT_RELAY_UPDATE_URL ?? 'https://agent-relay.site/dl/latest.json',
      ...(projectId ? { eas: { projectId } } : {}),
    },
  };
};
