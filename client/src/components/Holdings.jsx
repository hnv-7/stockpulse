import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import SplitReview from './SplitReview.jsx';
import KiteSync, { KITE_LOGIN } from './KiteSync.jsx';
import AddForm from './holdings/AddForm.jsx';
import HoldingsTable from './holdings/HoldingsTable.jsx';
import SetBrokers from './holdings/SetBrokers.jsx';
import ByBroker from './holdings/ByBroker.jsx';
import SalesHistory from './holdings/SalesHistory.jsx';
import { ImportExport, ImportReview } from './holdings/ImportExport.jsx';
import { isFund } from './holdings/shared.js';

const NO_BROKERS = { used: [], common: [], hints: {}, mixed: {} };

/** The My Stocks tab, or with `funds` the My MFs tab: the same page, each about its own kind of holding. */
export default function Holdings({ funds = false, kite = false, onChange, portfolios = [], scope = 'all' }) {
  const [holdings, setHoldings] = useState([]);
  const [rows, setRows] = useState(new Map());
  const [preview, setPreview] = useState(null); // an uploaded statement awaiting confirmation
  const [message, setMessage] = useState(null); // { ok, text }
  const [sellingId, setSellingId] = useState(null); // holding whose sell form is open
  const [sales, setSales] = useState(null);
  const [splits, setSplits] = useState([]); // splits / bonus issues waiting for the user to confirm
  const [brokers, setBrokers] = useState(NO_BROKERS); // names to offer, and what the Kite sync says about purchases with none
  const [exported, setExported] = useState(false); // exported while some holdings had no purchase date

  const load = async () => {
    const [h, r, s, sp, b] = await Promise.all([api.holdings(), api.report('1w'), api.sales(funds ? 'funds' : 'stocks'), api.splits(), api.brokers()]);
    setHoldings(h);
    setRows(new Map(r.holdings.map((x) => [x.symbol, x])));
    setSales(s);
    setSplits(sp);
    setBrokers(b);
  };
  useEffect(() => { load().catch(() => {}); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const changed = async () => { await load(); onChange(); };

  const sold = async (name, qty) => {
    setSellingId(null);
    setMessage({ ok: true, text: `Sale recorded: ${qty} ${name} sold. The profit is in Sales history below.` });
    await changed();
  };

  const imported = async (r) => {
    setPreview(null);
    const parts = [`${r.added} added`, `${r.updated} updated`];
    if (r.errors.length) parts.push(`${r.errors.length} skipped (${r.errors.map((e) => `${e.symbol}: ${e.error}`).join('; ')})`);
    setMessage({ ok: r.errors.length === 0, text: `Import finished: ${parts.join(', ')}.` });
    await changed();
  };

  // Several portfolios: say which one each holding is in, and where new stocks and imports go.
  const several = portfolios.length > 1;
  const portfolioName = new Map(portfolios.map((p) => [p.id, p.name]));
  const target = scope !== 'all' ? Number(scope) : portfolios[0]?.id ?? null;

  // Merge live figures into each holding so every column is sortable. The value is worked out per holding, since the
  // report has one row per stock across portfolios.
  const merged = useMemo(
    () =>
      holdings.filter((h) => isFund(h.symbol) === funds).map((h) => {
        const r = rows.get(h.symbol);
        const price = r?.price ?? null;
        const value = price == null ? null : price * h.quantity;
        const pnl = value == null ? null : value - h.invested;
        return {
          ...h,
          value,
          pnl,
          pnlPct: pnl == null || !(h.invested > 0) ? null : (pnl / h.invested) * 100,
          price,
          stale: r?.stale ?? false,
          priceAsOf: r?.priceAsOf ?? null,
          splitPending: r?.splitPending ?? false,
          portfolioName: several ? portfolioName.get(h.portfolioId) : null,
        };
      }),
    [holdings, rows, several, portfolios, funds], // eslint-disable-line react-hooks/exhaustive-deps
  );
  // What the export would send without a purchase date (once each, though one may sit in several portfolios). The file
  // has stocks and funds together, so this looks at both.
  const undated = useMemo(
    () => [...new Set(holdings.filter((h) => !h.purchase_date).map((h) => (isFund(h.symbol) ? h.name : h.symbol)))].sort(),
    [holdings],
  );

  return (
    <>
      {/* Funds have no splits or bonus issues. */}
      {!funds && splits.map((r) => <SplitReview key={r.id} r={r} onChanged={changed} onMessage={setMessage} />)}
      {kite && <KiteSync portfolios={portfolios} onChanged={changed} />}
      <SetBrokers holdings={merged} funds={funds} brokers={brokers} onChanged={changed} onMessage={setMessage} />
      <AddForm funds={funds} onAdded={changed} portfolios={portfolios} defaultPortfolio={target} brokers={brokers} />
      <section className="card">
        <div className="card-head">
          <h2>{funds ? 'Your mutual funds' : 'Your stocks'} <span className="muted">({merged.length})</span></h2>
          {kite && <div className="actions kite-link"><a className="button" href={KITE_LOGIN}>Sync Kite</a></div>}
          <ImportExport
            onPreview={(p, into) => { setMessage(null); setPreview({ ...p, into }); }}
            onMessage={setMessage}
            onExport={() => setExported(undated.length > 0)}
            portfolios={portfolios}
            defaultPortfolio={target}
          />
        </div>
        <p className="muted">
          When you buy more of a {funds ? 'fund' : 'stock'} you already hold, add it again with its purchase date: each purchase is kept separately and the totals
          are worked out for you (the average cost is invested ÷ {funds ? 'units' : 'quantity'}).
          To load your portfolio from a broker, use <strong>Import statement</strong> with the holdings file you download from Groww, Zerodha, Dhan, Upstox, Angel One and similar
          (Excel, CSV, JSON or PDF). You can review everything before it is saved. Export CSV gives you a file you can edit and import back,
          or load into Google Finance and other trackers (they need a purchase date for every holding).
          Both cover your stocks and mutual funds together; {funds ? 'stocks are listed on the My Stocks tab' : 'mutual funds are listed on the My MFs tab'}.
        </p>
        {message && <div className={message.ok ? 'notice' : 'error'} role="status">{message.text}</div>}
        {exported && (
          // Worked out from the live list, so it shrinks as dates are added.
          <div className={undated.length ? 'warn box' : 'notice'} role="status">
            {undated.length
              ? `${undated.length === 1 ? 'One holding has' : `${undated.length} holdings have`} no purchase date, so the export leaves the date blank ` +
                `and Google Finance (or another tracker) will ask for it: ${undated.join(', ')}. ` +
                'Use Add date in the Bought column (stocks and mutual funds each have their own tab), then export again.'
              : 'Every holding now has a purchase date. Export again to get them all in the file.'}
          </div>
        )}
        {preview && (
          <ImportReview preview={preview} brokers={brokers} into={preview.into} intoName={several ? portfolioName.get(preview.into) : null} onDone={imported} onCancel={() => setPreview(null)} />
        )}
        {merged.length === 0 ? (
          <p className="muted">Nothing here yet.</p>
        ) : (
          <HoldingsTable rows={merged} funds={funds} sellingId={sellingId} onSelling={setSellingId} onChanged={changed} onSold={sold} portfolios={portfolios} brokers={brokers} />
        )}
      </section>
      <ByBroker rows={merged} funds={funds} />
      <SalesHistory funds={funds} sales={sales} brokers={brokers} onChanged={changed} onMessage={setMessage} />
    </>
  );
}
