import type { Browser, Page } from 'playwright-core';
import { AfobadoError, type Scenario, type TimelineEvent } from './types.js';
import { sleep, Wire, type Held } from './wire.js';

/** Picks the next answer to let through. `pending` is never empty and is in the order of sending. */
export type Policy = (pending: Held[]) => Held;

export interface Plan {
  /** Answer everything before the next step, as if the user always waited. */
  patient: boolean;
  next: Policy;
  /** Step to do twice. */
  repeat?: string;
  /** How many requests each step sends before getting any answer, learned from the patient run. */
  expected?: number[];
}

export interface Replay {
  ending: string;
  timeline: TimelineEvent[];
  /** How many requests each step sent before any answer. */
  firstWave: number[];
  /** Groups of requests that were waiting together when answers started to go through. */
  batches: Held[][];
  /** A step was done, or an answer let through, while another request was waiting. */
  overlapped: boolean;
  writes: Map<string, number>;
  requests: number;
}

const NOT_THERE = '(not on the page)';

export async function replay(browser: Browser, scenario: Scenario, plan: Plan): Promise<Replay> {
  const settle = scenario.settle ?? 500;
  const timeout = scenario.timeout ?? 10_000;
  const context = await browser.newContext({ ...scenario.context, serviceWorkers: 'block' });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(timeout);
    const wire = new Wire(page, { hold: scenario.hold ?? 'response', settle, timeout });
    await scenario.open(page).catch((error: unknown) => fail('open', error));
    await wire.quiet();
    await wire.startHolding(scenario.requests);

    const view = () => look(page, scenario);
    const batches: Held[][] = [];
    const firstWave: number[] = [];
    let overlapped = false;
    let batchOpen = false;
    const releaseOne = async () => {
      if (!batchOpen) batches.push(wire.pending);
      batchOpen = true;
      await wire.release(plan.next(wire.pending), view);
    };
    const drain = async () => {
      while (wire.pending.length > 0) await releaseOne();
      batchOpen = false;
    };

    for (const [index, [name, step]] of Object.entries(scenario.steps).entries()) {
      wire.step = index;
      batchOpen = false;
      const waiting = wire.pending;
      wire.timeline.push({ type: 'step', name, repeat: false });
      let settled = false;
      const running = step(page).finally(() => (settled = true));
      running.catch(() => {}); // Handled below. This keeps Node quiet while an answer is being released.
      // A step that needs an earlier answer makes the user wait, so let answers through until it can go on.
      const patience = Math.max(1000, settle * 2);
      for (;;) {
        await Promise.race([running.catch(() => {}), sleep(patience)]);
        if (settled) break;
        if (wire.pending.length === 0) continue;
        if (!batchOpen) wire.timeline.push({ type: 'waited', name });
        await releaseOne();
      }
      await running.catch((error: unknown) => fail(name, error));
      if (waiting.some((held) => held.state !== 'answered')) overlapped = true;

      if (plan.repeat === name) {
        wire.timeline.push({ type: 'step', name, repeat: true });
        // If the page does not let the user do it again, that is the right behaviour.
        page.setDefaultTimeout(1000);
        await step(page).catch((error: unknown) => {
          if (!(error instanceof Error) || error.name !== 'TimeoutError') fail(`${name} (second time)`, error);
          wire.timeline.push({ type: 'refused', name });
        });
        page.setDefaultTimeout(timeout);
      }

      if (plan.patient) {
        await wire.noNewRequests();
        firstWave.push(wire.sentIn(index).length);
        await drain();
      } else {
        // Knowing how many to expect avoids guessing with a fixed wait.
        await wire.sent(index, plan.expected?.[index] ?? 0);
      }
    }
    if (!plan.patient) {
      await wire.noNewRequests();
      await drain();
    }
    if (batches.some((batch) => batch.length > 1)) overlapped = true;

    const ending = await steady(view, wire, settle, timeout, releaseOne);
    const writes = new Map<string, number>();
    for (const { method, url } of wire.all) {
      if (method === 'GET' || method === 'HEAD') continue;
      const key = `${method} ${new URL(url).pathname}`;
      writes.set(key, (writes.get(key) ?? 0) + 1);
    }
    return { ending, timeline: wire.timeline, firstWave, batches, overlapped, writes, requests: wire.all.length };
  } finally {
    await context.close();
  }
}

/** Reads the page until two readings in a row agree. */
async function steady(
  view: () => Promise<string>, wire: Wire, settle: number, timeout: number, releaseOne: () => Promise<void>,
): Promise<string> {
  const limit = Date.now() + timeout;
  let last = await view();
  for (;;) {
    await sleep(settle);
    while (wire.pending.length > 0) await releaseOne();
    const now = await view();
    if (now === last) return now;
    if (Date.now() > limit) {
      throw new AfobadoError('not-repeatable', 'The page kept changing after the last answer. Point `see` at a part that comes to rest.');
    }
    last = now;
  }
}

async function look(page: Page, scenario: Scenario): Promise<string> {
  const { pathname, search, hash } = new URL(page.url());
  // Not "at ...": Playwright would take that line of the report for the start of a stack trace.
  const address = `address: ${pathname}${search}${hash}`;
  try {
    const target = scenario.see ? scenario.see(page) : page.locator('body');
    const content = 'ariaSnapshot' in target
      ? (await target.count()) === 0 ? NOT_THERE : await target.ariaSnapshot()
      : await target;
    return `${address}\n${content}`;
  } catch (error) {
    return fail('see', error);
  }
}

export const sawNothing = (ending: string) => {
  const content = ending.slice(ending.indexOf('\n') + 1).trim();
  return content === '' || content === NOT_THERE;
};

function fail(where: string, error: unknown): never {
  if (error instanceof AfobadoError) throw error;
  const reason = error instanceof Error ? error.message : String(error);
  throw new AfobadoError('step-failed', `"${where}" failed: ${reason}`, { cause: error });
}
