import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';
import { istDate, addDays } from '../src/dates.js';
import { xirrFlows } from '../src/analytics.js';
import { fundGroup } from '../src/assets.js';
import { BENCHMARK } from '../src/benchmark.js';

const today = istDate();
const d = (n) => addDays(today, n);
const round = (x, dp = 2) => Math.round(x * 10 ** dp) / 10 ** dp;

const FLEXI = 'MF:122639';
const GOLD = 'MF:100001';
const NAMES = { 'AAA.NS': 'Triple A Ltd', 'BBB.NS': 'Bee Ltd', [FLEXI]: 'Flexi Cap Fund - Direct Plan - Growth', [GOLD]: 'Some Gold Fund - Direct Plan - Growth' };
const PRICES = { 'AAA.NS': 100, 'BBB.NS': 50, [FLEXI]: 90, [GOLD]: 40, [BENCHMARK.symbol]: 22220 };
const CLOSES = {
  'AAA.NS': [150, 130, 110],
  'BBB.NS': [60, 40, 45],
  [FLEXI]: [50, 60, 80],
  [GOLD]: [50, 50, 45],
  [BENCHMARK.symbol]: [20000, 21000, 22000],
};
const PROFILES = {
  'AAA.NS': { sector: 'Technology', industry: 'IT Services' },
  'BBB.NS': { sector: 'Energy', industry: 'Oil & Gas' },
  [FLEXI]: { sector: 'Mutual funds', industry: 'Equity Scheme - Flexi Cap Fund', kind: 'mf' },
  [GOLD]: { sector: 'Mutual funds', industry: 'Other Scheme - FoF Domestic', kind: 'mf' },
};

/** A signed-in user holding two stocks and a fund, with part of one stock and part of the fund sold yesterday. */
async function holdingBoth() {
  const t = await setup({
    prices: PRICES,
    deps: {
      getQuote: async (s) => (PRICES[s] ? { symbol: s, price: PRICES[s], name: NAMES[s] } : null),
      getDailyHistory: async (s) => (CLOSES[s] ?? []).map((close, i) => ({ date: d([-40, -8, -1][i]), close })),
      getSplits: async () => ({ points: [], splits: [] }),
      getProfile: async (s) => PROFILES[s] ?? null,
    },
  });
  const u = await t.login('a@example.test');
  const add = async (symbol, quantity, invested) =>
    (await u.call('POST', '/api/holdings', { symbol, quantity, invested, purchaseDate: d(-40) })).body.id;
  const sell = (id, quantity, salePrice) => u.call('POST', `/api/holdings/${id}/sell`, { quantity, salePrice, saleDate: d(-1) });
  const aaa = await add('AAA.NS', 20, 3000);
  await add('BBB.NS', 4, 220);
  const flexi = await add(FLEXI, 15, 750);
  assert.ok((await sell(aaa, 10, 110)).status < 300);
  assert.ok((await sell(flexi, 5, 80)).status < 300);
  await t.anon('GET', '/api/cron/poll', { headers: { authorization: 'Bearer test-cron-secret-value' } });
  return { t, u, get: async (path) => (await u.call('GET', path)).body };
}

