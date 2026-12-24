import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setup } from './helpers.js';
import { istDate, addDays } from '../src/dates.js';

const env = { KITE_API_KEY: 'testkey', KITE_API_SECRET: 'testsecret' };
const today = istDate();
const TOKEN = 'request-token-1';

/** Kite's API: answers with `kite.holdings` / `kite.trades`, and records every call. */
function fakeKite() {
  const kite = { holdings: [], trades: [], calls: [], fail: null };
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  kite.fetch = async (url, init) => {
    const { pathname, searchParams, origin } = new URL(url);
    assert.equal(origin, 'https://api.kite.trade');
    kite.calls.push({ method: init.method, path: pathname, auth: init.headers.authorization, form: init.body && Object.fromEntries(init.body), query: Object.fromEntries(searchParams) });
    if (kite.fail?.path === pathname && kite.fail.method === init.method) return json(kite.fail.status, { status: 'error', error_type: 'TokenException', message: 'secret detail' });
    if (pathname === '/session/token') return json(200, { status: 'success', data: init.method === 'POST' ? { access_token: 'access-1', user_id: 'AB1234' } : true });
    if (pathname === '/portfolio/holdings') return json(200, { status: 'success', data: kite.holdings });
    if (pathname === '/trades') return json(200, { status: 'success', data: kite.trades });
    return json(404, { status: 'error' });
  };
  return kite;
}
const inKite = (tradingsymbol, quantity, average_price, more = {}) => ({ tradingsymbol, exchange: 'NSE', isin: '', quantity, t1_quantity: 0, used_quantity: 0, collateral_quantity: 0, average_price, last_price: average_price, ...more });
let n = 0;
const trade = (tradingsymbol, transaction_type, quantity, average_price, more = {}) => {
  n += 1;
  return { trade_id: String(n), order_id: `order-${n}`, exchange: 'NSE', tradingsymbol, product: 'CNC', transaction_type, average_price, quantity, fill_timestamp: `${today} 10:15:03`, ...more };
};

/** Go through Kite's sign-in as the browser would. Returns the final redirect. */
async function sync(t, u, { token = TOKEN, status = 'success', state, cookie } = {}) {
  const start = await u.call('GET', '/api/kite/login');
  assert.equal(start.status, 302);
  const to = new URL(start.headers.get('location'));
  const sent = new URLSearchParams(to.searchParams.get('redirect_params')).get('state');
  const saved = start.headers.get('set-cookie').split(';')[0];
  const q = new URLSearchParams({ action: 'login', status, request_token: token, state: state ?? sent });
  const done = await u.call('GET', `/api/kite/callback?${q}`, null, { cookie: `${u.session.cookie}; ${cookie ?? saved}` });
  assert.equal(done.status, 302);
  return { to, location: done.headers.get('location') };
}
const review = async (u) => (await u.call('GET', '/api/kite')).body.review;
const apply = (u, r, items) => u.call('POST', '/api/kite/apply', { takenAt: r.takenAt, items });

