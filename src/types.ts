import type { BrowserContextOptions, Locator, Page, Request } from 'playwright-core';

/** One thing the user does. It gets a fresh page on every run, so take everything from the argument. */
export type Step = (page: Page) => Promise<unknown>;

export interface Scenario<Name extends string = string> {
  /** Brings the page to the starting point. Runs before every replay. Its requests are not held. */
  open: Step;
  /** What the user does, in order. The keys name the steps in the report. */
  steps: Record<Name, Step>;
  /** Steps the user may do twice in a hurry, where the second time must change nothing. */
  twice?: readonly NoInfer<Name>[];
  /** Which fetch and XHR requests to hold. A glob or RegExp for the URL, or a function. Default: all of them. */
  requests?: string | RegExp | ((request: Request) => boolean);
  /** What to compare at the end: a locator, or your own text. Default: the whole page. */
  see?: (page: Page) => Locator | Promise<string>;
  /**
   * `response` (default): requests reach the server in the order they were sent, and only the answers are held.
   * `request`: the request itself is held. Needed when `open` mocks the API with `page.route`.
   */
  hold?: 'response' | 'request';
  /** How long, in ms, nothing must happen before the page counts as quiet. Keep it above your debounce. Default 500. */
  settle?: number;
  /** How long, in ms, a step or an answer may take. Default 10000. */
  timeout?: number;
  /** Options for the browser context of each run. */
  context?: BrowserContextOptions;
}

export type TimelineEvent =
  | { type: 'step'; name: string; repeat: boolean }
  | { type: 'refused'; name: string }
  | { type: 'waited'; name: string }
  | { type: 'sent' | 'cancelled'; request: number; method: string; url: string }
  | { type: 'answered'; request: number; method: string; url: string; status: number | null; changedView: boolean };

export interface OrderResult {
  /** For example `in order`, `newest first`, `#1 last` or `"save" twice`. */
  name: string;
  ok: boolean;
  /** What was on the page at the end. */
  ending: string;
  timeline: TimelineEvent[];
  /** Writes sent more often than in the patient run. Only filled for steps done twice. */
  extraWrites: { request: string; patient: number; hurried: number }[];
}

export interface Report {
  ok: boolean;
  /** The ending when every answer arrives before the next step. */
  patient: { ending: string; timeline: TimelineEvent[] };
  orders: OrderResult[];
  /** The report as text. */
  text: string;
}

export type ErrorCode =
  | 'bad-scenario'
  | 'step-failed'
  | 'nothing-to-hold'
  | 'nothing-to-reorder'
  | 'nothing-to-see'
  | 'too-many-requests'
  | 'not-repeatable';

/** The check could not be done. This is never a verdict about the page. */
export class AfobadoError extends Error {
  override name = 'AfobadoError';
  constructor(readonly code: ErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
  }
}
