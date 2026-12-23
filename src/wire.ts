import type { APIResponse, Page, Request, Route } from 'playwright-core';
import type { Scenario, TimelineEvent } from './types.js';

export interface Held {
  /** Position in the order the page sent them, from 1. */
  id: number;
  method: string;
  url: string;
  /** Index of the step that was running, or had just run, when it was sent. */
  step: number;
  state: 'held' | 'answered' | 'cancelled';
  request: Request;
  route: Route;
  /** Settles when the server has answered. Never rejects. */
  answer: Promise<APIResponse | undefined>;
}

const HELD_TYPES = new Set(['fetch', 'xhr']);
export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Sits between the page and the server, and lets answers through one at a time. */
export class Wire {
  readonly all: Held[] = [];
  readonly timeline: TimelineEvent[] = [];
  step = 0;
  private inFlight = new Set<Request>();
  private lastTraffic = Date.now();
  private server: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly page: Page,
    private readonly options: { hold: 'response' | 'request'; settle: number; timeout: number },
  ) {
    page.on('request', (request) => {
      if (!HELD_TYPES.has(request.resourceType())) return;
      this.inFlight.add(request);
      this.lastTraffic = Date.now();
    });
    const done = (request: Request) => {
      if (this.inFlight.delete(request)) this.lastTraffic = Date.now();
    };
    page.on('requestfinished', done);
    page.on('requestfailed', (request) => {
      done(request);
      const held = this.all.find((h) => h.request === request);
      if (held?.state !== 'held') return;
      held.state = 'cancelled';
      this.timeline.push({ type: 'cancelled', ...label(held) });
    });
  }

  /** Waits for the traffic of the opening to end. Gives up quietly on pages that never stop talking. */
  async quiet(): Promise<void> {
    const limit = Date.now() + this.options.timeout;
    this.lastTraffic = Date.now();
    while (Date.now() < limit) {
      if (this.inFlight.size === 0 && Date.now() - this.lastTraffic >= this.options.settle) return;
      await sleep(25);
    }
  }

  async startHolding(requests: Scenario['requests']): Promise<void> {
    const accepts = typeof requests === 'function' ? requests : () => true;
    const url = typeof requests === 'string' || requests instanceof RegExp ? requests : () => true;
    // Registered after `open`, so it runs before any mock the scenario has installed.
    await this.page.route(url, async (route, request) => {
      if (!HELD_TYPES.has(request.resourceType()) || !accepts(request)) return route.fallback();
      const held: Held = {
        id: this.all.length + 1,
        method: request.method(),
        url: request.url(),
        step: this.step,
        state: 'held',
        request,
        route,
        answer: this.options.hold === 'response' ? this.ask(route) : Promise.resolve(undefined),
      };
      this.all.push(held);
      this.timeline.push({ type: 'sent', ...label(held) });
    });
  }

  /** One request at a time, so that the server sees them in the order they were sent. */
  private ask(route: Route): Promise<APIResponse | undefined> {
    const answer = this.server.then(() => route.fetch({ timeout: this.options.timeout })).catch(() => undefined);
    this.server = answer;
    return answer;
  }

  get pending(): Held[] {
    return this.all.filter((h) => h.state === 'held');
  }

  sentIn(step: number): Held[] {
    return this.all.filter((h) => h.step === step);
  }

  /**
   * Waits until the page has sent nothing new for a while. The time is measured inside the page, so on a busy
   * computer a debounce that is shorter than `settle` still ends first.
   */
  async noNewRequests(): Promise<void> {
    const { settle } = this.options;
    let seen: number;
    do {
      seen = this.all.length;
      const inPage = this.page.evaluate((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)), settle);
      // The page may be navigating, or its clock may be a fake one.
      await Promise.race([inPage.catch(() => sleep(settle)), sleep(settle * 4)]);
      await sleep(50); // The news of a request takes a moment to get here.
    } while (this.all.length > seen);
  }

  /** Waits for a step to send as many requests as it did in the patient run, or to go quiet. */
  async sent(step: number, count: number): Promise<void> {
    if (this.sentIn(step).length >= count) return;
    let quiet = false;
    void this.noNewRequests().then(() => (quiet = true));
    while (!quiet && this.sentIn(step).length < count) await sleep(10);
  }

  /** Lets one answer reach the page and waits for the page to deal with it. */
  async release(held: Held, view: () => Promise<string>): Promise<void> {
    const before = await view();
    const answer = await held.answer;
    // The page may cancel the request while the server is still working on it.
    if (held.state !== 'held') return;
    held.state = 'answered';
    const event: TimelineEvent = { type: 'answered', ...label(held), status: answer?.status() ?? null, changedView: false };
    this.timeline.push(event);
    const over = new Promise<void>((resolve) => {
      const check = (request: Request) => {
        if (request !== held.request) return;
        this.page.off('requestfinished', check);
        this.page.off('requestfailed', check);
        resolve();
      };
      this.page.on('requestfinished', check);
      this.page.on('requestfailed', check);
    });
    try {
      if (this.options.hold === 'request') await held.route.fallback();
      else if (answer) await held.route.fulfill({ response: answer });
      else await held.route.abort('connectionfailed');
    } catch {
      return; // The page is gone or no longer wants it.
    }
    await Promise.race([over, sleep(this.options.timeout)]);
    if (this.options.hold === 'request') event.status = (await held.request.response().catch(() => null))?.status() ?? null;
    await this.noNewRequests();
    event.changedView = (await view()) !== before;
  }
}

const label = (held: Held) => ({ request: held.id, method: held.method, url: held.url });
