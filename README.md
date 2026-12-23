# afobado

**Finds the bugs that only impatient users see.** A Playwright helper that replays one interaction under several fixed response orders, and reports the orders that leave the page showing something else.

You type "te", then "tea". Two requests go out. On your machine the answers come back in the same order, so the page is right. On a train, the answer to "te" comes back last, and the page shows results for "te" under a box that says "tea". Your tests pass, because your test network is fast and tidy.

The usual fix for a test is to delay one request by hand, for the one race you already know about. afobado takes the interaction once and tries the orders for you. Nothing is random: the same page gives the same report.

The name: *afobado* is Brazilian Portuguese for someone in too much of a hurry.

## Quick start

Not on npm yet. Install the packaged release from GitHub:

```sh
npm install --save-dev https://github.com/guireboko/afobado/releases/download/v0.1.0/afobado-0.1.0.tgz @playwright/test
```

You need Node.js 22 or later and Playwright 1.49 or later.

```ts
import { test } from '@playwright/test';
import { expectSameEnding } from 'afobado';

test('search survives a slow network', async ({ browser }) => {
  test.slow(); // The page is replayed four times or more.
  await expectSameEnding(browser, {
    open: (page) => page.goto('/search'),
    steps: {
      'type te': (page) => page.getByRole('searchbox').fill('te'),
      'type tea': (page) => page.getByRole('searchbox').fill('tea'),
    },
  });
});
```

Give each step one action, and do not wait for results inside it. Take everything from the `page` argument, because every replay gets a new one. Pass `browser`, not `page`. The `use` options in your Playwright configuration, such as `baseURL`, still apply.

## Example