test('sync: sign in, review, save once, and sign out of Kite without keeping its token', async () => {
  const kite = fakeKite();
  const t = await setup({ env, deps: { kiteFetch: kite.fetch } });
  try {
    const u = await t.login('a@example.test');
    assert.equal((await u.call('GET', '/api/me')).body.kiteAvailable, true);
    assert.deepEqual((await u.call('GET', '/api/kite')).body, { connected: false, syncedAt: null, review: null });

    await u.call('POST', '/api/holdings', { symbol: 'AAA.NS', quantity: 17, invested: 1700, purchaseDate: addDays(today, -13) });
    await u.call('POST', '/api/holdings', { symbol: 'AAA.NS', quantity: 22, invested: 2200, purchaseDate: addDays(today, -1), merge: true });
    kite.holdings = [inKite('AAA', 17, 100, { t1_quantity: 22 })];
    kite.trades = [trade('AAA', 'BUY', 3, 101), trade('BBB', 'BUY', 4, 50.25, { order_id: 'x' }), trade('BBB', 'BUY', 6, 50.5, { order_id: 'x' }), trade('AAA', 'BUY', 100, 1, { product: 'MIS' })];

    const { to, location } = await sync(t, u);
    assert.equal(to.origin + to.pathname, 'https://kite.zerodha.com/connect/login');
    assert.equal(to.searchParams.get('api_key'), 'testkey');
    assert.equal(location, '/?kite=done#/holdings');
    assert.deepEqual(kite.calls.map((c) => `${c.method} ${c.path}`), ['POST /session/token', 'GET /portfolio/holdings', 'GET /trades', 'DELETE /session/token']);
    assert.equal(kite.calls[0].form.checksum, createHash('sha256').update(`testkey${TOKEN}testsecret`).digest('hex'));
    assert.equal(kite.calls[1].auth, 'token testkey:access-1');
    assert.equal(kite.calls[3].query.access_token, 'access-1');
    const stored = JSON.stringify((await t.db.query('SELECT * FROM kite_links')).rows);
    assert.doesNotMatch(stored, /access-1|AB1234|request-token/, 'neither the token nor the Zerodha id is kept');

    const r = await review(u);
    assert.deepEqual(r.items.map((i) => [i.type, i.symbol, i.quantity, i.value, i.suggested]), [['buy', 'AAA.NS', 3, 303, true], ['buy', 'BBB.NS', 10, 504, true]]);
    assert.ok(!('tradeKeys' in r.items[0]));
    assert.equal((await u.call('GET', '/api/holdings')).body[0].quantity, 39, 'nothing is saved by syncing');

    // The figures come from Kite, whatever the request says. Two clicks at once save it once.
    const items = r.items.map((i) => ({ id: i.id, quantity: 999, invested: 1, date: '2020-01-01' }));
    const both = await Promise.all([apply(u, r, items), apply(u, r, items)]);
    assert.equal(both.reduce((s, x) => s + x.body.bought, 0), 2);
    const [aaa, bbb] = (await u.call('GET', '/api/holdings')).body;
    assert.deepEqual(aaa.lots.map((l) => [l.quantity, l.invested, l.purchase_date]), [[17, 1700, addDays(today, -13)], [22, 2200, addDays(today, -1)], [3, 303, today]]);
    assert.deepEqual([bbb.quantity, bbb.invested, bbb.purchase_date, bbb.name], [10, 504, today, 'BBB.NS Ltd']);

    // Nothing left, and syncing again adds nothing.
    assert.deepEqual((await review(u)).items, []);
    await sync(t, u);
    assert.deepEqual((await review(u)).items, []);

    // The next day the purchases are among Kite's holdings and the trades are gone.
    kite.holdings = [inKite('AAA', 39, 100, { t1_quantity: 3 }), inKite('BBB', 0, 50.4, { t1_quantity: 10 })];
    kite.trades = [];
    await sync(t, u);
    assert.deepEqual((await review(u)).items, []);

    assert.equal((await u.call('DELETE', '/api/kite/review')).status, 204);
    assert.equal(await review(u), null);
  } finally {
    await t.close();
  }
});

