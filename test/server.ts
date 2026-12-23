import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test as base } from '@playwright/test';

/** A small shop. The pages differ only in how careful their scripts are. */
export interface Shop {
  url: string;
  /** Every API request, in the order it reached the server. */
  log: string[];
}

const search = (script: string) => `<label>Search <input id=q></label><ul id=out></ul><script>
  const out = document.querySelector('#out');
  const show = (r) => { out.innerHTML = r.items.map((i) => '<li>' + i + '</li>').join(''); };
  ${script}
</script>`;

const order = (script: string) => `<button id=buy>Buy</button><p id=out>Cart</p><script>
  const buy = document.querySelector('#buy');
  const send = async () => {
    await fetch('/api/orders', { method: 'POST' });
    document.querySelector('#out').textContent = 'Thank you';
  };
  ${script}
</script>`;

const pages: Record<string, string> = {
  '/search-stale': search(`q.oninput = async () => show(await (await fetch('/api/search?q=' + q.value)).json());`),
  '/search-latest': search(`let n = 0; q.oninput = async () => {
    const mine = ++n; const r = await (await fetch('/api/search?q=' + q.value)).json(); if (mine === n) show(r); };`),
  '/search-abort': search(`let c; q.oninput = async () => { c?.abort(); c = new AbortController();
    try { show(await (await fetch('/api/search?q=' + q.value, { signal: c.signal })).json()); } catch {} };`),
  '/search-debounced': search(`let t; q.oninput = () => { clearTimeout(t);
    t = setTimeout(async () => show(await (await fetch('/api/search?q=' + q.value)).json()), 300); };`),
  '/search-xhr': search(`q.oninput = () => { const x = new XMLHttpRequest(); x.open('GET', '/api/search?q=' + q.value);
    x.onload = () => show(JSON.parse(x.responseText)); x.send(); };`),
  '/search-random': search(`q.oninput = async () => { await fetch('/api/search?q=' + q.value); show({ items: [Math.random()] }); };`),
  '/search-pick': search(`q.oninput = async () => { show(await (await fetch('/api/search?q=' + q.value)).json());
    out.innerHTML = out.innerHTML.replace(/<li>(.*?)<.li>/g, '<li><button onclick="pick(this)">$1</button></li>'); };
    const pick = async (b) => { const r = await (await fetch('/api/search?q=' + b.textContent)).json(); out.innerHTML = '<li>Picked ' + r.items[0] + '</li>'; };`),
  '/order-careless': order(`buy.onclick = send;`),
  '/order-disabled': order(`buy.onclick = async () => { buy.disabled = true; await send(); buy.disabled = false; };`),
  '/order-flag': order(`let busy = false; buy.onclick = async () => { if (busy) return; busy = true; await send(); busy = false; };`),
  '/orders': `<button id=buy>Buy</button><p id=out></p><script>
    const show = async () => { out.textContent = (await (await fetch('/api/orders')).json()).count + ' orders'; };
    buy.onclick = async () => { await fetch('/api/orders', { method: 'POST' }); show(); }; show();</script>`,
  '/tabs': `<button id=news>News</button><button id=about>About</button><main id=out></main><script>
    news.onclick = async () => { out.textContent = 'Loading'; out.textContent = (await (await fetch('/api/search?q=news')).json()).items[0]; };
    about.onclick = () => { out.textContent = 'About us'; };</script>`,
  '/widgets': `<button id=load>Load</button><p id=out></p><script>
    load.onclick = () => ['a', 'b', 'c'].forEach(async (w) => { await fetch('/api/search?q=' + w); out.textContent = w; });</script>`,
};

function start(): Promise<{ server: Server; shop: Shop }> {
  const log: string[] = [];
  let count = 0;
  const server = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url!, 'http://shop');
    const json = (body: unknown) => response.setHeader('content-type', 'application/json').end(JSON.stringify(body));
    if (pathname.startsWith('/api/')) log.push(`${request.method} ${request.url}`);
    if (pathname === '/api/search') return json({ items: [`result for ${searchParams.get('q')}`] });
    if (pathname === '/api/orders') return json({ count: request.method === 'POST' ? ++count : count });
    const page = pages[pathname];
    if (!page) return response.writeHead(404).end();
    return response.setHeader('content-type', 'text/html').end(`<!doctype html><title>Shop</title>${page}`);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    resolve({ server, shop: { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, log } });
  }));
}

export const test = base.extend<{ shop: Shop }>({
  shop: async ({}, use) => {
    const { server, shop } = await start();
    await use(shop);
    server.closeAllConnections();
    server.close();
  },
});
export { expect } from '@playwright/test';
