import { describe, expect, it } from 'vitest';
import { translatorFor } from './i18n/translate';
import { parseBlocks, plainPreview, splitTableRow } from './markdown-parse';

const en = translatorFor('en');

describe('parseBlocks', () => {
  it('splits headings, lists, code, quotes, tables and paragraphs', () => {
    const md = [
      '## Summary',
      'Done, **all tests pass**.',
      '',
      '- First item',
      '  continued',
      '- Second item',
      '1. Ordered',
      '',
      '```ts',
      'const a = 1;',
      '```',
      '> Quote',
      '| a | b |',
      '|---|---|',
      '| 1 | 2 |',
      '---',
    ].join('\n');
    const blocks = parseBlocks(md);
    expect(blocks.map((b) => b.kind)).toEqual(['heading', 'para', 'list', 'list', 'code', 'quote', 'table', 'rule']);
    expect(blocks[2]).toMatchObject({ kind: 'list', ordered: false, items: [{ text: 'First item continued' }, { text: 'Second item' }] });
    expect(blocks[4]).toMatchObject({ kind: 'code', lang: 'ts', text: 'const a = 1;' });
    expect(blocks[6]).toMatchObject({ kind: 'table', text: '| a | b |\n| 1 | 2 |' });
  });

  it('keeps an unterminated fence as code', () => {
    expect(parseBlocks('```\nopen')).toEqual([{ kind: 'code', lang: '', text: 'open' }]);
  });
});

describe('plainPreview', () => {
  it('drops Markdown markers for one-line previews', () => {
    expect(plainPreview('Switched to **`high`**.\n\n## Summary\n- First item\n> Quote [link](https://a.b)', en)).toBe(
      'Switched to high. Summary First item Quote link',
    );
    expect(plainPreview('![cat ears](/x/cat.jpg) done', en)).toBe('[Image: cat ears] done');
    expect(plainPreview('![](/x/cat.jpg) done', en)).toBe('[Image] done');
    expect(plainPreview('![猫耳](/x/cat.jpg) 好了', translatorFor('zh'))).toBe('[图片：猫耳] 好了');
  });

  it('shows task list items with a box', () => {
    expect(parseBlocks('- [ ] todo\n- [x] done\n- plain')).toEqual([
      {
        kind: 'list',
        ordered: false,
        items: [
          { text: 'todo', depth: 0, marker: '☐' },
          { text: 'done', depth: 0, marker: '☑' },
          { text: 'plain', depth: 0, marker: '•' },
        ],
      },
    ]);
  });

  it('splits table rows into cells', () => {
    expect(splitTableRow('| a | b \\| c |  |')).toEqual(['a', 'b | c', '']);
    expect(splitTableRow('x|y')).toEqual(['x', 'y']);
  });
});
