import { Children, cloneElement, useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { money, price } from '../format.js';
import { todayIST, niceDate, shares, plural } from './holdings/shared.js';

/** Opens Kite's sign-in page; Kite sends the browser back here with the result to review. */
export const KITE_LOGIN = '/api/kite/login';

const OUTCOME = {
  cancelled: 'Kite sign-in was cancelled, so nothing was synced.',
  expired: 'That Kite sign-in expired. Choose Sync Kite to try again.',
  failed: "Kite didn't answer properly, so nothing was synced. Try again in a few minutes.",
  unavailable: "Kite sync isn't available for this account.",
};

/** What /api/kite/callback put in the address (?kite=...), removed at once so a reload doesn't show it again. */
function takeOutcome() {
  const url = new URL(window.location.href);
  const outcome = url.searchParams.get('kite');
  if (outcome) {
    url.searchParams.delete('kite');
    window.history.replaceState(null, '', url);
  }
  return outcome;
}

const syncTime = (ts) => new Date(ts).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** Shown on My Stocks after a sync: what Kite has that the portfolio doesn't. Nothing is saved until the user says so. */
export default function KiteSync({ portfolios = [], onChanged }) {
  const [outcome] = useState(takeOutcome);
  const [review, setReview] = useState(null);
  const [message, setMessage] = useState(OUTCOME[outcome] ? { ok: false, text: OUTCOME[outcome] } : null);

  const load = useCallback(async () => setReview((await api.kite()).review), []);
  useEffect(() => { load().catch((e) => setMessage({ ok: false, text: e.message })); }, [load]);

  if (!review && !message) return null;
  return (
    <section className="card" aria-labelledby="kite-title">
      <h2 id="kite-title">Kite sync</h2>
      {message && <div className={message.ok ? 'notice' : 'error'} role="status">{message.text}</div>}
      {review && (
        // A new sync, or another portfolio, starts afresh; what was typed stays while rows are saved or left out.
        <Review
          key={`${review.takenAt}:${review.portfolioId}`}
          review={review}
          portfolios={portfolios}
          onMessage={setMessage}
          onReload={load}
          onClosed={() => setReview(null)}
          onChanged={onChanged}
        />
      )}
    </section>
  );
}

function Review({ review, portfolios, onMessage, onReload, onClosed, onChanged }) {
  const { items } = review;
  const of = (type, already = false) => items.filter((i) => i.type === type && !!i.already === already);
  const buys = of('buy');
  const sells = of('sell');
  const missing = of('missing');
  const extra = of('extra');
  const splits = of('split');
  const already = [...of('buy', true), ...of('sell', true)];

  // Only what the user changed is kept, by row; the rest follows the review.
  const [ticks, setTicks] = useState({});
  const [typed, setTyped] = useState({});
  const [busy, setBusy] = useState(false);

  // Purchases Kite is sure about start ticked. Sales and anything that needs checking wait for the user.
  const picked = (i) => ticks[i.id] ?? (i.type === 'buy' && i.suggested);
  const entry = (i) => {
    const t = { date: '', price: '', charges: '', quantity: String(i.quantity ?? ''), ...typed[i.id] };
    // Until an amount is typed, the estimate follows the quantity (part of the shares cost part of the money).
    const part = Number(t.quantity) > 0 && Number(t.quantity) <= i.quantity ? Number(t.quantity) / i.quantity : 1;
    return { invested: i.estimate != null ? String(Math.round(i.estimate * part * 100) / 100) : '', ...t };
  };
  const tickRow = (i, on) => setTicks((s) => ({ ...s, [i.id]: on }));
  const type = (i, field) => (e) => {
    const { value } = e.target;
    setTyped((s) => ({ ...s, [i.id]: { ...s[i.id], [field]: value } }));
    if (field !== 'charges') tickRow(i, true);
  };
  /** Saved rows start clean if they come back (e.g. the rest of the shares, bought on another day). */
  const forget = (rows) => {
    const ids = new Set(rows.map((i) => i.id));
    const without = (s) => Object.fromEntries(Object.entries(s).filter(([id]) => !ids.has(id)));
    setTicks(without);
    setTyped(without);
  };

  const complete = (i) => {
    const t = entry(i);
    if (i.type !== 'missing' && i.type !== 'extra') return true;
    const q = Number(t.quantity);
    return !!t.date && q > 0 && q <= i.quantity && Number(i.type === 'missing' ? t.invested : t.price) > 0;
  };
  const chosen = items.filter(picked);
  const unfinished = chosen.filter((i) => !complete(i));

  const act = async (fn) => {
    setBusy(true);
    onMessage(null);
    try {
      await fn();
    } catch (e) {
      onMessage({ ok: false, text: e.message });
      if (e.status === 409) await onReload().catch(() => {});
    } finally {
      setBusy(false);
    }
  };

  const save = () => act(async () => {
    const r = await api.kiteApply(review.takenAt, chosen.map((i) => {
      const t = entry(i);
      const charges = Number(t.charges) > 0 ? { charges: Number(t.charges) } : {};
      if (i.type === 'missing') return { id: i.id, quantity: Number(t.quantity), date: t.date, invested: Number(t.invested) };
      if (i.type === 'extra') return { id: i.id, quantity: Number(t.quantity), date: t.date, price: Number(t.price), ...charges };
      return { id: i.id, ...(i.type === 'sell' ? charges : {}) };
    }));
    const did = [r.bought && plural(r.bought, 'purchase added', 'purchases added'), r.sold && plural(r.sold, 'sale recorded', 'sales recorded')].filter(Boolean);
    const failed = r.errors.map((e) => (e.symbol ? `${e.symbol}: ${e.error}` : e.error));
    onMessage({
      ok: !failed.length,
      text: [did.length ? `${did.join(', ')}.` : 'Nothing was saved.', failed.length ? `Not saved: ${failed.join('; ')}.` : ''].filter(Boolean).join(' '),
    });
    const failedFor = new Set(r.errors.map((e) => e.symbol));
    await onReload();
    forget(chosen.filter((i) => !failedFor.has(i.symbol)));
    await onChanged();
  });
  const leaveOut = (list) => act(async () => {
    await api.kiteLeaveOut(review.takenAt, list.map((i) => i.symbol));
    await onReload();
    await onChanged();
  });
  const compareWith = (e) => act(async () => {
    await api.kiteSettings({ portfolioId: Number(e.target.value) });
    await onReload();
  });
  const close = () => act(async () => { await api.kiteDone(); onClosed(); });

  const tick = (i) => (
    <td><input type="checkbox" checked={picked(i)} onChange={(e) => tickRow(i, e.target.checked)} disabled={busy} aria-label={`Include ${i.symbol}, ${shares(i.quantity)} shares`} /></td>
  );
  const name = (i, note) => (
    <td><strong>{i.symbol}</strong><div className="muted small">{i.name}</div>{note && <div className="warn small">{note}</div>}</td>
  );
  const field = (i, key, label, props) => (
    <input {...props} value={entry(i)[key]} onChange={type(i, key)} disabled={busy} aria-label={`${label} for ${i.symbol}`} />
  );
  const number = { type: 'number', min: '0', step: 'any' };
  const charges = (i) => field(i, 'charges', 'Charges', { ...number, placeholder: 'optional' });

  const nothing = !buys.length && !sells.length && !missing.length && !extra.length && !splits.length;
  return (
    <div className="kite">
      <p className="muted">
        Kite as of {syncTime(review.takenAt)}. {nothing ? '' : 'Nothing is saved until you choose Save.'} Kite&rsquo;s list covers shares and ETFs, not mutual funds.
      </p>
      {portfolios.length > 1 && (
        <label className="picker small">
          Compare with{' '}
          <select value={review.portfolioId} onChange={compareWith} disabled={busy}>
            {portfolios.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
      )}
      {nothing && <div className="notice">Everything in Kite is already in Stock Beat.</div>}

      {buys.length > 0 && (
        <>
          <h3>Bought</h3>
          <Table head={['Stock', 'Qty', 'Price', 'Invested', 'Bought']}>
            {buys.map((i) => (
              <tr key={i.id}>
                {tick(i)}
                {name(i, i.unsure && 'You hold more of this here than in Kite, so this may already be entered under another date. Check before you tick it.')}
                <td className="r">{shares(i.quantity)}</td>
                <td className="r">{price(i.price)}</td>
                <td className="r">{price(i.value)}</td>
                <td className="r nowrap">{niceDate(i.date)}</td>
              </tr>
            ))}
          </Table>
        </>
      )}

      {sells.length > 0 && (
        <>
          <h3>Sold</h3>
          <p className="muted small">Tick a sale to record it. Your oldest purchases with Zerodha are sold first.</p>
          <Table head={['Stock', 'Qty', 'Price', 'Received', 'Charges (₹)', 'Sold']}>
            {sells.map((i) => (
              <tr key={i.id}>
                {tick(i)}
                {name(i)}
                <td className="r">{shares(i.quantity)}</td>
                <td className="r">{price(i.price)}</td>
                <td className="r">{price(i.value)}</td>
                <td className="r">{charges(i)}</td>
                <td className="r nowrap">{niceDate(i.date)}</td>
              </tr>
            ))}
          </Table>
        </>
      )}

      {missing.length > 0 && (
        <>
          <h3>In Kite but not here</h3>
          <p className="muted small">
            Bought on an earlier day, and Kite only says when for today&rsquo;s trades. Enter the date to add them. If you bought on several days,
            enter one purchase at a time. If they came from a split or bonus issue, don&rsquo;t add them here: that is confirmed separately on this tab.
          </p>
          <Table head={['Stock', 'Qty', 'Total paid (₹)', 'Bought', '']}>
            {missing.map((i) => (
              <tr key={i.id}>
                {tick(i)}
                {name(i)}
                <td className="r">{field(i, 'quantity', 'Quantity', { ...number, max: i.quantity })}<div className="muted small">of {shares(i.quantity)}</div></td>
                <td className="r">
                  {field(i, 'invested', 'Total paid', number)}
                  {i.estimate != null && <div className="muted small">all {shares(i.quantity)}: {money(i.estimate)}, going by Kite&rsquo;s average price</div>}
                </td>
                <td className="r">{field(i, 'date', 'Purchase date', { type: 'date', max: todayIST() })}</td>
                <td className="r"><button type="button" onClick={() => leaveOut([i])} disabled={busy}>Leave out</button></td>
              </tr>
            ))}
          </Table>
        </>
      )}

      {extra.length > 0 && (
        <>
          <h3>Here but not in Kite</h3>
          <p className="muted small">
            If you sold these on an earlier day, enter the sale. If they are with another broker, choose <em>Held elsewhere</em> and they won&rsquo;t be listed again.
          </p>
          <Table head={['Stock', 'Qty', 'Sale price (₹)', 'Charges (₹)', 'Sold', '']}>
            {extra.map((i) => (
              <tr key={i.id}>
                {tick(i)}
                {name(i)}
                <td className="r">{field(i, 'quantity', 'Quantity', { ...number, max: i.quantity })}<div className="muted small">of {shares(i.quantity)}</div></td>
                <td className="r">{field(i, 'price', 'Sale price', number)}</td>
                <td className="r">{charges(i)}</td>
                <td className="r">{field(i, 'date', 'Sale date', { type: 'date', max: todayIST() })}</td>
                <td className="r"><button type="button" className="nowrap" onClick={() => leaveOut([i])} disabled={busy}>Held elsewhere</button></td>
              </tr>
            ))}
          </Table>
          {extra.length > 1 && (
            <div className="actions"><button type="button" onClick={() => leaveOut(extra)} disabled={busy}>{extra.length === 2 ? 'Both' : `All ${extra.length}`} are held elsewhere</button></div>
          )}
        </>
      )}

      {splits.length > 0 && (
        <div className="warn box">
          {splits.map((i) => i.symbol).join(', ')}: confirm the split or bonus issue on this tab first, then sync again to compare quantities.
        </div>
      )}
      {review.unmatched.length > 0 && (
        <div className="warn box">
          Couldn&rsquo;t match {review.unmatched.join(', ')} to an NSE or BSE stock, so {review.unmatched.length === 1 ? 'it is' : 'they are'} not compared.
        </div>
      )}

      {already.length > 0 && (
        <details>
          <summary>{plural(already.length, 'trade is', 'trades are')} already in Stock Beat</summary>
          <p className="muted small">Worked out from your quantities. Tick one only if it is really missing.</p>
          <Table head={['Stock', 'Qty', 'Price', 'Total', 'Date']}>
            {already.map((i) => (
              <tr key={i.id}>
                {tick(i)}
                {name(i)}
                <td className="r">{i.type === 'sell' ? 'Sold ' : ''}{shares(i.quantity)}</td>
                <td className="r">{price(i.price)}</td>
                <td className="r">{price(i.value)}</td>
                <td className="r nowrap">{niceDate(i.date)}</td>
              </tr>
            ))}
          </Table>
        </details>
      )}

      {unfinished.length > 0 && <p className="warn small">Fill in the quantity, date and amount for {unfinished.map((i) => i.symbol).join(', ')}, or untick {unfinished.length === 1 ? 'it' : 'them'}.</p>}
      <div className="split-actions">
        {(chosen.length > 0 || !nothing) && (
          <button className="primary" onClick={save} disabled={busy || !chosen.length || unfinished.length > 0}>
            {busy ? 'Working…' : `Save ${plural(chosen.length, 'change', 'changes')}`}
          </button>
        )}
        <button onClick={close} disabled={busy}>{nothing ? 'Close' : 'Finish without the rest'}</button>
      </div>
    </div>
  );
}

/** Each cell carries its column's name, which narrow screens show beside it: there every row becomes a small block. */
function Table({ head, children }) {
  const rows = Children.map(children, (tr) =>
    cloneElement(tr, {}, Children.map(tr.props.children, (td, k) => cloneElement(td, k > 1 && head[k - 1] ? { 'data-label': head[k - 1] } : {}))),
  );
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th><span className="sr-only">Include</span></th>
            {head.map((h, k) => <th key={k} className={k ? 'r' : undefined}>{h}</th>)}
          </tr>
        </thead>
        <tbody>{rows}</tbody>
      </table>
    </div>
  );
}

/** On the Account tab: when Kite last synced, the after-close reminder, and forgetting the connection. */
export function KiteSettings({ telegramAvailable, telegramConnected }) {
  const [kite, setKite] = useState(null);
  const [message, setMessage] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.kite().then(setKite).catch((e) => setMessage({ ok: false, text: e.message })); }, []);

  const act = async (fn) => {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
    } catch (e) {
      setMessage({ ok: false, text: e.message });
    } finally {
      setBusy(false);
    }
  };
  const remind = (on) => act(async () => setKite(await api.kiteSettings({ remind: on })));
  const forget = () => {
    if (!window.confirm('Forget the Kite connection? Your stocks and sales stay as they are.')) return;
    act(async () => { await api.kiteForget(); setKite(await api.kite()); });
  };

  return (
    <div className="telegram">
      <h3>Kite (Zerodha)</h3>
      <p className="small">
        Sync Kite signs in to Kite, reads your holdings and the day&rsquo;s trades, and lets you review them before anything is saved. Stock Beat signs
        out of Kite straight after, and never places orders. Kite asks you to sign in for each sync.
      </p>
      {kite?.connected && (
        <>
          <p className="muted small">Last synced {syncTime(kite.syncedAt)}.</p>
          {telegramAvailable && (
            <label className="check">
              <input type="checkbox" checked={kite.remind && telegramConnected} disabled={busy || !telegramConnected} onChange={(e) => remind(e.target.checked)} />
              Remind me on Telegram after the market closes{telegramConnected ? '' : ' (connect Telegram first)'}
            </label>
          )}
        </>
      )}
      <div className="split-actions">
        <a className="button" href={KITE_LOGIN}>Sync Kite</a>
        {kite?.connected && <button className="danger" onClick={forget} disabled={busy}>Forget Kite</button>}
      </div>
      {message && <div className={message.ok ? 'notice' : 'error'} role="status">{message.text}</div>}
    </div>
  );
}