test('the report also gives stocks and mutual funds each their own figures', async () => {
  const { t, get } = await holdingBoth();
  try {
    const r = await get('/api/report?period=1w');
    assert.deepEqual(r.holdings.map((h) => h.symbol).sort(), ['AAA.NS', 'BBB.NS', FLEXI]);
    assert.deepEqual(r.stocks.holdings.map((h) => h.symbol).sort(), ['AAA.NS', 'BBB.NS']);
    assert.deepEqual(r.funds.holdings.map((h) => h.symbol), [FLEXI]);

    const money = (x) => [x.totals.invested, x.totals.value, x.totals.pnl, x.totals.changeValue];
    assert.deepEqual(money(r.stocks), [1720, 1200, -520, -260]);
    assert.deepEqual(money(r.funds), [500, 900, 400, 300]);
    assert.deepEqual(money(r), [2220, 2100, -120, 40], 'both together is still the whole portfolio');

    // Everything relative is relative to that side only.
    const weights = (x) => Object.fromEntries(x.holdings.map((h) => [h.symbol, round(h.weightPct)]));
    assert.deepEqual(weights(r.stocks), { 'AAA.NS': 83.33, 'BBB.NS': 16.67 });
    assert.deepEqual(weights(r.funds), { [FLEXI]: 100 });
    assert.deepEqual(weights(r), { 'AAA.NS': 47.62, 'BBB.NS': 9.52, [FLEXI]: 42.86 });
    const symbols = (rows) => rows.map((h) => h.symbol);
    assert.deepEqual(symbols(r.laggards), ['AAA.NS', 'BBB.NS'], 'the fund lifts the average');
    assert.deepEqual(symbols(r.stocks.laggards), ['AAA.NS']);
    assert.deepEqual(symbols(r.funds.laggards), []);
    assert.deepEqual(symbols(r.funds.draggers), []);

    // Sales, and the yearly rate they are part of, stay on their own side too.
    assert.deepEqual([r.stocks, r.funds, r].map((x) => [x.realised.count, x.realised.realised]), [[1, -400], [1, 150], [2, -250]]);
    const rate = (paid, got, now) => round(xirrFlows([{ amount: -paid, days: 40 }, { amount: got, days: 1 }, { amount: now, days: 0 }]) * 100);
    assert.equal(round(r.stocks.totals.xirrPct), rate(3220, 1100, 1200));
    assert.equal(round(r.funds.totals.xirrPct), rate(750, 400, 900));
    assert.equal(round(r.totals.xirrPct), rate(3970, 1500, 2100));

    for (const h of [...r.stocks.holdings, ...r.funds.holdings]) {
      assert.equal(typeof h.priceAsOf, 'number', 'rows say how old the price is, as before');
      assert.equal(h.stale, false);
    }
  } finally {
    await t.close();
  }
});

test('with nothing of one kind, its side is empty and the other is the whole portfolio', async () => {
  const t = await setup();
  try {
    const u = await t.login('a@example.test');
    await u.call('POST', '/api/holdings', { symbol: 'AAA.NS', quantity: 10, invested: 1500 });
    const { stocks, funds, ...both } = (await u.call('GET', '/api/report?period=1w')).body;
    assert.deepEqual([funds.holdings, funds.totals.value, funds.totals.pnlPct, funds.realised.count], [[], 0, null, 0]);
    assert.deepEqual([stocks.holdings, stocks.totals], [both.holdings, both.totals]);
  } finally {
    await t.close();
  }
});

test('value over time and the Nifty 50 comparison can be about one kind', async () => {
  const { t, u, get } = await holdingBoth();
  try {
    const history = (kind) => get(`/api/portfolio/history?range=1m${kind}`);
    const [both, stocks, funds] = [await history(''), await history('&kind=stocks'), await history('&kind=funds')];
    assert.ok(both.length > 1);
    assert.deepEqual(stocks.map((p) => p.date), both.map((p) => p.date));
    both.forEach((p, i) => {
      assert.equal(round(stocks[i].value + funds[i].value), round(p.value), `value on ${p.date}`);
      assert.equal(round(stocks[i].invested + funds[i].invested), round(p.invested), `invested on ${p.date}`);
    });
    const before = (points) => points.find((p) => p.date === d(-8)).value;
    assert.deepEqual([before(stocks), before(funds)], [20 * 130 + 4 * 40, 15 * 60], 'units sold since count until they were sold');

    const vs = async (kind) => {
      const b = await get(`/api/benchmark?period=1w${kind}`);
      const { points } = await get(`/api/benchmark/history?range=1m${kind}`);
      return [round(b.period.yoursPct), b.sincePurchase.yourValue, b.sincePurchase.yourReceived, round(points.at(-1).yoursPct), b.period.indexPct];
    };
    const [s, f, all] = [await vs('&kind=stocks'), await vs('&kind=funds'), await vs('')];
    assert.deepEqual(s.slice(0, 3), [round((1200 / 1460 - 1) * 100), 1200, 1100]);
    assert.deepEqual(f.slice(0, 3), [50, 900, 400]);
    assert.deepEqual(all.slice(1, 3), [2100, 1500]);
    assert.equal(f[3], 50, 'the fund went from 60 to 90');
    assert.ok(s[3] < 0);
    assert.deepEqual([s[4], f[4]], [all[4], all[4]], 'the same Nifty 50 on every side');

    for (const path of ['portfolio/history?range=1m&', 'benchmark?', 'benchmark/history?', 'allocation?']) {
      assert.equal((await u.call('GET', `/api/${path}kind=bonds`)).status, 400, path);
    }
  } finally {
    await t.close();
  }
});

