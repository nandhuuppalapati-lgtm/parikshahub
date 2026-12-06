import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { normalise, rankMerit, round2 } from '../src/services/scoring/domain/normalise';
import { explainChange, scoreSheet, type KeyData } from '../src/services/scoring/domain/scoreSheet';

const key3: KeyData = { answers: [['A'], ['B', 'C'], ['D']], dropped: [] };

describe('scoreSheet', () => {
  it('gives +1 right, -0.25 wrong, 0 blank, and accepts any of several correct answers', () => {
    expect(scoreSheet(['A', 'C', null], key3)).toEqual({ rawQuarters: 8, correct: 2, wrong: 0, blank: 1 });
    expect(scoreSheet(['B', 'B', 'A'], key3)).toEqual({ rawQuarters: 4 - 2, correct: 1, wrong: 2, blank: 0 });
  });

  it('gives everyone the mark for a dropped question, even if they left it blank', () => {
    const dropped = { ...key3, dropped: [3] };
    expect(scoreSheet([null, null, null], dropped).rawQuarters).toBe(4);
    expect(scoreSheet([null, null, 'A'], dropped).rawQuarters).toBe(4);
  });

  it('always satisfies correct + wrong + blank = questions and raw = correct - wrong / 4', () => {
    const opt = fc.constantFrom('A', 'B', 'C', 'D');
    fc.assert(fc.property(
      fc.array(fc.tuple(fc.option(opt, { nil: null }), fc.uniqueArray(opt, { minLength: 1, maxLength: 2 }), fc.boolean()), { minLength: 1, maxLength: 150 }),
      (qs) => {
        const key: KeyData = { answers: qs.map((q) => q[1]), dropped: qs.flatMap((q, i) => (q[2] ? [i + 1] : [])) };
        const s = scoreSheet(qs.map((q) => q[0]), key);
        expect(s.correct + s.wrong + s.blank).toBe(qs.length);
        expect(s.rawQuarters).toBe(4 * s.correct - s.wrong);
      }));
  });
});

describe('explainChange', () => {
  it('lists only the questions whose effect changed, with the change in marks', () => {
    const before: KeyData = { answers: [['A'], ['B'], ['C']], dropped: [] };
    const after: KeyData = { answers: [['A'], ['C'], ['C']], dropped: [3] };
    expect(explainChange(['A', 'C', 'D'], before, after)).toEqual([
      { question: 2, before: ['B'], after: ['C'], yourAnswer: 'C', changeInMarks: 1.25 },
      { question: 3, before: ['C'], after: 'DROPPED', yourAnswer: 'D', changeInMarks: 1.25 },
    ]);
    expect(explainChange(['A', 'B', 'C'], before, after)).toEqual([
      { question: 2, before: ['B'], after: ['C'], yourAnswer: 'B', changeInMarks: -1.25 },
    ]);
  });
});

describe('normalise', () => {
  it('applies (raw - shift mean) / shift SD * overall SD + overall mean, to 2 decimals', () => {
    const row = (id: string, shift: number, raw: number) => ({ applicationId: id, sheetId: id, keyId: 'k', shift, rawQuarters: raw * 4, wrong: 0 });
    // shift 1: 10, 20 (mean 15, sd 5); shift 2: 40, 60 (mean 50, sd 10); overall: mean 32.5, sd 18.87...
    const { results, overall } = normalise([row('a', 1, 10), row('b', 1, 20), row('c', 2, 40), row('d', 2, 60)]);
    expect(overall.mean).toBe(32.5);
    const sd = Math.sqrt(((10 - 32.5) ** 2 + (20 - 32.5) ** 2 + (40 - 32.5) ** 2 + (60 - 32.5) ** 2) / 4);
    expect(results.find((r) => r.applicationId === 'a')!.normalised).toBe(round2(-1 * sd + 32.5));
    expect(results.find((r) => r.applicationId === 'd')!.normalised).toBe(round2(1 * sd + 32.5));
  });

  it('gives the overall mean when a shift has no spread (SD 0), instead of dividing by zero', () => {
    const r = (id: string, shift: number, raw: number) => ({ applicationId: id, sheetId: id, keyId: 'k', shift, rawQuarters: raw * 4, wrong: 0 });
    const { results } = normalise([r('a', 1, 30), r('b', 1, 30), r('c', 2, 10), r('d', 2, 50)]);
    expect(results.find((x) => x.applicationId === 'a')!.normalised).toBe(30);
  });

  it('ranks by normalised marks, then fewer wrong answers, then older date of birth, then id', () => {
    const r = (id: string, normalised: number, wrong: number) => ({ applicationId: id, sheetId: id, keyId: 'k', shift: 1, rawQuarters: 0, wrong, raw: 0, normalised });
    const dob: Record<string, string> = { a: '2000-01-01', b: '1995-01-01', c: '1995-01-01', d: '1990-01-01' };
    const ranked = rankMerit([r('a', 50, 2), r('b', 50, 2), r('c', 50, 2), r('d', 50, 5), r('e', 60, 9)], (id) => dob[id] ?? null);
    expect(ranked.map((x) => `${x.rank}:${x.applicationId}`)).toEqual(['1:e', '2:b', '3:c', '4:a', '5:d']);
  });

  it('rounds half away from zero', () => {
    expect(round2(1.005)).toBe(1.01);
    expect(round2(-1.005)).toBe(-1.01);
  });
});