test('sales are recorded from Kite, and earlier differences need the date and amount', async () => {
  const kite = fakeKite();
  const t = await setup({ env, prices: { 'AAA.NS': 100, 'BBB.NS': 50, 'CCC.NS': 20, 'DDD.NS': 10 }, deps: { kiteFetch: kite.fetch } });
  try {
    const u = await t.login('a@example.test');
    const bought = addDays(today, -30);
    for (const symbol of ['AAA.NS', 'CCC.NS', 'DDD.NS']) await u.call('POST', '/api/holdings', { symbol, quantity: 10, invested: 900, purchaseDate: bought });
    // 4 AAA sold today; 6 BBB bought earlier; 3 CCC sold earlier; DDD isn't in Kite; a bond can't be matched.
    kite.holdings = [inKite('AAA', 6, 90, { used_quantity: 4 }), inKite('BBB', 6, 48), inKite('CCC', 7, 90), inKite('GOVBOND-GB', 1, 100)];
    kite.trades = [trade('AAA', 'SELL', 4, 110)];
    await sync(t, u);
    let r = await review(u);
    assert.deepEqual(r.items.map((i) => [i.type, i.symbol, i.quantity]), [['sell', 'AAA.NS', 4], ['missing', 'BBB.NS', 6], ['extra', 'CCC.NS', 3], ['extra', 'DDD.NS', 10]]);
    assert.deepEqual(r.unmatched, ['GOVBOND-GB']);
    assert.equal(r.items[1].estimate, 288);
    const id = Object.fromEntries(r.items.map((i) => [i.symbol, i.id]));

    const bad = (await apply(u, r, [{ id: id['BBB.NS'], invested: 288 }, { id: id['CCC.NS'], date: today }])).body;
    assert.deepEqual(bad, { bought: 0, sold: 0, errors: [{ symbol: 'BBB.NS', error: 'choose the date' }, { symbol: 'CCC.NS', error: 'enter the sale price' }] });
    assert.equal((await apply(u, r, [{ id: id['BBB.NS'], date: addDays(today, 1), invested: 288 }])).status, 400, 'a future date');

    const out = (await apply(u, r, [
      { id: id['AAA.NS'], charges: 12.5 },
      { id: id['BBB.NS'], date: addDays(today, -5), invested: 200, quantity: 4 },
      { id: id['CCC.NS'], date: addDays(today, -60), price: 95 },
    ])).body;
    assert.deepEqual([out.bought, out.sold], [1, 1]);
    assert.match(out.errors[0].error, /before a purchase made on/);
    const sale = (await u.call('GET', '/api/sales')).body.items[0];
    assert.deepEqual([sale.symbol, sale.quantity, sale.salePrice, sale.charges, sale.saleDate, sale.realised], ['AAA.NS', 4, 110, 12.5, today, 67.5]);

    // The two BBB bought on another day are still to be entered.
    r = await review(u);
    assert.deepEqual(r.items.map((i) => [i.type, i.symbol, i.quantity]), [['missing', 'BBB.NS', 2], ['extra', 'CCC.NS', 3], ['extra', 'DDD.NS', 10]]);
    // A difference is only saved while the holding is as shown: here it is changed by hand at the same moment.
    const items = [{ id: `missing:BBB.NS`, date: addDays(today, -3), invested: 100 }];
    const both = await Promise.all([apply(u, r, items), apply(u, r, items)]);
    assert.equal(both.reduce((s, x) => s + x.body.bought, 0), 1);

    // DDD is with another broker.
    assert.deepEqual((await u.call('POST', '/api/kite/leave-out', { takenAt: r.takenAt, symbols: ['DDD.NS'] })).body, { count: 1 });
    assert.deepEqual((await review(u)).items.map((i) => i.symbol), ['CCC.NS']);
    await sync(t, u);
    assert.deepEqual((await review(u)).items.map((i) => i.symbol), ['CCC.NS'], 'remembered for the next sync');
  } finally {
    await t.close();
  }
});

