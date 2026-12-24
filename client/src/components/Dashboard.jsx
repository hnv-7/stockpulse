import { useEffect, useMemo, useState } from 'react';
import { useSort, SortTh } from '../sort.jsx';
import {
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api } from '../api.js';
import { readPref, writePref } from '../prefs.js';
import { money, compactMoney, price, pct, signedMoney, tone, shortDate, timeAgo, PERIOD_LABEL, PERIOD_VS } from '../format.js';
import { isFund, labelOf, shortNames } from './holdings/shared.js';

const GREEN = 'var(--chart-green)';
const RED = 'var(--chart-red)';
const BLUE = 'var(--chart-blue)';

/** What the dashboard can be about, and how each is worded: stocks (with ETFs), mutual funds, or both together. */
const SIDES = {
  stocks: { title: 'My Stocks', one: 'stock', many: 'stocks', whole: 'your stocks', price: 'price' },
  funds: { title: 'My MFs', one: 'fund', many: 'funds', whole: 'your funds', price: 'NAV' },
  both: { title: 'Both together', one: 'holding', many: 'holdings', whole: 'your portfolio', price: 'price' },
};
const capital = (s) => s[0].toUpperCase() + s.slice(1);

/**
 * Loads a card's data for one side, and again when the side or `deps` change. load(kind) asks the API, where kind is
 * left out for both together. Until the new answer is in, the card keeps the last one, dimmed (`busy`), so the page
 * holds its shape; `about` is the side it is for, so a card's words always match its figures. An answer overtaken by a
 * later choice is dropped.
 */
function useSideData(load, side, deps, fallback = null) {
  const [shown, setShown] = useState({ data: null, about: side });
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    let latest = true;
    const show = (data) => {
      if (!latest) return;
      setShown({ data, about: side });
      setBusy(false);
    };
    setBusy(true);
    load(side === 'both' ? undefined : side).then(show, () => show(fallback));
    return () => { latest = false; };
  }, [side, ...deps]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...shown, busy };
}

function PortfolioChart({ side }) {
  const [range, setRange] = useState('3m');
  const { data, about, busy } = useSideData((kind) => api.portfolioHistory(range, kind), side, [range], []);
  const { whole } = SIDES[about];
  if (!data) return null;

  return (
    <section className={busy ? 'card busy' : 'card'} aria-busy={busy}>
      <div className="card-head">
        <h2>Value of {whole} over time</h2>
        <div className="seg">
          {['1m', '3m', '6m', '1y'].map((r) => (
            <button key={r} className={range === r ? 'on' : ''} aria-pressed={range === r} onClick={() => setRange(r)}>{r.toUpperCase()}</button>
          ))}
        </div>
      </div>
      {data.length < 2 ? (
        <p className="muted">Not enough history yet.</p>
      ) : (
        <div role="img" aria-label={`Value of ${whole} from ${money(data[0].value)} on ${shortDate(data[0].date)} to ${money(data[data.length - 1].value)} on ${shortDate(data[data.length - 1].date)}. You invested ${money(data[data.length - 1].invested)}.`}>
        <ResponsiveContainer width="100%" height={260}>
          <ComposedChart data={data} margin={{ left: 8, right: 8, top: 8 }}>
            <CartesianGrid stroke="var(--grid)" vertical={false} />
            <XAxis dataKey="date" tickFormatter={shortDate} minTickGap={40} fontSize={12} />
            <YAxis domain={['auto', 'auto']} tickFormatter={compactMoney} width={64} fontSize={12} />
            <Tooltip formatter={(v, n) => [money(v), n === 'value' ? 'Value' : 'Invested']} labelFormatter={shortDate} />
            <Area type="monotone" dataKey="value" stroke={BLUE} fill="var(--chart-area)" strokeWidth={2} />
            <Line type="stepAfter" dataKey="invested" stroke="var(--ref)" strokeDasharray="4 4" dot={false} />
          </ComposedChart>
        </ResponsiveContainer>
        </div>
      )}
      {data.length >= 2 && (
        <p className="muted small">What you held on each day: purchases count from the day you bought them, and anything you sold counts until the day you sold it.</p>
      )}
    </section>
  );
}

const ORANGE = 'var(--chart-orange)';
const RANGE_LABEL = { '1m': '1 month', '3m': '3 months', '6m': '6 months', '1y': '1 year' };

/** "1.25 points ahead of Nifty 50" for a difference in percentage points. */
function versus(gap, name) {
  if (gap == null) return '';
  if (Math.abs(gap) < 0.005) return `Level with ${name}`;
  return `${Math.abs(gap).toFixed(2)} points ${gap > 0 ? 'ahead of' : 'behind'} ${name}`;
}

/**
 * "₹X now, against ₹Y …", counting money taken out in sales on both sides when there were any: each purchase you sold
 * is matched by Nifty 50 bought and sold on the same days.
 */
