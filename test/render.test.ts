import { describe, expect, it } from 'vitest';
import { clip, search } from '../src/render.js';

describe('human output', () => {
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