test('the callback only accepts a sign-in this browser started, and says what went wrong', async () => {
  const kite = fakeKite();
  const t = await setup({ env, deps: { kiteFetch: kite.fetch } });
  try {
    const u = await t.login('a@example.test');
    assert.equal((await sync(t, u, { state: 'someone-elses-state' })).location, '/?kite=expired#/holdings');
    assert.equal((await sync(t, u, { cookie: 'other=1' })).location, '/?kite=expired#/holdings');
    assert.equal((await sync(t, u, { status: 'cancelled' })).location, '/?kite=cancelled#/holdings');
    assert.equal((await sync(t, u, { token: 'bad token!' })).location, '/?kite=cancelled#/holdings');
    assert.equal(kite.calls.length, 0, 'Kite was never asked');

    kite.fail = { method: 'POST', path: '/session/token', status: 403 };
    assert.equal((await sync(t, u)).location, '/?kite=expired#/holdings');
    kite.fail = { method: 'GET', path: '/trades', status: 502 };
    assert.equal((await sync(t, u)).location, '/?kite=failed#/holdings');
    assert.equal(kite.calls.at(-1).method, 'DELETE', 'signed out of Kite even when reading fails');
    assert.equal(await review(u), null);

    // Signed out: both pages lead to the app's sign-in.
    for (const path of ['/api/kite/login', `/api/kite/callback?request_token=${TOKEN}&status=success&state=x`]) {
      const r = await t.anon('GET', path);
      assert.deepEqual([r.status, r.headers.get('location')], [302, '/#/holdings']);
    }
    assert.equal((await t.anon('GET', '/api/kite')).status, 401);
    assert.equal((await u.call('POST', '/api/kite/apply', { takenAt: 1, items: [{ id: 'x' }] }, { 'x-csrf-token': 'nope' })).status, 403);
    assert.equal((await u.call('POST', '/api/kite/apply', { takenAt: 1, items: [{ id: 'x' }] })).status, 409);
  } finally {
    await t.close();
  }
});

test('users are kept apart, KITE_USERS limits who can sync, and an old review expires', async () => {
  const kite = fakeKite();
  const t = await setup({ env: { ...env, KITE_USERS: 'A@example.test, c@example.test' }, deps: { kiteFetch: kite.fetch } });
  try {
    const [a, b, c] = [await t.login('a@example.test'), await t.login('b@example.test'), await t.login('c@example.test')];
    kite.trades = [trade('AAA', 'BUY', 3, 100)];
    await sync(t, a);
    const r = await review(a);

    assert.equal((await b.call('GET', '/api/me')).body.kiteAvailable, false);
    assert.equal((await b.call('GET', '/api/kite/login')).headers.get('location'), '/?kite=unavailable#/holdings');
    assert.equal((await b.call('GET', '/api/kite')).status, 404);
    assert.equal(await review(c), null);
    assert.equal((await apply(c, r, [{ id: r.items[0].id }])).status, 409);
    const theirs = (await c.call('POST', '/api/portfolios', { name: 'C' })).body;
    assert.equal((await a.call('PUT', '/api/kite/settings', { portfolioId: theirs.id })).status, 404);

    // Another portfolio of the user's own can be compared instead, and purchases then go there.
    const mine = (await a.call('POST', '/api/portfolios', { name: 'Zerodha' })).body;
    const moved = (await a.call('PUT', '/api/kite/settings', { portfolioId: mine.id })).body.review;
    assert.equal(moved.portfolioId, mine.id);
    await apply(a, moved, [{ id: moved.items[0].id }]);
    assert.equal((await a.call('GET', '/api/holdings')).body[0].portfolioId, mine.id);

    await t.db.query('UPDATE kite_links SET snapshot_at = snapshot_at - 90000000');
    assert.equal(await review(a), null);
    assert.equal((await t.db.query('SELECT snapshot FROM kite_links')).rows[0].snapshot, null);

    // Forgetting Kite keeps the holdings, and the trade is still known if they sync again.
    assert.equal((await a.call('DELETE', '/api/kite')).status, 204);
    assert.equal((await a.call('GET', '/api/kite')).body.connected, false);
    assert.equal((await a.call('GET', '/api/holdings')).body.length, 1);
    await a.call('DELETE', '/api/me');
    for (const table of ['kite_links', 'kite_trades', 'kite_offsets']) {
      assert.equal(Number((await t.db.query(`SELECT COUNT(*) AS c FROM ${table}`)).rows[0].c), 0, table);
    }
  } finally {
    await t.close();
  }
});