function SinceBoughtText({ sp, name, partial }) {
  const yours = sp.yourValue + (sp.yourReceived ?? 0);
  const theirs = sp.indexValue + (sp.indexReceived ?? 0);
  const gap = yours - theirs;
  return (
    <p className="small">
      {sp.yourReceived > 0 ? (
        <>
          {money(yours)} in all ({money(sp.yourValue)} still held and {money(sp.yourReceived)} taken out in sales), against{' '}
          {money(theirs)} if each of your purchases had been {name}, held for the same days.{' '}
        </>
      ) : (
        <>{money(sp.yourValue)} now, against {money(sp.indexValue)} if the same {money(sp.invested)} had gone into {name} on the days you bought.{' '}</>
      )}
      <strong className={tone(gap)}>{money(Math.abs(gap))} {gap >= 0 ? 'ahead' : 'behind'}</strong>
      {partial && <span className="muted"> Covers {partial}: the ones with every purchase dated.</span>}
    </p>
  );
}

/** One side against Nifty 50: this period, since you bought (same money, same days), and over time. */
function BenchmarkCard({ period, side }) {
  const [range, setRange] = useState('3m');
  const { data: summary, about, busy } = useSideData((kind) => api.benchmark(period, kind), side, [period], { available: false, name: 'Nifty 50' });
  const { data: hist, about: histAbout, busy: histBusy } = useSideData((kind) => api.benchmarkHistory(range, kind), side, [range], { points: [] });

  if (!summary) return null;
  const { name } = summary;
  const { whole } = SIDES[about];
  const charted = SIDES[histAbout].whole;
  if (!summary.available) {
    return (
      <section className="card">
        <h2>Compared with {name}</h2>
        <p className="muted">{name} prices aren't available right now. They'll appear after the next price refresh.</p>
      </section>
    );
  }

  const p = summary.period;
  const sp = summary.sincePurchase;
  const points = hist?.points ?? [];
  const last = points[points.length - 1];
  // e.g. "3 of 4 holdings and 2 of 3 sales", naming only what is partly covered.
  const partial = sp?.coverage && [
    sp.coverage.holdings < sp.coverage.of && `${sp.coverage.holdings} of ${sp.coverage.of} holdings`,
    sp.coverage.sales < sp.coverage.salesOf && `${sp.coverage.sales} of ${sp.coverage.salesOf} sales`,
  ].filter(Boolean).join(' and ');
  return (
    <section className="card">
      <div className="card-head">
        <h2>Compared with {name}</h2>
      </div>
      <div className={busy ? 'bench-grid busy' : 'bench-grid'} aria-busy={busy}>
        <div className="bench-block">
          <h3>{PERIOD_LABEL[period]}</h3>
          <div className="bench-row"><span>{capital(whole)}</span><strong className={tone(p.yoursPct)}>{pct(p.yoursPct)}</strong></div>
          <div className="bench-row"><span>{name}</span><strong className={tone(p.indexPct)}>{pct(p.indexPct)}</strong></div>
          <p className={`small ${p.yoursPct != null && p.indexPct != null ? tone(p.yoursPct - p.indexPct) : ''}`}>
            {versus(p.yoursPct != null && p.indexPct != null ? p.yoursPct - p.indexPct : null, name)}
          </p>
        </div>
        <div className="bench-block">
          <h3>Since you bought</h3>
          {sp ? (
            <>
              <div className="bench-row"><span>Your XIRR</span><strong className={tone(sp.yourXirrPct)}>{pct(sp.yourXirrPct)}</strong></div>
              <div className="bench-row"><span>{name}, same days</span><strong className={tone(sp.indexXirrPct)}>{pct(sp.indexXirrPct)}</strong></div>
              <SinceBoughtText sp={sp} name={name} partial={partial} />
            </>
          ) : (
            <p className="muted small">Add purchase dates to your holdings to compare them with {name} bought on the same days.</p>
          )}
        </div>
      </div>

      <div className="card-head bench-chart-head">
        <h3>{capital(charted)} vs {name}</h3>
        <div className="seg">
          {['1m', '3m', '6m', '1y'].map((r) => (
            <button key={r} className={range === r ? 'on' : ''} aria-pressed={range === r} onClick={() => setRange(r)}>{r.toUpperCase()}</button>
          ))}
        </div>
      </div>
      {points.length < 2 ? (
        <p className="muted">{histBusy ? 'Loading…' : 'Not enough history yet.'}</p>
      ) : (
        <div className={histBusy ? 'busy' : undefined} aria-busy={histBusy}>
          <p className="small">
            Over {RANGE_LABEL[range]}: <span className="bench-key" style={{ background: BLUE }} /> {charted}{' '}
            <strong className={tone(last.yoursPct)}>{pct(last.yoursPct)}</strong>,{' '}
            <span className="bench-key" style={{ background: ORANGE }} /> {name} <strong className={tone(last.indexPct)}>{pct(last.indexPct)}</strong>.
          </p>
          <div role="img" aria-label={`Over ${RANGE_LABEL[range]}, ${charted} ${pct(last.yoursPct)} and ${name} ${pct(last.indexPct)}.`}>
            <ResponsiveContainer width="100%" height={240}>
              <LineChart data={points} margin={{ left: 8, right: 8, top: 8 }}>
                <CartesianGrid stroke="var(--grid)" vertical={false} />
                <XAxis dataKey="date" tickFormatter={shortDate} minTickGap={40} fontSize={12} />
                <YAxis domain={['auto', 'auto']} width={56} fontSize={12} tickFormatter={(v) => `${v > 0 ? '+' : ''}${Math.round(v)}%`} />
                <ReferenceLine y={0} stroke="var(--zero)" />
                <Tooltip formatter={(v, n) => [pct(v), n === 'yoursPct' ? capital(charted) : name]} labelFormatter={shortDate} />
                <Line type="monotone" dataKey="yoursPct" stroke={BLUE} strokeWidth={2} dot={false} />
                <Line type="monotone" dataKey="indexPct" stroke={ORANGE} strokeWidth={2} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}
      <p className="muted small">
        Your line counts only what you held through each day, so buying and selling don't show up as gains or losses.{' '}
        {histAbout === 'funds'
          ? `A growth fund's NAV includes the dividends its shares pay it; the ${name} figures don't include any.`
          : "Dividends aren't included on either side."}
      </p>
    </section>
  );
}

const ticker = (symbol) => symbol.replace(/\.(NS|BO)$/, '');
const exDay = (d) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

const UNKNOWN_SECTOR = 'Sector not known';
/** Yahoo's sectors, plus the groups funds and ETFs go in, so a target can be set before you hold anything there. */
const SECTOR_CHOICES = [
  'Financial Services', 'Technology', 'Consumer Cyclical', 'Consumer Defensive', 'Healthcare', 'Industrials', 'Energy',
  'Basic Materials', 'Communication Services', 'Utilities', 'Real Estate', 'Mutual funds', 'ETFs',
];

/**
 * New money split between the sectors furthest below target, so they move towards it without selling anything.
 * Returns [{sector, amount}].
 */
function splitNewMoney(rows, amount) {
  const total = rows.reduce((s, r) => s + r.value, 0) + amount;
  const short = rows.map((r) => ({ sector: r.sector, gap: Math.max((r.targetPct / 100) * total - r.value, 0), targetPct: r.targetPct }));
  const gaps = short.reduce((s, r) => s + r.gap, 0);
  if (gaps <= 0) {
    const pcts = short.reduce((s, r) => s + r.targetPct, 0) || 1;
    return short.map((r) => ({ sector: r.sector, amount: (amount * r.targetPct) / pcts })).filter((r) => r.amount > 0.5);
  }
  return short.map((r) => ({ sector: r.sector, amount: (amount * r.gap) / gaps })).filter((r) => r.amount > 0.5);
}

function TargetEditor({ sectors, targets, onSaved, onCancel }) {
  const names = [...new Set([...sectors.map((s) => s.sector ?? UNKNOWN_SECTOR), ...targets.map((t) => t.sector), ...SECTOR_CHOICES])];
  const [values, setValues] = useState(() => Object.fromEntries(targets.map((t) => [t.sector, String(t.pct)])));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const total = names.reduce((s, n) => s + (Number(values[n]) || 0), 0);
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const list = names.filter((n) => Number(values[n]) > 0).map((n) => ({ sector: n, pct: Number(values[n]) }));
      await api.setTargets(list);
      onSaved();
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };
  // Fill in today's weights as a starting point.
  const useCurrent = () =>
    setValues(Object.fromEntries(sectors.map((s) => [s.sector ?? UNKNOWN_SECTOR, String(Math.round(s.weightPct))])));
  return (
    <div className="review">
      <h3>Target share of your portfolio per sector</h3>
      <div className="target-grid">
        {names.map((n) => (
          <label key={n}>
            <span>{n}</span>
            <span className="with-unit">
              <input type="number" min="0" max="100" step="any" value={values[n] ?? ''} onChange={(e) => setValues({ ...values, [n]: e.target.value })} aria-label={`Target for ${n}`} />
              %
            </span>
          </label>
        ))}
      </div>
      <p className={`small ${Math.abs(total - 100) < 0.01 ? 'pos' : total > 100 ? 'neg' : 'muted'}`}>
        Total {Number(total.toFixed(2))}%{Math.abs(total - 100) < 0.01 ? '' : total > 100 ? ': more than 100%' : `: ${Number((100 - total).toFixed(2))}% still to assign`}
      </p>
      {error && <div className="error" role="alert">{error}</div>}
      <div className="actions">
        <button className="primary" onClick={save} disabled={busy || total > 100.0001}>Save targets</button>
        <button onClick={useCurrent} disabled={busy}>Start from today's weights</button>
        <button onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </div>
  );
}

