import { describe, expect, it } from 'vitest';
import { en } from './en';
import { zh } from './zh';

const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('catalogs', () => {
  it('has Chinese for every English key (Chinese needs no _one forms)', () => {
    const missing = Object.keys(en).filter((key) => !key.endsWith('_one') && !(key in zh));
    expect(missing).toEqual([]);
  });

  it('uses the same placeholders in both languages', () => {
    for (const [key, text] of Object.entries(zh)) {
      expect([key, placeholders(text!)]).toEqual([key, placeholders(en[key as keyof typeof en])]);
    }
    for (const key of Object.keys(en).filter((k) => k.endsWith('_one'))) {
      expect([key, placeholders(en[key as keyof typeof en])]).toEqual([key, placeholders(en[key.slice(0, -4) as keyof typeof en])]);
    }
  });
});
