// Marking scheme as pure functions. Marks are kept in QUARTERS (integers): +1 = 4, -0.25 = -1,
// so sums never suffer floating-point error (0.1 + 0.2 != 0.3). Divide by 4 only for display.

export type Responses = (string | null)[]; // index i = question i+1; null = left blank

export interface KeyData {
  answers: string[][]; // accepted options per question (more than one when two answers are correct)
  dropped: number[]; // 1-based question numbers dropped: everyone gets the mark
}

export interface SheetScore {
  rawQuarters: number;
  correct: number;
  wrong: number;
  blank: number;
}

/** Quarters earned on one question: dropped +4, blank 0, accepted +4, otherwise -1. */
export function questionQuarters(response: string | null, accepted: string[], isDropped: boolean): number {
  if (isDropped) return 4;
  if (response === null) return 0;
  return accepted.includes(response) ? 4 : -1;
}

/** O(Q) for Q questions (each accepted list has at most a handful of options). */
export function scoreSheet(responses: Responses, key: KeyData): SheetScore {
  const dropped = new Set(key.dropped);
  let correct = 0;
  let wrong = 0;
  let blank = 0;
  for (let q = 0; q < key.answers.length; q++) {
    const r = responses[q] ?? null;
    if (dropped.has(q + 1)) correct++; // a dropped question counts as earned, never as wrong
    else if (r === null) blank++;
    else if (key.answers[q].includes(r)) correct++;
    else wrong++;
  }
  return { rawQuarters: 4 * correct - wrong, correct, wrong, blank };
}

export interface QuestionChange {
  question: number;
  before: string[] | 'DROPPED';
  after: string[] | 'DROPPED';
  yourAnswer: string | null;
  changeInMarks: number; // e.g. +1.25 when a wrong answer became right
}

/** Why a candidate's marks moved between two key versions: only questions whose effect changed. O(Q). */
export function explainChange(responses: Responses, before: KeyData, after: KeyData): QuestionChange[] {
  const droppedBefore = new Set(before.dropped);
  const droppedAfter = new Set(after.dropped);
  const changes: QuestionChange[] = [];
  for (let q = 0; q < after.answers.length; q++) {
    const r = responses[q] ?? null;
    const was = questionQuarters(r, before.answers[q] ?? [], droppedBefore.has(q + 1));
    const now = questionQuarters(r, after.answers[q], droppedAfter.has(q + 1));
    if (was === now) continue;
    changes.push({
      question: q + 1,
      before: droppedBefore.has(q + 1) ? 'DROPPED' : before.answers[q],
      after: droppedAfter.has(q + 1) ? 'DROPPED' : after.answers[q],
      yourAnswer: r,
      changeInMarks: (now - was) / 4,
    });
  }
  return changes;
}
