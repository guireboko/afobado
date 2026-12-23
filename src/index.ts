import type { Browser } from 'playwright-core';
import { formatReport } from './format.js';
import { replay, sawNothing, type Plan, type Policy, type Replay } from './replay.js';
import { AfobadoError, type OrderResult, type Report, type Scenario } from './types.js';

export { AfobadoError };
export type { ErrorCode, OrderResult, Report, Scenario, Step, TimelineEvent } from './types.js';

const MAX_TOGETHER = 12;

const oldest: Policy = (pending) => pending[0]!;
const newest: Policy = (pending) => pending.at(-1)!;
const holdBack = (id: number): Policy => (pending) => pending.find((h) => h.id !== id) ?? pending[0]!;

/** Replays the scenario under several response orders and says which ones end differently. */
export async function hurry<Name extends string>(browser: Browser, scenario: Scenario<Name>): Promise<Report> {
  checkScenario(scenario);

  const patientPlan: Plan = { patient: true, next: oldest };
  const patient = await replay(browser, scenario, patientPlan);
  if (patient.requests === 0) {
    throw new AfobadoError('nothing-to-hold',
      'No step sent a request that afobado could hold, so nothing was checked. ' +
      'Look at `requests`, and raise `settle` if the page waits before it sends.');
  }
  if (sawNothing(patient.ending)) {
    throw new AfobadoError('nothing-to-see', 'There is nothing to compare: `see` is empty at the end of the patient run.');
  }
  const again = await replay(browser, scenario, patientPlan);
  mustRepeat('the patient run', patient, again);
  if (patient.firstWave.join() !== again.firstWave.join()) {
    throw new AfobadoError('not-repeatable',
      `The steps sent ${patient.firstWave.join(', ')} requests in one patient run and ${again.firstWave.join(', ')} in the next. ` +
      'Raise `settle` if the page waits before it sends.');
  }

  const orders: OrderResult[] = [];
  const run = async (name: string, next: Policy, repeat?: string): Promise<Replay> => {
    const plan: Plan = { patient: false, next, expected: patient.firstWave, ...(repeat === undefined ? {} : { repeat }) };
    const result = await replay(browser, scenario, plan);
    const extraWrites = repeat === undefined ? [] : [...result.writes]
      .map(([request, hurried]) => ({ request, patient: patient.writes.get(request) ?? 0, hurried }))
      .filter((w) => w.hurried > w.patient);
    const ok = result.ending === patient.ending && extraWrites.length === 0;
    if (!ok) mustRepeat(`"${name}"`, result, await replay(browser, scenario, plan));
    // Without an overlap this was just another patient run. Listing it would claim a check that did not happen.
    if (result.overlapped || repeat !== undefined || !ok) {
      orders.push({ name, ok, ending: result.ending, timeline: result.timeline, extraWrites });
    }
    return result;
  };

  const inOrder = await run('in order', oldest);
  const together = inOrder.batches.filter((batch) => batch.length > 1);
  const largest = Math.max(0, ...together.map((batch) => batch.length));
  if (largest > MAX_TOGETHER) {
    throw new AfobadoError('too-many-requests',
      `${largest} requests were waiting at the same time, and the limit is ${MAX_TOGETHER}. Narrow \`requests\` to the ones that matter.`);
  }
  if (together.length > 0) await run('newest first', newest);
  for (const batch of together) {
    // With two requests, holding back the first is the same as newest first.
    if (batch.length === 2) continue;
    for (const { id } of batch.slice(0, -1)) await run(`#${id} last`, holdBack(id));
  }
  for (const name of scenario.twice ?? []) {
    const index = Object.keys(scenario.steps).indexOf(name);
    if (!patient.firstWave[index]) {
      throw new AfobadoError('nothing-to-hold', `"${name}" is in \`twice\` but sends no request, so doing it twice checks nothing.`);
    }
    await run(`"${name}" twice`, oldest, name);
  }

  if (orders.length === 0) {
    throw new AfobadoError('nothing-to-reorder',
      'No request was ever waiting while another one was, or while the user did the next step, so there was no order to change. ' +
      'Add the step an impatient user would do next, name a step in `twice`, or raise `settle` if the page waits before it sends.');
  }

  const report = {
    ok: orders.every((order) => order.ok),
    patient: { ending: patient.ending, timeline: patient.timeline },
    orders,
  };
  return { ...report, text: formatReport(report) };
}

/** Like `hurry`, but throws the report when an order ends differently. */
export async function expectSameEnding<Name extends string>(browser: Browser, scenario: Scenario<Name>): Promise<Report> {
  const report = await hurry(browser, scenario);
  if (!report.ok) {
    const error = new Error(report.text);
    error.name = 'DifferentEnding';
    throw error;
  }
  return report;
}

function mustRepeat(what: string, first: Replay, second: Replay): void {
  const describe = ({ ending, writes }: Replay) =>
    [ending, ...[...writes].map(([request, count]) => `sent ${request}, count ${count}`)].join('\n');
  const [one, two] = [describe(first), describe(second)];
  if (one === two) return;
  throw new AfobadoError('not-repeatable',
    `Two replays of ${what} ended differently, so no comparison is possible.\n` +
    'Reset the server data in `open`, and point `see` at a part without clocks or random values.\n\n' +
    `First:\n${one}\n\nSecond:\n${two}`);
}

function checkScenario(scenario: Scenario): void {
  const names = Object.keys(scenario.steps);
  if (names.length === 0) throw new AfobadoError('bad-scenario', '`steps` is empty.');
  const number = names.find((name) => /^\d+$/.test(name));
  if (number !== undefined) {
    throw new AfobadoError('bad-scenario', `Step "${number}" needs a name with words. JavaScript moves number keys to the front.`);
  }
  for (const name of scenario.twice ?? []) {
    if (!names.includes(name)) throw new AfobadoError('bad-scenario', `\`twice\` names "${name}", which is not a step.`);
  }
}