function Rebalance({ plan }) {
  const [amount, setAmount] = useState('');
  if (!plan.complete) {
    return <p className="muted small">Your targets add up to {Number(plan.targetTotal.toFixed(2))}%. Set them to 100% to see how to rebalance.</p>;
  }
  const extra = Number(amount) > 0 ? splitNewMoney(plan.rows, Number(amount)) : null;
  const near = (r) => Math.abs(r.driftPct) < 2;
  return (
    <>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Sector</th><th className="r">Now</th><th className="r">Target</th><th className="r">To get there</th></tr></thead>
          <tbody>
            {plan.rows.map((r) => (
              <tr key={r.sector}>
                <td>{r.sector}</td>
                <td className="r">{r.weightPct.toFixed(1)}%<div className="muted small">{money(r.value)}</div></td>
                <td className="r">{r.targetPct ? `${r.targetPct}%` : '—'}</td>
                <td className={`r ${near(r) ? 'muted' : r.amount > 0 ? 'pos' : 'neg'}`}>
                  {near(r) ? 'On target' : `${r.amount > 0 ? 'Buy' : 'Sell'} ${money(Math.abs(r.amount))}`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="row new-money">
        <label className="field">
          <span className="muted small">Investing new money? Amount (₹)</span>
          <input type="number" min="0" step="any" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="e.g. 50000" />
        </label>
        {extra && (
          <p className="small">
            Put it into the sectors furthest below target, without selling: {extra.map((e) => `${e.sector} ${money(e.amount)}`).join(', ')}.
          </p>
        )}
      </div>
      <p className="muted small">Within 2 points of target counts as on target. Selling can mean capital gains tax; check the Capital gains tab first.</p>
    </>
  );
}

/**
 * How one side splits (stocks by sector, funds by category) and how much sits in its largest holdings. Target shares and
 * how to get to them cover everything held, so they come with both together, or with stocks when that is all there is
 * (`everything`). onTargets goes to both together.
 */
function AllocationCard({ side, everything, nameOf, onTargets }) {
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(0); // goes up with each save, to load the new targets
  const whole = everything && side !== 'funds';
  const { data, about, busy } = useSideData((kind) => api.allocation(whole ? undefined : kind), side, [whole, saved]);
  if (!data || !data.sectors.length) return null;
  const words = SIDES[about];
  const unknown = about === 'funds' ? 'Category not known' : UNKNOWN_SECTOR;
  const [largest] = data.top;
  const target = new Map((data.targets ?? []).map((t) => [t.sector, t.pct]));
  return (
    <section className={busy ? 'card busy' : 'card'} aria-busy={busy}>
      <div className="card-head">
        <h2>Where your money is</h2>
        {data.targets && !editing && <button onClick={() => setEditing(true)}>{data.targets.length ? 'Edit targets' : 'Set targets'}</button>}
      </div>
      <ul className="alloc">
        {data.sectors.map((s) => {
          const t = target.get(s.sector ?? UNKNOWN_SECTOR);
          return (
            <li key={s.sector ?? 'unknown'}>
              <div className="alloc-head">
                <span className={s.sector ? '' : 'muted'}>{s.sector ?? unknown}</span>
                <strong>{s.weightPct.toFixed(1)}%{t != null && <span className="muted small"> / target {t}%</span>}</strong>
              </div>
              <div className="alloc-bar" aria-hidden="true">
                <span style={{ width: `${s.weightPct}%` }} />
                {t != null && <i className="alloc-target" style={{ left: `${Math.min(t, 100)}%` }} />}
              </div>
              <div className="muted small">{money(s.value)} · {s.stocks.map(nameOf).join(', ')}</div>
            </li>
          );
        })}
      </ul>
      <p className="small">
        Your largest {words.one}, {nameOf(largest.symbol)}, is {largest.weightPct.toFixed(1)}% of {words.whole}
        {data.top.length > 1 && <>; your top {data.top.length} ({data.top.map((t) => nameOf(t.symbol)).join(', ')}) are {data.topPct.toFixed(1)}%</>}.
      </p>
      {about === 'stocks' && !data.targets && (
        <p className="muted small">
          Target shares and rebalancing cover stocks and MFs together. <button className="link" onClick={onTargets}>See them for both</button>
        </p>
      )}
      {data.targets && editing && (
        <TargetEditor
          sectors={data.sectors}
          targets={data.targets}
          onSaved={() => { setEditing(false); setSaved(saved + 1); }}
          onCancel={() => setEditing(false)}
        />
      )}
      {!editing && data.rebalance && (
        <>
          <h3>Rebalancing</h3>
          <Rebalance plan={data.rebalance} />
        </>
      )}
    </section>
  );
}

const eventDay = (d) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });

/** Results and ex-dividend dates in the next few weeks, for stocks you hold or watch. */
function ComingUpCard({ hidden }) {
  const [data, setData] = useState(null);
  useEffect(() => {
    api.events().then(setData).catch(() => setData(null));
  }, []);
  if (!data) return null;
  return (
    <section className="card" hidden={hidden}>
      <h2>Coming up</h2>
      {data.items.length === 0 ? (
        <p className="muted small">
          {data.pending > 0 ? 'Looking up results and dividend dates for your stocks…' : `No results or ex-dividend dates known for the next ${data.days ?? 60} days.`}
        </p>
      ) : (
        <ul className="div-list">
          {data.items.map((e) => (
            <li key={`${e.symbol}-${e.type}`}>
              <span>
                <strong>{ticker(e.symbol)}</strong>{' '}
                {e.type === 'results' ? 'quarterly results' : 'goes ex-dividend'}
                {e.estimate && <span className="muted small"> (expected)</span>}
                {!e.held && e.watching && <span className="mk-tag">watching</span>}
              </span>
              <span className="nowrap">{eventDay(e.date)}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="muted small">
        From Yahoo Finance; results dates marked expected may move. To get a dividend you must hold the shares before the ex-dividend date.
      </p>
    </section>
  );
}

/** Dividends received, by stock and most recent first. */
function DividendsCard({ hidden }) {
  const [data, setData] = useState(null);
  const [all, setAll] = useState(false);
  useEffect(() => {
    api.dividends().then(setData).catch(() => setData(null));
  }, []);
  if (!data) return null;
  if (!data.payments.length) {
    return (
      <section className="card" hidden={hidden}>
        <h2>Dividends</h2>
        <p className="muted">
          {data.pending > 0 ? 'Looking up dividends for your stocks…' : 'No dividends since you bought your stocks.'}
        </p>
      </section>
    );
  }
  const shown = all ? data.payments : data.payments.slice(0, 5);
  return (
    <section className="card" hidden={hidden}>
      <div className="card-head">
        <h2>Dividends</h2>
        <div className="sell-total">
          <span className="muted small">Last 12 months</span>
          <strong className="pos">{money(data.last12m)}</strong>
        </div>
      </div>
      <p className="muted small">
        {money(data.total)} received since you bought, before any tax deducted. Worked out from the shares you held going into each
        ex-dividend date. Not included in XIRR or the Nifty 50 comparison, which are price-only.
      </p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr><th>Stock</th><th className="r">Last 12 months</th><th className="r">Since you bought</th><th className="r">Yield on cost</th></tr>
          </thead>
          <tbody>
            {data.byStock.map((s) => (
              <tr key={s.symbol}>
                <td><strong>{s.symbol}</strong><div className="muted small">{s.held ? s.name : `${s.name} · sold`}</div></td>
                <td className="r">{money(s.last12m)}</td>
                <td className="r">{money(s.total)}</td>
                <td className="r" title="Last 12 months' dividends per share, on the shares you hold now, against what they cost">{s.yieldOnCostPct == null ? '—' : `${s.yieldOnCostPct.toFixed(2)}%`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3 className="div-recent">Payments</h3>
      <ul className="div-list">
        {shown.map((p) => (
          <li key={`${p.symbol}-${p.exDate}`}>
            <span><strong>{ticker(p.symbol)}</strong> <span className="muted small">ex-date {exDay(p.exDate)} · {Number(p.shares.toFixed(4))} × {price(p.perShare)}</span></span>
            <strong>{money(p.amount)}</strong>
          </li>
        ))}
      </ul>
      {data.payments.length > 5 && (
        <button className="link" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${data.payments.length} payments`}</button>
      )}
    </section>
  );
}

function ContributionChart({ rows, period, side, nameOf }) {
  const { one, whole } = SIDES[side];
  const data = rows
    .filter((r) => r.periodChangeValue != null)
    .map((r) => ({ symbol: r.symbol, name: nameOf(r.symbol), change: Math.round(r.periodChangeValue) }))
    .sort((a, b) => a.change - b.change);
  if (!data.length) return null;
  return (
    <section className="card">
      <h2>What moved {whole} — {PERIOD_LABEL[period].toLowerCase()}</h2>
      <p className="muted">Rupee change in each {one}'s value vs {PERIOD_VS[period]}. Red bars are pulling you down.</p>
      <div role="img" aria-label={`Change in value by ${one}, ${PERIOD_LABEL[period].toLowerCase()}: ${[...data].reverse().map((d) => `${d.name} ${signedMoney(d.change)}`).join(', ')}.`}>
      <ResponsiveContainer width="100%" height={Math.max(160, data.length * 34)}>
        <BarChart data={data} layout="vertical" margin={{ left: 16, right: 24 }}>
          <CartesianGrid stroke="var(--grid)" horizontal={false} />
          <XAxis type="number" tickFormatter={(v) => signedMoney(v)} fontSize={12} />
          {/* Funds go by name, which takes more room than a ticker. */}
          <YAxis type="category" dataKey="name" width={side === 'stocks' ? 90 : 132} fontSize={12} interval={0} />
          <Tooltip formatter={(v) => [signedMoney(v), 'Change']} itemStyle={{ color: 'var(--text)' }} />
          <ReferenceLine x={0} stroke="var(--zero)" />
          <Bar dataKey="change" radius={2}>
            {data.map((d) => (
              <Cell key={d.symbol} fill={d.change < 0 ? RED : GREEN} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
      </div>
    </section>
  );
}

function StockDetail({ row, period, onClose }) {
  const fund = isFund(row.symbol);
  const [chosen, setRange] = useState('3m');
  const range = fund && chosen === '1d' ? '3m' : chosen; // a fund has one price a day, its NAV
  const [hist, setHist] = useState(null);
  useEffect(() => {
    api.stockHistory(row.symbol, range).then(setHist).catch(() => setHist({ points: [] }));
  }, [row.symbol, range]);

  const intraday = range === '1d';
  const points = hist?.points ?? [];
  return (
    <section className="card">
      <div className="card-head">
        <h2>{fund ? row.name : <>{row.symbol} <span className="muted">{row.name}</span></>}</h2>
        <div className="seg">
          {(fund ? ['1m', '3m', '6m', '1y'] : ['1d', '1m', '3m', '6m', '1y']).map((r) => (
            <button key={r} className={range === r ? 'on' : ''} aria-pressed={range === r} onClick={() => setRange(r)}>
              {r === '1d' ? 'Intraday' : r.toUpperCase()}
            </button>
          ))}
          <button onClick={onClose}>Close</button>
        </div>
      </div>
      <p className="muted">
        Your average cost is {price(row.avgCost)} (dashed line). {PERIOD_LABEL[period]}: {pct(row.periodChangePct)} vs {PERIOD_VS[period]}.
      </p>
      {points.length < 2 ? (
        <p className="muted">{intraday ? 'Intraday points build up from the price refreshes at about 9:30, 12:30 and 15:30 IST.' : 'Not enough history yet.'}</p>
      ) : (
        <div role="img" aria-label={`${labelOf(row)} ${fund ? 'NAV' : 'price'} from ${price(points[0].price)} to ${price(points[points.length - 1].price)}. Your average cost is ${price(row.avgCost)}.`}>
        <ResponsiveContainer width="100%" height={240}>
          <LineChart data={points} margin={{ left: 8, right: 8, top: 8 }}>
            <CartesianGrid stroke="var(--grid)" vertical={false} />
            <XAxis
              dataKey={intraday ? 'ts' : 'date'}
              tickFormatter={(v) => (intraday ? new Date(v).toLocaleString('en-IN', { day: 'numeric', hour: '2-digit', minute: '2-digit' }) : shortDate(v))}
              minTickGap={40}
              fontSize={12}
            />
            <YAxis domain={['auto', 'auto']} width={64} fontSize={12} tickFormatter={(v) => (v < 100 ? price(v) : `₹${Math.round(v)}`)} />
            <Tooltip formatter={(v) => [price(v), fund ? 'NAV' : 'Price']} labelFormatter={(v) => (intraday ? new Date(v).toLocaleString('en-IN') : shortDate(v))} />
            {hist?.avgCost && <ReferenceLine y={hist.avgCost} stroke="var(--ref)" strokeDasharray="4 4" />}
            <Line type="monotone" dataKey="price" stroke={BLUE} strokeWidth={2} dot={false} />
          </LineChart>
        </ResponsiveContainer>
        </div>
      )}
    </section>
  );
}

function Insights({ report, period, side, nameOf, onPick }) {
  const { draggers, dips, laggards } = report;
  const { one, whole, price: priceWord } = SIDES[side];
  const label = PERIOD_LABEL[period].toLowerCase();
  const List = ({ items, render, empty }) =>
    items.length ? (
      <ul className="insight-list">
        {items.slice(0, 5).map((r) => (
          <li key={r.symbol} className={isFund(r.symbol) ? 'long' : undefined}>
            <button className="link" onClick={() => onPick(r.symbol)}>{nameOf(r.symbol)}</button>
            <span>{render(r)}</span>
          </li>
        ))}
      </ul>
    ) : (
      <p className="muted">{empty}</p>
    );

  return (
    <div className="grid3">
      <section className="card">
        <h3>Dragging you down <span className="muted">({label})</span></h3>
        <List
          items={draggers}
          empty={`No ${one} lost value in this period.`}
          render={(r) => <><span className="neg">{signedMoney(r.periodChangeValue)}</span> <span className="muted">({pct(r.periodChangePct)})</span></>}
        />
      </section>
      <section className="card">
        <h3>Buy-the-dip candidates</h3>
        <p className="muted small">Still in profit overall, but {priceWord} fell {label}.</p>
        <List
          items={dips}
          empty={`No profitable ${one} is down in this period.`}
          render={(r) => <><span className="neg">{pct(r.periodChangePct)}</span> <span className="muted">· {pct(r.fromHighPct)} from 52w high</span></>}
        />
      </section>
      <section className="card">
        <h3>Lagging the rest</h3>
        <p className="muted small">Lower return on cost than {whole} overall ({pct(report.totals.pnlPct)}).</p>
        <List
          items={laggards}
          empty={`Every ${one} is at or above your average return.`}
          render={(r) => <><span className={tone(r.pnlPct)}>{pct(r.pnlPct)}</span> <span className="muted">· {r.weightPct?.toFixed(1)}% of {whole}</span></>}
        />
      </section>
    </div>
  );
}

function xirrSub(c) {
  if (!c || (c.holdings === 0 && !c.sales)) return 'Add purchase dates to see this';
  const parts = [];
  if (c.of > 0) parts.push(c.holdings === c.of ? 'All holdings dated' : `${c.holdings} of ${c.of} holdings dated (${c.investedPct.toFixed(0)}% of invested)`);
  // Sales count as money taken out, so selling doesn't change the rate you earned.
  if (c.salesOf) parts.push(c.sales === c.salesOf ? `includes ${c.sales} ${c.sales === 1 ? 'sale' : 'sales'}` : `${c.sales} of ${c.salesOf} sales dated`);
  return parts.join(' · ');
}

/** One figure on a card: what it is, the amount, the same as a percentage, and a note under it. */
function Figure({ label, value, share, note, cls = '', main = false, title }) {
  return (
    <div className={main ? 'main' : undefined} title={title}>
      <dt>{label}</dt>
      <dd className={cls}>{value}{share && <span className="small"> ({share})</span>}</dd>
      {note && <dd className="note">{note}</dd>}
    </div>
  );
}

/**
 * The headline figures of one side. With onShow the card is also a switch: choosing it makes the rest of the page about
 * that side. `slim` puts it all on one line, for both together.
 */
function SideCard({ side, report, period, slim = false, shown = false, onShow }) {
  const { totals, realised, holdings } = report;
  const { title } = SIDES[side];
  const held = holdings.length > 0;
  const cover = totals.xirrCoverage;
  const allDated = cover.holdings === cover.of && cover.sales === cover.salesOf;
  const sold = `${realised.count} ${realised.count === 1 ? 'sale' : 'sales'} · ${money(realised.proceeds - realised.charges)} received`;
  return (
    <section className={['card side', slim && 'slim', onShow && 'pick', shown && 'on'].filter(Boolean).join(' ')} onClick={onShow}>
      <div className="side-head">
        <h2>{onShow ? <button type="button" aria-pressed={shown}>{title}</button> : title}</h2>
        {!slim && <span className="muted small">{held ? `${holdings.length} held` : 'None held now'}</span>}
        {onShow && <span className="side-hint" aria-hidden="true">{shown ? 'Shown below' : 'Show'}</span>}
      </div>
      <dl className="figures">
        {held && (
          <>
            <Figure main label="Current value" value={money(totals.value)} />
            <Figure label="Invested" value={money(totals.invested)} />
            <Figure label="Overall profit" value={signedMoney(totals.pnl)} share={pct(totals.pnlPct)} cls={tone(totals.pnl)} />
            <Figure label={PERIOD_LABEL[period]} value={signedMoney(totals.changeValue)} share={pct(totals.changePct)} cls={tone(totals.changeValue)} title={`vs ${PERIOD_VS[period]}`} />
          </>
        )}
        {(held || totals.xirrPct != null) && (
          <Figure label="XIRR (annualised)" value={pct(totals.xirrPct)} note={slim || allDated ? null : xirrSub(cover)} cls={tone(totals.xirrPct)} title={xirrSub(cover)} />
        )}
        {realised.count > 0 && (
          <Figure label="Profit booked (sold)" value={signedMoney(realised.realised)} note={slim ? null : sold} cls={tone(realised.realised)} title={sold} />
        )}
      </dl>
    </section>
  );
}

/** Every holding on one side, sortable by any column. */
function HoldingsList({ rows, side, period, nameOf, selected, onPick }) {
  const { one, many, price: priceWord } = SIDES[side];
  const named = useMemo(() => rows.map((r) => ({ ...r, label: labelOf(r) })), [rows]);
  // A fund's plan and option ("Direct Plan - Growth") go under its name, which leaves room for the figures.
  const planOf = (r) => r.name.slice(nameOf(r.symbol).length).replace(/^[\s–-]+/, '');
  const { sorted, sort, toggle } = useSort(named, { key: 'value', dir: 'desc' });
  return (
    <section className="card">
      <h2>All your {many} <span className="muted">({rows.length})</span></h2>
      <p className="muted small">
        Click a column heading to sort. XIRR is the yearly rate that turns what you paid into today's value, counted from the purchase date.
        Holdings without a purchase date are left out. For positions held under a year it is an extrapolated figure and can look extreme.
      </p>
      <div className="table-wrap">
        <table className="figures-table">
          <thead>
            <tr>
              <SortTh label={capital(one)} k="label" textual right={false} sort={sort} toggle={toggle} />
              <SortTh label={capital(priceWord)} k="price" sort={sort} toggle={toggle} />
              <SortTh label="Avg cost" k="avgCost" sort={sort} toggle={toggle} />
              <SortTh label="Value" k="value" sort={sort} toggle={toggle} />
              <SortTh label="Profit ₹" k="pnl" sort={sort} toggle={toggle} />
              <SortTh label="Profit %" k="pnlPct" sort={sort} toggle={toggle} />
              <SortTh label="XIRR" k="xirrPct" sort={sort} toggle={toggle} />
              <SortTh label={PERIOD_LABEL[period]} k="periodChangePct" sort={sort} toggle={toggle} />
              <SortTh label="From 52w high" k="fromHighPct" sort={sort} toggle={toggle} />
              <SortTh label="Weight" k="weightPct" sort={sort} toggle={toggle} />
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => (
              <tr key={r.symbol} className={selected === r.symbol ? 'sel' : ''} onClick={() => onPick(r.symbol)}>
                <td>
                  {isFund(r.symbol)
                    ? <><strong>{nameOf(r.symbol)}</strong><div className="muted small">{[planOf(r), r.symbol].filter(Boolean).join(' · ')}</div></>
                    : <><strong>{r.symbol}</strong><div className="muted small">{r.name}</div></>}
                </td>
                <td className="r">
                  {price(r.price)}
                  {r.stale && <div><span className="stale" title="This price is older than expected. The next refresh will update it.">Stale · {timeAgo(r.priceAsOf)}</span></div>}
                  {r.splitPending && <div><span className="stale" title="Confirm the split or bonus issue on the My Stocks tab">Split to confirm</span></div>}
                </td>
                <td className="r">{price(r.avgCost)}</td>
                <td className="r">{money(r.value)}</td>
                <td className={`r ${tone(r.pnl)}`}>{signedMoney(r.pnl)}</td>
                <td className={`r ${tone(r.pnlPct)}`}>{pct(r.pnlPct)}</td>
                <td className={`r ${tone(r.xirrPct)}`} title={r.purchaseDate ? `Held since ${r.purchaseDate} (${r.daysHeld} days)` : 'Add a purchase date to see XIRR'}>{pct(r.xirrPct)}</td>
                <td className={`r ${tone(r.periodChangePct)}`}>{pct(r.periodChangePct)}</td>
                <td className={`r ${tone(r.fromHighPct)}`}>{pct(r.fromHighPct)}</td>
                <td className="r">{r.weightPct == null ? '—' : `${r.weightPct.toFixed(1)}%`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/**
 * Stocks and mutual funds each have a card with their own figures, and the rest of the page is about one of them at a
 * time (or both together). report: the /report response, with `stocks` and `funds` reported on their own.
 */
export default function Dashboard({ report, period, setPeriod, goToStocks, goToFunds }) {
  const [selected, setSelected] = useState(null);
  const [chosen, setChosen] = useState(() => readPref('dashboard', 'stocks')); // remembered in this browser

  if (!report) return <p className="muted">Loading…</p>;
  if (!report.holdings.length) {
    return (
      <section className="card empty">
        <h2>Add your first stock or mutual fund</h2>
        <p>Enter each holding's quantity and the total amount you invested. Stock Beat tracks prices and builds your reports from there.</p>
        <button className="primary" onClick={goToStocks}>Add stocks</button>{' '}
        <button onClick={goToFunds}>Add mutual funds</button>
      </section>
    );
  }

  const reports = { stocks: report.stocks, funds: report.funds, both: report };
  // A kind that was held but is all sold keeps its card for the profit booked; there is nothing to show below it.
  const cards = ['stocks', 'funds'].filter((s) => reports[s].holdings.length > 0 || reports[s].realised.count > 0);
  const choice = cards.length > 1; // otherwise there is only one kind, and the page is about that
  const sides = [...cards.filter((s) => reports[s].holdings.length > 0), ...(choice ? ['both'] : [])];
  const side = sides.includes(chosen) ? chosen : sides[0];
  const show = (s) => { setChosen(s); writePref('dashboard', s); };
  const switchTo = (s) => (choice && sides.includes(s) ? () => show(s) : undefined);

  const { holdings } = reports[side];
  const nameOf = shortNames(report.holdings);
  const selectedRow = holdings.find((h) => h.symbol === selected);
  const pendingSplits = report.pendingSplits ?? [];

  return (
    <>
      {pendingSplits.length > 0 && (
        <div className="warn box split-notice" role="status">
          {pendingSplits.map((p) => p.symbol).join(', ')} had a split or bonus issue. Until you confirm{' '}
          {pendingSplits.length === 1 ? 'it' : 'them'}, your figures for {pendingSplits.length === 1 ? 'it are' : 'them are'} in the old shares.{' '}
          <button onClick={goToStocks}>Review on My Stocks</button>
        </div>
      )}
      <div className="sides">
        {cards.map((s) => (
          <SideCard key={s} side={s} report={reports[s]} period={period} shown={choice && side === s} onShow={switchTo(s)} />
        ))}
        {choice && <SideCard slim side="both" report={report} period={period} shown={side === 'both'} onShow={switchTo('both')} />}
      </div>

      <div className="period-bar">
        {choice && <h2>{SIDES[side].title}</h2>}
        <span>Report period</span>
        <div className="seg">
          {Object.entries(PERIOD_LABEL).map(([k, v]) => (
            <button key={k} className={period === k ? 'on' : ''} aria-pressed={period === k} onClick={() => setPeriod(k)}>{v}</button>
          ))}
        </div>
      </div>

      <Insights report={reports[side]} period={period} side={side} nameOf={nameOf} onPick={setSelected} />
      {/* Funds have no results dates or dividends of their own. Hidden rather than removed, so they are loaded only once. */}
      <ComingUpCard hidden={choice && side === 'funds'} />
      {selectedRow && <StockDetail row={selectedRow} period={period} onClose={() => setSelected(null)} />}
      <ContributionChart rows={holdings} period={period} side={side} nameOf={nameOf} />
      <PortfolioChart side={side} />
      <BenchmarkCard period={period} side={side} />
      <AllocationCard side={side} everything={!choice || side === 'both'} nameOf={nameOf} onTargets={() => show('both')} />
      <DividendsCard hidden={side === 'funds'} />
      <HoldingsList rows={holdings} side={side} period={period} nameOf={nameOf} selected={selected} onPick={setSelected} />
    </>
  );
}
