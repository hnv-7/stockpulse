import { useState } from 'react';
import { api } from '../../api.js';
import { money, price } from '../../format.js';
import SymbolSearch from '../SymbolSearch.jsx';
import BrokerSelect from './BrokerSelect.jsx';
import { todayIST, niceDate, isFund } from './shared.js';

/** Adds a purchase of a stock, or of a mutual fund (`funds`), which is bought in units at the day's NAV. */
export default function AddForm({ funds = false, onAdded, portfolios = [], defaultPortfolio = null, brokers }) {
  const [portfolioId, setPortfolioId] = useState(defaultPortfolio);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState(null);
  const [quantity, setQuantity] = useState('');
  const [invested, setInvested] = useState('');
  const [purchaseDate, setPurchaseDate] = useState('');
  const [chosenBroker, setBroker] = useState(null); // kept for the next purchase
  const broker = chosenBroker ?? (brokers.used.length === 1 ? brokers.used[0] : '');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [duplicate, setDuplicate] = useState(null); // what is already held, awaiting the user's OK to add to it
  const [busy, setBusy] = useState(false);

  const unit = funds ? 'units' : 'shares';

  const submit = async (e, merge = false) => {
    e?.preventDefault();
    setError('');
    setNotice('');
    const symbol = picked?.symbol ?? query.trim().toUpperCase();
    // Typed rather than picked: it would be saved, but on the other tab.
    if (isFund(symbol) !== funds) {
      setError(funds ? 'Pick the fund from the list that appears as you type its name.' : 'That is a mutual fund. Add it on the My MFs tab.');
      return;
    }
    const label = funds ? picked?.name ?? symbol : symbol; // a fund's symbol is only a code
    setBusy(true);
    try {
      const added = await api.addHolding({
        symbol,
        ...(quantity ? { quantity: Number(quantity) } : {}),
        ...(invested ? { invested: Number(invested) } : {}),
        ...(purchaseDate ? { purchaseDate } : {}),
        ...(broker ? { broker } : {}),
        ...(merge ? { merge: true } : {}),
        ...(portfolioId ? { portfolioId: Number(portfolioId) } : {}),
      });
      if (added.merged) {
        setNotice(`${label} updated: you now hold ${added.quantity} ${unit} for ${money(added.invested)} in total.`);
      } else if (added.priceOn) {
        const { date, close } = added.priceOn;
        setNotice(
          `Added ${added.quantity} ${unit} for ${money(added.invested)}, using the ${funds ? 'NAV' : 'closing price'} of ${price(close)} on ${niceDate(date)}` +
          `${date !== purchaseDate ? ` (the last trading day on or before ${niceDate(purchaseDate)})` : ''}.`,
        );
      }
      setDuplicate(null);
      setQuery(''); setPicked(null); setQuantity(''); setInvested(''); setPurchaseDate('');
      onAdded();
    } catch (err) {
      if (err.status === 409) setDuplicate(label);
      else setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card form" onSubmit={submit}>
      <h2>{funds ? 'Add a mutual fund' : 'Add a stock or ETF'}</h2>
      <SymbolSearch
        id={funds ? 'add-fund' : 'add-stock'}
        only={funds ? 'funds' : 'stocks'}
        label={funds ? 'Fund name' : 'Company, ETF or symbol'}
        placeholder={funds ? 'e.g. Parag Parikh Flexi Cap' : 'e.g. Infosys, INFY.NS or NIFTYBEES'}
        query={query}
        setQuery={setQuery}
        picked={picked}
        setPicked={setPicked}
        onType={() => setDuplicate(null)}
      />
      <div className="row">
        {portfolios.length > 1 && (
          <label>
            Portfolio
            <select value={portfolioId ?? ''} onChange={(e) => { setPortfolioId(e.target.value); setDuplicate(null); }}>
              {portfolios.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
        )}
        <label>
          Purchase date (optional)
          <input type="date" max={todayIST()} value={purchaseDate} onChange={(e) => setPurchaseDate(e.target.value)} />
        </label>
        <label>
          {funds ? 'Units' : 'Quantity (shares)'}
          <input type="number" min="0" step="any" value={quantity} onChange={(e) => setQuantity(e.target.value)} required={!purchaseDate || !invested} />
        </label>
        <label>
          Total invested (₹)
          <input type="number" min="0" step="any" value={invested} onChange={(e) => setInvested(e.target.value)} required={!purchaseDate || !quantity} />
        </label>
        <label>
          {funds ? 'Bought through' : 'Broker'} (optional)
          <BrokerSelect value={broker} onChange={setBroker} brokers={brokers} label={funds ? 'Bought through' : 'Broker'} />
        </label>
      </div>
      {purchaseDate && (
        <p className="muted small">
          With a purchase date you can fill in just one of {funds ? 'units' : 'quantity'} or amount. The other is worked out from that day's
          {funds ? ' NAV' : ' closing price on Yahoo Finance'} (the previous trading day if the market was closed).
        </p>
      )}
      {notice && <div className="notice" role="status">{notice}</div>}
      {error && <div className="error" role="alert">{error}</div>}
      {duplicate && (
        <div className="warn box" role="alert">
          <strong>{duplicate}</strong> is already in {portfolios.length > 1 ? 'this' : 'your'} portfolio. Proceeding will add this purchase
          {quantity ? ` (${quantity} ${unit})` : ''}{invested ? ` (${money(Number(invested))})` : ''} to your existing quantity and invested amount.
          The average cost is recalculated{purchaseDate ? ', and the earliest purchase date is kept' : ''}.
          <div className="actions">
            <button type="button" className="primary" disabled={busy} onClick={() => submit(null, true)}>
              {busy ? 'Updating…' : 'Proceed and update'}
            </button>
            <button type="button" disabled={busy} onClick={() => setDuplicate(null)}>Cancel</button>
          </div>
        </div>
      )}
      <button className="primary" disabled={busy || !!duplicate}>{busy ? 'Adding…' : 'Add to portfolio'}</button>
    </form>
  );
}
