# Contributing

You need Node.js 22 or later.

```sh
npm install
npm test
npm run typecheck
```

Tests run in the Edge (Windows) or Chrome (macOS, Linux) you already have. Set `AFOBADO_CHANNEL` to use another installed browser, or `CI=1` after `npx playwright install chromium` to use Playwright's own Chromium. The suite takes a few minutes, because every test replays a page several times.

- `src/wire.ts` holds the requests of one run and lets the answers through one at a time.
- `src/replay.ts` does the steps once, under one plan.
- `src/index.ts` decides which orders to try and compares the endings.
- `test/server.ts` has the test pages, some careful and some careless.

For a bug, the smallest page that shows it is the most useful thing to send. Bug fixes should come with a test that fails without them. A new order needs an example of a real bug that the present orders miss.