test('without a key, Kite sync is off', async () => {
  const t = await setup();
  try {
    const u = await t.login('a@example.test');
    assert.equal((await u.call('GET', '/api/me')).body.kiteAvailable, false);
    assert.equal((await u.call('GET', '/api/kite')).status, 404);
  } finally {
    await t.close();
  }
});

test('the after-close reminder: Telegram users of the sync, once a day, on trading days, unless synced since', async () => {
  const kite = fakeKite();
  const t = await setup({ env, deps: { kiteFetch: kite.fetch } });
  try {
    const { createKiteSync } = await import('../src/kite-sync.js');
    const { createKite } = await import('../src/kite.js');
    const notifier = { telegramEnabled: true, sendTelegram: async (chat, text) => (t.sent.push({ telegram: chat, text }), { ok: chat !== 'blocked', blocked: chat === 'blocked' }) };
    const job = createKiteSync({ store: t.store, tracker: t.tracker, config: t.config, notifier, lookups: {}, kite: createKite(t.config, { fetch: kite.fetch }) });
    const at = (s) => Date.parse(`${s}+05:30`);
    const thursday = at('2026-12-24T16:40:00');
    const synced = (u, when) => t.store.saveKiteSnapshot(u.user.id, { holdings: [], trades: [], unmatched: [] }, when);
    const chat = (u, id) => t.db.query('UPDATE users SET telegram_chat_id = $2 WHERE id = $1', [u.user.id, id]);

    const users = {};
    for (const name of ['a', 'off', 'recent', 'never', 'blocked']) {
      users[name] = await t.login(`${name}@example.test`);
      await chat(users[name], name);
      if (name !== 'never') await synced(users[name], name === 'recent' ? at('2026-12-24T15:45:00') : at('2026-12-24T11:00:00'));
    }
    await users.off.call('PUT', '/api/kite/settings', { remind: false });

    // A holiday: Nifty has no price for the day.
    await t.store.saveDailyPrices('^NSEI', [{ date: '2026-12-23', close: 1 }]);
    assert.deepEqual(await job.remindAll(thursday), { users: 0, sent: 0 });
    await t.store.saveDailyPrices('^NSEI', [{ date: '2026-12-24', close: 1 }]);
    assert.deepEqual(await job.remindAll(thursday), { users: 2, sent: 1 });
    assert.deepEqual(t.sent.map((m) => m.telegram).sort(), ['a', 'blocked']);
    assert.match(t.sent[0].text, /http:\/\/localhost:4000\/api\/kite\/login/);
    assert.equal((await t.store.getUser(users.blocked.user.id)).telegramChatId, null);
    assert.deepEqual(await job.remindAll(thursday + 60_000), { users: 0, sent: 0 }, 'once a day');
    assert.deepEqual(await job.remindAll(at('2026-12-26T16:40:00')), { users: 0, sent: 0 }, 'not on a Saturday');

    assert.equal((await t.anon('GET', '/api/cron/kite-reminder')).status, 401);
    assert.equal((await t.anon('GET', '/api/cron/kite-reminder', { headers: { authorization: 'Bearer test-cron-secret-value' } })).status, 200);
  } finally {
    await t.close();
  }
});

