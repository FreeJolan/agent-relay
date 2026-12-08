import { useColorScheme } from 'react-native';

const light = {
  bg: '#F5F6F8',
  card: '#FFFFFF',
  text: '#16181D',
  muted: '#6B7280',
  faint: '#9CA3AF',
  line: '#E5E7EB',
  accent: '#2563EB',
  accentSoft: '#E8EFFE',
  ok: '#0F9D58',
  okSoft: '#E3F5EC',
  warn: '#B26A00',
  warnSoft: '#FDF1DD',
  bad: '#D93025',
  badSoft: '#FCE8E6',
  userBubble: '#2563EB',
  userText: '#FFFFFF',
  code: '#F1F3F5',
};

const dark: typeof light = {
  bg: '#0F1115',
  card: '#1A1D23',
  text: '#E8EAED',
  muted: '#9AA0A6',
  faint: '#6B7078',
  line: '#2A2E36',
  accent: '#7AA7FF',
  accentSoft: '#1D2A44',
  ok: '#34C77B',
  okSoft: '#14301F',
  warn: '#F2B544',
  warnSoft: '#3A2D12',
  bad: '#F28B82',
  badSoft: '#3C1D1B',
  userBubble: '#2F5BD3',
  userText: '#FFFFFF',
  code: '#22262E',
};

export type Theme = typeof light;

export function useTheme(): Theme {
  return useColorScheme() === 'dark' ? dark : light;
}
