import { useMemo, useState } from 'react';
import { api } from '../../api.js';
import { money, price, signedMoney, pct, tone } from '../../format.js';
import { brokerGroups } from '../../brokers.js';
import { todayIST, isFund, labelOf, shares } from './shared.js';

/**
 * Sell form for one stock. Purchases are sold oldest first, among those with the broker sold from, so the preview
 * walks them the same way the server does and shows the cost of the shares being sold, the charges and the profit before
 * anything is saved. elsewhere: shares the Kite sync knows are with another broker while some purchases don't say which.
 */
export default function SellRow({ h, elsewhere = 0, onDone, onCancel }) {
  const groups = brokerGroups(h.lots ?? []);
  const split = groups.length > 1;
  const [from, setFrom] = useState(''); // index of the chosen group, when there are several
  const group = split ? groups[from] : groups[0];
  const lots = group?.lots ?? [];
  const invested = lots.reduce((s, l) => s + l.invested, 0);
  const held = Math.round(lots.reduce((s, l) => s + l.quantity, 0) * 1e4) / 1e4;
  const [quantity, setQuantity] = useState('');
  const [salePrice, setSalePrice] = useState(h.price != null ? String(h.price) : '');
  const [charges, setCharges] = useState('');
  const [saleDate, setSaleDate] = useState(todayIST());
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const fund = isFund(h.symbol);
  const unit = fund ? 'units' : 'shares';

  const qty = Number(quantity);
  const sp = Number(salePrice);
  const fee = Number(charges) || 0;
  const valid = !!group && qty > 0 && qty <= held && sp > 0 && fee >= 0;

  // Cost of the shares being sold: whole purchases first (oldest), then a share of the next one.
  const preview = useMemo(() => {
    if (!valid) return null;
    let left = qty;
    let cost = 0;
    for (const l of lots) {
      if (left <= 0) break;
      const take = Math.min(l.quantity, left);
      cost += (l.invested * take) / l.quantity;
      left -= take;
    }
    const proceeds = qty * sp;
    const realised = proceeds - fee - cost;
    return { cost, proceeds, realised, realisedPct: cost > 0 ? (realised / cost) * 100 : null, closes: qty >= h.quantity };
  }, [valid, qty, sp, fee, h.lots, h.quantity, from]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = async () => {
    setBusy(true);
    try {
      await api.sell(h.id, { quantity: qty, salePrice: sp, charges: fee, saleDate, ...(split ? { broker: group.broker } : {}) });
      onDone(labelOf(h), qty);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };

  return (
    <tr className="sell-row">
      <td colSpan={8}>
        <div className="sell-panel">
          <div className="sell-head">
            <strong>Sell {labelOf(h)}</strong>
            <span className="muted small">{group
              ? <>You hold {shares(held)} {unit}{split && (group.broker ? ` with ${group.broker}` : ' with no broker set')} · average cost {price(invested / held)} · oldest purchases {split && 'with that broker '}are sold first</>
              : `You hold ${shares(h.quantity)} ${unit}, with more than one broker. Each broker's oldest purchases are sold first.`}</span>
          </div>
          {elsewhere > 0 && (
            <div className="warn box">
              {shares(elsewhere)} of these are held elsewhere, but not every purchase says with which broker. Use <strong>Set brokers</strong> above first, or the cost and tax can come out wrong.
            </div>
          )}
          <div className="row">
            {split && (
              <label className="field">Sold from
                <select value={from} onChange={(e) => setFrom(e.target.value)}>
                  <option value="" disabled>Choose the broker…</option>
                  {groups.map((g, i) => (
                    <option key={g.broker ?? ''} value={i}>{g.broker ?? 'No broker set'} ({shares(g.lots.reduce((s, l) => s + l.quantity, 0))} {unit})</option>
                  ))}
                </select>
              </label>
            )}
            <label className="field">{fund ? 'Units' : 'Shares'} to sell
              <span className="with-link">
                <input type="number" min="0" max={held || undefined} step="any" value={quantity} onChange={(e) => setQuantity(e.target.value)} autoFocus />
                {group && <button type="button" className="link" onClick={() => setQuantity(String(held))}>All {held}</button>}
              </span>
            </label>
            <label className="field">{fund ? 'NAV at sale' : 'Sale price per share'} (₹)
              <input type="number" min="0" step="any" value={salePrice} onChange={(e) => setSalePrice(e.target.value)} />
            </label>
            <label className="field">Charges, optional (₹)
              <input type="number" min="0" step="any" placeholder="brokerage, STT…" value={charges} onChange={(e) => setCharges(e.target.value)} />
            </label>
            <label className="field">Sale date
              <input type="date" max={todayIST()} value={saleDate} onChange={(e) => setSaleDate(e.target.value)} />
            </label>
          </div>
          {group && quantity !== '' && qty > held && (
            <div className="error" role="alert">You only hold {held} {unit}{split && (group.broker ? ` with ${group.broker}` : ' with no broker set')}.</div>
          )}
          {preview && (
            <div className="sell-preview" aria-live="polite">
              <div><span className="muted small">You receive</span><strong>{money(preview.proceeds - fee)}</strong></div>
              <div><span className="muted small">Cost of these {unit}</span><strong>{money(preview.cost)}</strong></div>
              <div>
                <span className="muted small">{preview.realised >= 0 ? 'Profit booked' : 'Loss booked'}</span>
                <strong className={tone(preview.realised)}>{signedMoney(preview.realised)} <span className="small">({pct(preview.realisedPct)})</span></strong>
              </div>
              <div><span className="muted small">Left after sale</span><strong>{preview.closes ? 'Nothing — position closes' : `${Math.round((h.quantity - qty) * 10000) / 10000} ${unit}`}</strong></div>
            </div>
          )}
          {error && <div className="error" role="alert">{error}</div>}
          <div className="actions">
            <button className="primary" onClick={submit} disabled={!preview || busy}>{busy ? 'Saving…' : 'Confirm sale'}</button>
            <button onClick={onCancel} disabled={busy}>Cancel</button>
          </div>
        </div>
      </td>
    </tr>
  );
}
