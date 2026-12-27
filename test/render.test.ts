import { describe, expect, it } from 'vitest';
import { clip, plain, search, warnings } from '../src/render.js';

describe('human output', () => {
  it('gives no order to the terminal', () => {
    expect(plain('Fine\u001b[2J\u001b]0;x\u0007 \u009b1A\r\u202eabc\u2069\n\tNext « é » 中文')).toBe(
      'Fine[2J]0;x 1Aabc\n\tNext « é » 中文',
    );
  });

  it('shortens a long text on a word boundary', () => {
    expect(clip('Short text.', 40)).toBe('Short text.');
    expect(clip('Use this skill whenever the user wants to do anything with PDF files.', 40)).toBe(
      'Use this skill whenever the user wants…',
    );
    expect(clip('One\n  two   three', 40)).toBe('One two three');
    expect(clip('x'.repeat(50), 10)).toBe('xxxxxxxxx…');
  });

  it('keeps a search result to two lines of description', () => {
    const description = 'word '.repeat(200);
    const out = search(
      {
        query: 'pdf',
        results: [{ name: 'pdf', registry: 'agenteca', description, source: 'acme/pdf' }],
        failures: [],
      } as unknown as Parameters<typeof search>[0],
      80,
    );
    const line = out.split('\n')[1]!;
    expect(line.length).toBeLessThanOrEqual(2 + 156);
    expect(line.endsWith('…')).toBe(true);
    expect(out).toContain('ahub add pdf@agenteca');
  });

  it('names the tools of a search result, or says it suits them all', async () => {
    const { SUPPORTED_TARGETS } = await import('@agenteca/core');
    const result = (tools: string[]) =>
      search({
        query: '',
        results: [{ name: 'x', registry: 'agenteca', source: 'acme/x', tools }],
        failures: [],
      } as unknown as Parameters<typeof search>[0]).split('\n')[0];
    expect(result(['claude', 'cursor'])).toBe('x@agenteca  [claude, cursor]');
    expect(result([...SUPPORTED_TARGETS])).toBe(`x@agenteca  [all ${SUPPORTED_TARGETS.length} tools]`);
  });
});

describe('warnings', () => {
  const list = [
    { code: 'SKILL_NAME_MISMATCH', message: 'hookify: skills/a/SKILL.md: "name" differs from the folder' },
    { code: 'HOOK_SCRIPT_BUNDLE_UNSUPPORTED', message: 'hook "hooks" → claude: hook skipped' },
    { code: 'HOOK_SCRIPT_BUNDLE_UNSUPPORTED', message: 'hook "hooks" → cursor: hook skipped' },
    { code: 'INSTALL_COUNT_NOTICE', message: 'counts are sent' },
  ];

  it('says a remark for several tools once, and counts the remarks for authors', () => {
    expect(warnings(list).split('\n').filter(Boolean)).toEqual([
      'Warning [HOOK_SCRIPT_BUNDLE_UNSUPPORTED] hook "hooks" → claude, cursor: hook skipped',
      'Note: counts are sent',
      '1 remark(s) for the authors of these extensions, about how their files are written: shown with --verbose.',
    ]);
  });

  it('shows everything with --verbose', () => {
    expect(warnings(list, true).split('\n').filter(Boolean)).toHaveLength(4);
  });
});
