import type { Browser, Page } from '@playwright/test';
import { expectSameEnding, hurry, type AfobadoError, type Report, type Scenario } from '../src/index.js';
import { diffLines } from '../src/diff.js';
import { formatReport } from '../src/format.js';
import { expect, test } from './server.js';

const settle = 200;
const type = (text: string) => (page: Page) => page.getByRole('textbox').fill(text);
const click = (name: string) => (page: Page) => page.getByRole('button', { name }).click();
const at = (url: string) => (page: Page) => page.goto(url);
const typing = { 'type te': type('te'), 'type tea': type('tea') };

const verdicts = (report: Report) => report.orders.map((order) => `${order.ok ? 'same' : 'different'}: ${order.name}`);
const refusal = async (browser: Browser, scenario: Scenario) =>
  hurry(browser, scenario).then(
    (report) => { throw new Error(`Expected an error, got a report:\n${report.text}`); },
    (error: AfobadoError) => error,
  );

test.describe('answers out of order', () => {
  test('finds a search that shows the answer to an older query', async ({ browser, shop }) => {
    const report = await hurry(browser, { open: at(`${shop.url}/search-stale`), steps: typing, settle });
    expect(verdicts(report)).toEqual(['same: in order', 'different: newest first']);
    expect(report.text).toBe(`afobado: 1 of 2 orders does not end like the patient run

  same       in order
  DIFFERENT  newest first

newest first:
  - patient
  + hurried
    ...
    - textbox "Search": tea
    - list:
  -   - listitem: result for tea
  +   - listitem: result for te

  timeline
  type te
      #1 sent GET /api/search?q=te
  type tea
      #2 sent GET /api/search?q=tea
      #2 answered 200
      #1 answered 200   <- last answer that changed the page`);
  });

  test('says exactly the same on every run', async ({ browser, shop }) => {
    const scenario = { open: at(`${shop.url}/search-stale`), steps: typing, settle };
    const texts = [];
    for (let i = 0; i < 3; i++) texts.push((await hurry(browser, scenario)).text);
    expect(new Set(texts).size).toBe(1);
  });

  test('finds it with XMLHttpRequest and with a debounce', async ({ browser, shop }) => {
    for (const page of ['search-xhr', 'search-debounced']) {
      const report = await hurry(browser, { open: at(`${shop.url}/${page}`), steps: typing, settle: 400 });
      expect(verdicts(report), page).toEqual(['same: in order', 'different: newest first']);
    }
  });

  test('passes a search that ignores older answers', async ({ browser, shop }) => {
    const report = await expectSameEnding(browser, { open: at(`${shop.url}/search-latest`), steps: typing, settle });
    expect(verdicts(report)).toEqual(['same: in order', 'same: newest first']);
  });

  test('passes a search that cancels older requests, and shows that it did', async ({ browser, shop }) => {
    const report = await expectSameEnding(browser, { open: at(`${shop.url}/search-abort`), steps: typing, settle });
    expect(verdicts(report)).toEqual(['same: in order']);
    expect(report.orders[0]!.timeline).toContainEqual(expect.objectContaining({ type: 'cancelled', request: 1 }));
  });

  test('tries each request last when three or more overlap', async ({ browser, shop }) => {
    const report = await hurry(browser, { open: at(`${shop.url}/widgets`), steps: { load: click('Load') }, settle });
    expect(verdicts(report)).toEqual([
      'same: in order', 'different: newest first', 'different: #1 last', 'different: #2 last',
    ]);
    expect(report.orders[3]!.ending).toContain('paragraph: b');
  });

  test('keeps the server order: only the answers are held', async ({ browser, shop }) => {
    await hurry(browser, { open: at(`${shop.url}/search-latest`), steps: typing, settle });
    const runs = 4;
    expect(shop.log).toEqual(Array(runs).fill(['GET /api/search?q=te', 'GET /api/search?q=tea']).flat());
  });

  test('finds an answer that lands after the user moved on', async ({ browser, shop }) => {
    const report = await hurry(browser, {
      open: at(`${shop.url}/tabs`), steps: { 'open News': click('News'), 'open About': click('About') }, settle,
    });
    expect(verdicts(report)).toEqual(['different: in order']);
    expect(report.text).toContain('- main: About us');
    expect(report.text).toContain('+ - main: result for news');
  });

  test('works on top of page.route mocks when it holds the requests', async ({ browser, shop }) => {
    const report = await hurry(browser, {
      open: async (page) => {
        await page.route('**/api/search*', (route) =>
          route.fulfill({ json: { items: [`mock ${new URL(route.request().url()).searchParams.get('q')}`] } }));
        await page.goto(`${shop.url}/search-stale`);
      },
      steps: typing, hold: 'request', settle,
    });
    expect(verdicts(report)).toEqual(['same: in order', 'different: newest first']);
    expect(report.orders[1]!.ending).toContain('mock te');
    expect(shop.log).toEqual([]);
  });
});