test('stocks alone are split by sector and funds alone by category, with targets kept for both together', async () => {
  const { t, u, get } = await holdingBoth();
  try {
    await u.call('POST', '/api/holdings', { symbol: GOLD, quantity: 10, invested: 500, purchaseDate: d(-8) });
    await t.anon('GET', '/api/cron/poll', { headers: { authorization: 'Bearer test-cron-secret-value' } });
    await u.call('PUT', '/api/allocation/targets', { targets: [{ sector: 'Technology', pct: 40 }, { sector: 'Mutual funds', pct: 60 }] });
    const split = (a) => a.sectors.map((s) => [s.sector, round(s.weightPct), s.stocks]);

    const both = await get('/api/allocation');
    assert.deepEqual(split(both), [['Mutual funds', 52, [FLEXI, GOLD]], ['Technology', 40, ['AAA.NS']], ['Energy', 8, ['BBB.NS']]]);
    assert.equal(both.targets.length, 2);
    assert.equal(both.rebalance.complete, true);

    const stocks = await get('/api/allocation?kind=stocks');
    assert.deepEqual(split(stocks), [['Technology', 83.33, ['AAA.NS']], ['Energy', 16.67, ['BBB.NS']]]);
    const funds = await get('/api/allocation?kind=funds');
    assert.deepEqual(split(funds), [['Flexi Cap', 69.23, [FLEXI]], ['Gold and silver', 30.77, [GOLD]]]);
    assert.deepEqual(funds.top.map((x) => x.name), [NAMES[FLEXI], NAMES[GOLD]]);
    for (const a of [stocks, funds]) assert.deepEqual([a.targets, a.rebalance], [undefined, undefined], 'targets are shares of everything held');
  } finally {
    await t.close();
  }
});

test('the list of portfolios says how many stocks and how many mutual funds each holds', async () => {
  const { t, u, get } = await holdingBoth();
  try {
    const family = (await u.call('POST', '/api/portfolios', { name: 'Family' })).body.id;
    await u.call('POST', '/api/holdings', { symbol: FLEXI, quantity: 1, invested: 50, portfolioId: family });
    await u.call('POST', '/api/portfolios', { name: 'Empty' });
    const counts = (await get('/api/portfolios')).map((p) => [p.name, p.stocks, p.funds, p.holdings]);
    assert.deepEqual(counts, [['Main', 2, 1, 3], ['Family', 0, 1, 1], ['Empty', 0, 0, 0]]);
  } finally {
    await t.close();
  }
});

test('a fund is grouped by what it invests in', () => {
  const g = (category, name = 'Some Fund - Direct Plan - Growth') => fundGroup({ name, category });
  assert.equal(g('Equity Scheme - Large & Mid Cap Fund'), 'Large & Mid Cap');
  assert.equal(g('Equity Scheme - Sectoral/ Thematic'), 'Sectoral/Thematic');
  assert.equal(g('Equity Scheme - ELSS'), 'ELSS (tax saver)');
  assert.equal(g('Other Scheme - Index Funds'), 'Index funds');
  assert.equal(g('Hybrid Scheme - Dynamic Asset Allocation or Balanced Advantage'), 'Dynamic Asset Allocation or Balanced Advantage');
  assert.equal(g('Other Scheme - FoF Domestic'), 'Funds of funds');
  assert.equal(g('Other Scheme - FoF Domestic', 'Some Silver ETF FOF - Direct Plan'), 'Gold and silver');
  assert.equal(g(null, 'SOME GOLD FUND'), 'Gold and silver', 'known from the name alone');
  assert.equal(g(null), null);
});