test('shares held with another broker: hints, labelling, and sales that leave them alone', async () => {
  const kite = fakeKite();
  const t = await setup({ env, deps: { kiteFetch: kite.fetch } });
  try {
    const u = await t.login('a@example.test');
    // 4 AAA bought first, elsewhere; then 6 in Kite. BBB is all in Kite.
    await u.call('POST', '/api/holdings', { symbol: 'AAA.NS', quantity: 4, invested: 200, purchaseDate: addDays(today, -300) });
    await u.call('POST', '/api/holdings', { symbol: 'AAA.NS', quantity: 6, invested: 600, purchaseDate: addDays(today, -30), merge: true });
    await u.call('POST', '/api/holdings', { symbol: 'BBB.NS', quantity: 5, invested: 250, purchaseDate: addDays(today, -30) });
    kite.holdings = [inKite('AAA', 6, 100), inKite('BBB', 5, 50)];
    await sync(t, u);
    const [aaa, bbb] = (await u.call('GET', '/api/holdings')).body;
    const [away, mine] = aaa.lots.map((l) => l.id);
    const brokers = async () => { const { used, hints, mixed } = (await u.call('GET', '/api/brokers')).body; return { used, hints, mixed }; };
    assert.deepEqual(await brokers(), { used: [], hints: { [bbb.lots[0].id]: 'kite' }, mixed: {} }, 'no hint while a difference is open');

    let r = await review(u);
    assert.deepEqual(r.items.map((i) => [i.type, i.symbol, i.quantity]), [['extra', 'AAA.NS', 4]]);
    await u.call('POST', '/api/kite/leave-out', { takenAt: r.takenAt, symbols: ['AAA.NS'] });
    assert.deepEqual(await brokers(), { used: [], hints: { [away]: 'elsewhere', [mine]: 'kite', [bbb.lots[0].id]: 'kite' }, mixed: { [aaa.id]: 4 } });

    // Selling in Kite must not use up the older shares elsewhere, so the brokers have to be set first.
    kite.holdings = [inKite('AAA', 4, 100, { used_quantity: 2 }), inKite('BBB', 5, 50)];
    kite.trades = [trade('AAA', 'SELL', 2, 120)];
    await sync(t, u);
    r = await review(u);
    assert.deepEqual(r.items.map((i) => [i.type, i.symbol, i.quantity]), [['sell', 'AAA.NS', 2]]);
    const refused = (await apply(u, r, [{ id: r.items[0].id }])).body;
    assert.deepEqual([refused.sold, refused.errors[0].symbol], [0, 'AAA.NS']);
    assert.match(refused.errors[0].error, /set the broker of each purchase first/);
    assert.deepEqual((await brokers()).hints, { [away]: 'elsewhere', [mine]: 'kite', [bbb.lots[0].id]: 'kite' }, 'an order still to save doesn\'t hide the hints');

    await u.call('PUT', '/api/brokers/lots', { groups: [{ broker: 'Groww', lotIds: [away] }, { broker: 'Zerodha', lotIds: [mine] }] });
    assert.deepEqual((await t.db.query('SELECT quantity FROM kite_offsets')).rows.map((x) => Number(x.quantity)), [0], 'not counted twice');
    r = await review(u);
    assert.deepEqual(r.items.map((i) => [i.type, i.symbol, i.quantity]), [['sell', 'AAA.NS', 2]], 'labelling changes nothing else');
    assert.equal((await apply(u, r, [{ id: r.items[0].id }])).body.sold, 1, 'the same trade can still be saved');
    const sale = (await u.call('GET', '/api/sales')).body.items[0];
    assert.deepEqual([sale.broker, sale.costBasis, sale.realised], ['Zerodha', 200, 40]);
    assert.deepEqual((await review(u)).items, []);
    assert.deepEqual((await brokers()).mixed, {});

    // A purchase in Kite is saved as Zerodha's, and one added for another broker isn't compared.
    kite.holdings = [inKite('AAA', 4, 100), inKite('BBB', 5, 50)];
    kite.trades = [trade('AAA', 'BUY', 1, 110)];
    await u.call('POST', '/api/holdings', { symbol: 'AAA.NS', quantity: 9, invested: 990, purchaseDate: today, merge: true, broker: 'Groww' });
    await sync(t, u);
    r = await review(u);
    assert.deepEqual(r.items.map((i) => [i.type, i.quantity, i.suggested]), [['buy', 1, true]]);
    await apply(u, r, [{ id: r.items[0].id }]);
    const lots = (await u.call('GET', '/api/holdings')).body[0].lots.map((l) => [l.broker, l.quantity]);
    assert.deepEqual(lots, [['Groww', 4], ['Zerodha', 4], ['Groww', 9], ['Zerodha', 1]]);
  } finally {
    await t.close();
  }
});