The Vue documentation has a [Fetching Data example](https://vuejs.org/examples/#fetching-data) with one radio button per branch. These two steps choose "minor" and then "main":

```
afobado: 1 of 2 orders does not end like the patient run

  same       in order
  DIFFERENT  newest first

newest first:
  - patient
  + hurried
    ...
    - list:
      - listitem:
  -     - link "main100":
  +     - link "minor10":
          - /url: https://example.test/c
  -     - text: "- commit 1 on main by"
  +     - text: "- commit 1 on minor by"
        - link "dev":
          - /url: https://example.test/a
        - text: at 2024-01-01 00:00:00
      - listitem:
  -     - link "main200":
  +     - link "minor20":
          - /url: https://example.test/c
  -     - text: "- commit 2 on main by"
  +     - text: "- commit 2 on minor by"
        - link "dev":
          - /url: https://example.test/a
    ...

  timeline
  choose minor
      #1 sent GET /repos/vuejs/core/commits?per_page=3&sha=minor
  choose main
      #2 sent GET /repos/vuejs/core/commits?per_page=3&sha=main
      #2 answered 200
      #1 answered 200   <- last answer that changed the page
```

"main" is selected, and the list shows the commits of "minor". This is the example's own code from [vuejs/docs](https://github.com/vuejs/docs) at `f66b582`, with made-up commits in place of GitHub's API.

## What it does

First comes the **patient** run: every answer arrives before the next step. It is done twice. If the two endings differ, the page cannot be compared with itself, and you get an error instead of a verdict.

Then come the hurried runs. The steps are done while the answers are held, and the answers are let through one at a time:

| Order | Finds |
| --- | --- |
| `in order` | An answer that lands after the user has moved on |
| `newest first` | An older answer that replaces a newer one |
| `#1 last`, `#2 last`... | One slow request among three or more |
| `"save" twice` | A double click that submits twice. Only for the steps you name in `twice` |

Each ending is compared with the patient one. A different ending is replayed once more before it is reported.

The requests still reach the server in the order the page sent them. Only the answers are held. If a step needs an earlier answer, such as clicking on a result, afobado lets answers through until the step can go on, and the timeline says that the user had to wait.

## Double clicks

afobado cannot know which steps are safe to repeat, so you say it:

```ts
await expectSameEnding(browser, {
  open: async (page) => {
    await page.request.post('/test/reset');
    await page.goto('/checkout');
  },
  steps: { 'place order': (page) => page.getByRole('button', { name: 'Place order' }).click() },
  twice: ['place order'],
});
```

This also fails when the page looks right but a write went out more than once:

```
POST /api/orders was sent 2 times, and once in the patient run
```

A button that is disabled while it saves passes. So does one that ignores the second click.

Every replay does the step again, so reset the server data in `open`.

## Options

| Option | Default | |
| --- | --- | --- |
| `open` | required | Brings the page to the starting point. Its requests are not held |
| `steps` | required | What the user does, in order. The keys are the names in the report |
| `twice` | none | Steps that may be done two times, where the second must change nothing |
| `requests` | all fetch and XHR | Which requests to hold: a glob, a RegExp or a function that gets the request |
| `see` | the whole page | What to compare: a function that returns a locator, or your own text |
| `hold` | `'response'` | Use `'request'` when `open` mocks the API with `page.route` |
| `settle` | `500` | How long, in ms, nothing must happen before the page counts as quiet. Keep it above your debounce |
| `timeout` | `10000` | How long, in ms, a step or an answer may take |
| `context` | none | Options for the browser context of each run |

- `expectSameEnding(browser, scenario)` throws the report as an error when an order ends differently.
- `hurry(browser, scenario)` returns the report: `{ ok, orders, patient, text }`.
- Both throw an `AfobadoError` with a `code` when the check could not be done.

**It does not pass when it checked nothing.** No request matched, no two requests overlapped, `see` was empty: each of these is an error. So is a page that ends differently in two equal replays.

## In CI

There is nothing to add. It is a normal Playwright test, so `npx playwright test` exits with 1 when an order ends differently or the check could not be done.

It is slow for a test. A two-step search takes at least four replays, or five when it fails, and each one waits several times for the page to be quiet. Use it on the few interactions that matter, and give those tests more time with `test.slow()`.

## What it does not catch

- It does not try every order. With three or more requests, it tries the ones in the table. It also does not let one answer land between two later steps.
- Only `fetch` and XHR are held. Page loads, plain form posts, WebSockets and server-sent events are not. A streamed answer arrives in one piece at the end.
- Service workers are blocked, so an API mocked with Mock Service Worker in the browser is not seen.
- The comparison uses Playwright's [aria snapshot](https://playwright.dev/docs/aria-snapshots) and the address. A difference in colour or position only is missed. Return your own text from `see` to compare something else.
- Messages that go away by themselves can be there in one order and gone in another. Point `see` at the part that stays.
- Writes are counted by method and path. A server that ignores a repeated idempotency key is still reported.
- If the server itself processes requests in a different order, afobado does not show it.
- Popups are not followed. Tested in Chromium browsers only.

A pass means that these orders ended the same. It does not mean that there is no race.

## Tried on

Checked on Windows with Edge. Each front end is the project's own code, run locally. Where it needs a back end, I used a small stand-in, except for the TanStack example, which has its own.

| Project | Interaction | Result |
| --- | --- | --- |
| [Vue "Fetching Data" example](https://github.com/vuejs/docs/tree/f66b582/src/examples/src/fetching-data), both API styles | Choose one branch, then the other | `newest first` shows the wrong commits |
| [React + Redux RealWorld app](https://github.com/gothinkster/react-redux-realworld-example-app) at `ee72eba` | Filter by one tag, then another | `newest first` shows the wrong tag |
| | Open page 2, then page 3 | `newest first` stays on page 2 |
| | Click "Post Comment" twice | Two POST requests. The second comment is empty, and the stand-in accepts it. A stricter server may refuse it |
| | Filter by a tag, then open "Sign in" | Same ending. The app ignores answers for a page the user has left |
| [htmx Active Search example](https://github.com/bigskysoftware/htmx/blob/51c3e67/www/content/examples/active-search.md) | Type, then type more | Same ending. htmx waits for the first answer before it sends the second request |
| [TanStack Query pagination example](https://github.com/TanStack/query/tree/40991b1/examples/react/pagination-nextjs-pages-router) | Next, next, previous | Same ending. The answer for page 3 lands after the user went back to page 2, and page 2 stays |

These are examples and demo apps, some of them kept simple on purpose. A race in one says nothing about the framework.

afobado is young. If it reports a difference that a user could never see, please open an issue.

## Related tools

- **[AjaxRacer](https://github.com/cs-au-dk/AjaxRacer)** is the research tool closest to this. It finds pairs of events that may race by itself, and replays them in a good and a bad order. It is built on Protractor, which is no longer maintained.
- **[fast-check](https://fast-check.dev/docs/advanced/race-conditions/)** has a scheduler that reorders promises in unit tests. Choose it to explore many orders of your own functions, without a browser.
- **[playwright-chaos](https://github.com/nested4/playwright-chaos)** runs your existing tests with seeded network faults, such as lost answers and 503s. Choose it to test errors and retries. afobado has no faults, only orders.
- **[Playwright's `page.route`](https://playwright.dev/docs/network)** is enough when you already know the race and want one test for it.

## License

[MIT](LICENSE). Built with AI assistance.
