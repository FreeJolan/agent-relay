import { Platform, useColorScheme, type TextStyle } from 'react-native';

/**
 * Design tokens. A calm neutral palette with one accent, close to the desktop apps the sessions come
 * from (Orca, Antigravity), so a conversation reads the same on the phone. Status colours follow one
 * rule everywhere: amber = working, orange = needs you, green = done, red = failed.
 */
const light = {
  /** Screen background (chat canvas, lists). */
  bg: '#FFFFFF',
  /** Background of grouped screens (settings, session list). */
  grouped: '#F5F5F5',
  /** Cards and grouped rows on `grouped`. */
  card: '#FFFFFF',
  /** Raised controls: icon buttons, chips, code blocks. */
  raised: '#F2F2F2',
  /** Pressed row wash. */
  pressed: 'rgba(120,120,128,0.14)',
  text: '#0A0A0A',
  /** Secondary text (previews, descriptions). */
  secondary: '#525252',
  /** Tertiary text (meta, timestamps). */
  muted: '#6B6B6B',
  faint: '#A3A3A3',
  line: '#E5E5E5',
  accent: '#225BE3',
  accentSoft: '#E8EEFD',
  /** Filled primary button (and its text). */
  primary: '#171717',
  onPrimary: '#FFFFFF',
  ok: '#147638',
  okSoft: '#E4F3E9',
  warn: '#A16207',
  warnSoft: '#FBF3DC',
  /** Needs you (questions, approvals). */
  attention: '#EA580C',
  attentionSoft: '#FDEDE3',
  bad: '#D70015',
  badSoft: '#FCE8E8',
  userBubble: '#F2F2F2',
  userBorder: 'rgba(10,10,10,0.06)',
  userText: '#0A0A0A',
  composer: '#FFFFFF',
  composerBorder: 'rgba(10,10,10,0.12)',
  code: '#F5F5F5',
  diffAdd: '#E6F4EA',
  diffAddText: '#116329',
  diffDel: '#FDECEC',
  diffDelText: '#A40E26',
  scrim: 'rgba(0,0,0,0.45)',
};

const dark: typeof light = {
  bg: '#111111',
  grouped: '#0A0A0A',
  card: '#1C1C1C',
  raised: '#262626',
  pressed: 'rgba(120,120,128,0.30)',
  text: '#FAFAFA',
  secondary: '#B4B4B4',
  muted: '#8F8F8F',
  faint: '#5E5E5E',
  line: '#2A2A2A',
  accent: '#5B8DF6',
  accentSoft: '#172440',
  primary: '#E5E5E5',
  onPrimary: '#0A0A0A',
  ok: '#4ADE80',
  okSoft: '#12291A',
  warn: '#EAB308',
  warnSoft: '#2B2208',
  attention: '#FB923C',
  attentionSoft: '#33190A',
  bad: '#FF6568',
  badSoft: '#3A1517',
  userBubble: '#262626',
  userBorder: 'rgba(250,250,250,0.06)',
  userText: '#FAFAFA',
  composer: '#1C1C1C',
  composerBorder: 'rgba(250,250,250,0.10)',
  code: '#1C1C1C',
  diffAdd: '#10291A',
  diffAddText: '#6FDD8B',
  diffDel: '#341417',
  diffDelText: '#FF8A8A',
  scrim: 'rgba(0,0,0,0.6)',
};

export type Theme = typeof light & { dark: boolean };

const lightTheme: Theme = { ...light, dark: false };
const darkTheme: Theme = { ...dark, dark: true };

export function useTheme(): Theme {
  return useColorScheme() === 'dark' ? darkTheme : lightTheme;
}

export const mono = Platform.select({ ios: 'Menlo', default: 'monospace' });

/** Type scale (size / line height / weight), system font. */
export const type = {
  pageTitle: { fontSize: 28, lineHeight: 34, fontWeight: '700', letterSpacing: -0.3 },
  navTitle: { fontSize: 16, lineHeight: 20, fontWeight: '600' },
  navSubtitle: { fontSize: 12, lineHeight: 16 },
  section: { fontSize: 13, lineHeight: 18, fontWeight: '600' },
  rowTitle: { fontSize: 15, lineHeight: 20, fontWeight: '500' },
  rowSubtitle: { fontSize: 13, lineHeight: 18 },
  meta: { fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'] },
  body: { fontSize: 15, lineHeight: 22 },
  chat: { fontSize: 16, lineHeight: 24 },
  small: { fontSize: 13, lineHeight: 18 },
  code: { fontSize: 13, lineHeight: 19, fontFamily: mono },
  button: { fontSize: 15, lineHeight: 20, fontWeight: '600' },
  badge: { fontSize: 11, lineHeight: 13, fontWeight: '600' },
} satisfies Record<string, TextStyle>;

export const space = { xxs: 2, xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;

export const radius = { control: 12, card: 16, floating: 24, pill: 999 } as const;

/** Smallest touch target (HIG 44 pt, Material 48 dp). */
export const HIT = 44;