test.describe('doing it twice', () => {
  const steps = { buy: click('Buy') };

  test('finds a double click that submits twice, even if the page looks right', async ({ browser, shop }) => {
    const report = await hurry(browser, { open: at(`${shop.url}/order-careless`), steps, twice: ['buy'], settle });
    expect(verdicts(report)).toEqual(['different: "buy" twice']);
    expect(report.text).toContain('POST /api/orders was sent 2 times, and once in the patient run');
    expect(report.text).toContain('the page looks the same at the end');
  });

  test('passes a button that is disabled while it saves', async ({ browser, shop }) => {
    const report = await expectSameEnding(browser, { open: at(`${shop.url}/order-disabled`), steps, twice: ['buy'], settle });
    expect(report.orders[0]!.timeline).toContainEqual({ type: 'refused', name: 'buy' });
  });

  test('passes a button that ignores the second click', async ({ browser, shop }) => {
    const report = await expectSameEnding(browser, { open: at(`${shop.url}/order-flag`), steps, twice: ['buy'], settle });
    expect(verdicts(report)).toEqual(['same: "buy" twice']);
  });
});

test.describe('steps that need an answer', () => {
  test('lets the answer through and says that the user had to wait', async ({ browser, shop }) => {
    const report = await hurry(browser, {
      open: at(`${shop.url}/search-pick`),
      steps: { 'type tea': type('tea'), 'pick it': click('result for tea'), 'type milk': type('milk') },
      settle,
    });
    expect(report.orders[0]!.timeline).toContainEqual({ type: 'waited', name: 'pick it' });
    expect(verdicts(report)).toEqual(['same: in order', 'different: newest first']);
  });
});

test.describe('never passes without checking anything', () => {
  test('when no request matches', async ({ browser, shop }) => {
    const error = await refusal(browser, { open: at(`${shop.url}/search-stale`), steps: typing, requests: '**/typo/**', settle });
    expect(error.code).toBe('nothing-to-hold');
  });

  test('when no two things overlap', async ({ browser, shop }) => {
    const error = await refusal(browser, { open: at(`${shop.url}/search-stale`), steps: { type: type('tea') }, settle });
    expect(error.code).toBe('nothing-to-reorder');
  });

  test('when there is nothing to look at', async ({ browser, shop }) => {
    const error = await refusal(browser, {
      open: at(`${shop.url}/search-stale`), steps: typing, see: (page) => page.locator('#typo'), settle,
    });
    expect(error.code).toBe('nothing-to-see');
  });

  test('when a step in `twice` sends nothing', async ({ browser, shop }) => {
    const error = await refusal(browser, {
      open: at(`${shop.url}/tabs`), steps: { news: click('News'), about: click('About') }, twice: ['about'], settle,
    });
    expect(error.code).toBe('nothing-to-hold');
  });

  test('when the page is random', async ({ browser, shop }) => {
    const error = await refusal(browser, { open: at(`${shop.url}/search-random`), steps: typing, settle });
    expect(error.code).toBe('not-repeatable');
  });

  test('when one run leaves data behind for the next', async ({ browser, shop }) => {
    const error = await refusal(browser, { open: at(`${shop.url}/orders`), steps: { buy: click('Buy') }, twice: ['buy'], settle });
    expect(error.code).toBe('not-repeatable');
    expect(error.message).toContain('Reset the server data');
  });

  test('when a step fails', async ({ browser, shop }) => {
    const error = await refusal(browser, {
      open: at(`${shop.url}/tabs`), steps: { news: click('News'), typo: click('Typo') }, settle, timeout: 1500,
    });
    expect(error.code).toBe('step-failed');
    expect(error.message).toContain('"typo" failed');
  });

  test('when step names would be reordered, or `twice` is wrong', async ({ browser }) => {
    const open = async () => {};
    expect((await refusal(browser, { open, steps: {} })).code).toBe('bad-scenario');
    expect((await refusal(browser, { open, steps: { b: open, 1: open } })).code).toBe('bad-scenario');
    expect((await refusal(browser, { open, steps: { b: open }, twice: ['c'] })).code).toBe('bad-scenario');
  });
});

test('expectSameEnding throws the report', async ({ browser, shop }) => {
  await expect(expectSameEnding(browser, { open: at(`${shop.url}/search-stale`), steps: typing, settle }))
    .rejects.toThrow(/1 of 2 orders does not end like the patient run/);
});

test('diffLines keeps a little context', () => {
  expect(diffLines('a\nb\nc\nd\ne', 'a\nb\nc\nd\nf\ng')).toEqual(['  ...', '  c', '  d', '- e', '+ f', '+ g']);
});

test('a long difference is cut, and the report says so', () => {
  const lines = (word: string) => Array.from({ length: 40 }, (_, i) => `${word} ${i}`).join('\n');
  const text = formatReport({
    ok: false, patient: { ending: lines('a'), timeline: [] },
    orders: [{ name: 'newest first', ok: false, ending: lines('b'), timeline: [], extraWrites: [] }],
  });
  expect(text).toContain('(50 more lines, full text in `report.orders`)');
});
