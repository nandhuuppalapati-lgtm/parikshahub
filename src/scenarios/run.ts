// Scenario runner: drives the RUNNING system end to end, injects faults, checks the invariants.
//
//   docker compose run --rm tools node --import tsx src/scenarios/run.ts 1 2 4 7 10 --seed demo --size 2000
//
// Same --seed => same candidates, preferences, sheets and keys. Exit code 1 if any check fails.
// Test environments only: scenarios reset the exam data (candidates, seats, cards, sheets, scores).
import { parseArgs } from 'node:util';
import { ScenarioContext } from './context';
import { scenario1 } from './s01-payment';
import { scenario2 } from './s02-allocation';
import { scenario3 } from './s03-centre-cancel';
import { scenario4 } from './s04-admitcards';
import { scenario5 } from './s05-photo-reissue';
import { scenario7 } from './s07-upload';
import { scenario9 } from './s09-objections';
import { scenario10 } from './s10-revised-key';
import { scenario11 } from './s11-rescore-crash';
import { scenario12 } from './s12-results';
import { scenario13 } from './s13-notifications';
import { scenario14 } from './s14-corrected-revision';
import { scenario15 } from './s15-attendance';
import { scenario17 } from './s17-event-versions';
import { scenario18 } from './s18-merit-rebuild';

const SCENARIOS: Record<string, { title: string; run: (ctx: ScenarioContext) => Promise<void> }> = {
  1: { title: 'Payment: timeout + duplicate/late/lying callbacks', run: scenario1 },
  2: { title: 'Allocation: no overfill, accessibility, deterministic', run: scenario2 },
  3: { title: 'Centre cancelled: move only its candidates, reissue cards', run: scenario3 },
  4: { title: 'Admit cards: worker killed mid-run', run: scenario4 },
  5: { title: 'Photo updated during the bulk run: urgent reissue', run: scenario5 },
  7: { title: 'Scanning: broken upload resumes, duplicate batch', run: scenario7 },
  9: { title: 'Objections: 12,000 paid, upheld ones refunded exactly once', run: scenario9 },
  10: { title: 'Revised key: re-score, re-normalise, explain', run: scenario10 },
  11: { title: 'Re-scoring: scoring worker crashes mid-run', run: scenario11 },
  12: { title: 'Results: embargo to the minute, served with scoring down', run: scenario12 },
  13: { title: 'Notifications: SMS 100/s with silent drops, WhatsApp fallback', run: scenario13 },
  14: { title: 'Corrected revision: ranks change, every department told (one was down)', run: scenario14 },
  15: { title: 'Exam day: late, out-of-order attendance; absent candidates\' sheets', run: scenario15 },
  17: { title: 'Event shape change: v1, v1+v2 side by side, v2', run: scenario17 },
  18: { title: 'Merit list deleted, rebuilt from history, identical', run: scenario18 },
};

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { seed: { type: 'string', default: 'demo' }, size: { type: 'string', default: '2000' } },
  });
  const selected = positionals.length ? positionals : Object.keys(SCENARIOS);
  const ctx = new ScenarioContext(values.seed, Number(values.size));
  console.log(`seed=${ctx.seed} size=${ctx.size}`);

  for (const id of selected) {
    const s = SCENARIOS[id];
    if (!s) {
      console.log(`unknown scenario ${id}`);
      continue;
    }
    ctx.scenario = id;
    console.log(`\nScenario ${id}: ${s.title}`);
    const started = Date.now();
    try {
      await s.run(ctx);
    } catch (err: any) {
      ctx.check('scenario ran to the end', false, String(err?.message ?? err));
    }
    console.log(`  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  }

  const failed = ctx.results.filter((r) => !r.ok);
  console.log(`\n${ctx.results.length - failed.length}/${ctx.results.length} checks passed`);
  for (const id of selected) {
    const mine = ctx.results.filter((r) => r.scenario === id);
    if (mine.length) console.log(`  scenario ${id}: ${mine.every((r) => r.ok) ? 'PASS' : 'FAIL'}`);
  }
  await ctx.close();
  process.exit(failed.length ? 1 : 0);
}

void main();
