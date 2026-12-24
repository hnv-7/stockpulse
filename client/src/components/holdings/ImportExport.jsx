import { useRef, useState } from 'react';
import { api } from '../../api.js';
import { money } from '../../format.js';
import { knownBrokers, replacedBy } from '../../brokers.js';
import BrokerSelect from './BrokerSelect.jsx';
import { niceDate, shares } from './shared.js';

const MAX_UPLOAD = 2 * 1024 * 1024; // keep in step with the server limit

/**
 * Export button plus a file picker. Reading the file is the server's job; this only uploads it for a preview.
 * onExport runs as the download starts (the caller warns about holdings the file has no purchase date for).
 */
export function ImportExport({ onPreview, onMessage, onExport, portfolios = [], defaultPortfolio = null }) {
  const fileRef = useRef();
  const [busy, setBusy] = useState(false);
  const [into, setInto] = useState(defaultPortfolio);

  const onFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow choosing the same file again
    if (!file) return;
    onMessage(null);
    if (file.size > MAX_UPLOAD) return onMessage({ ok: false, text: 'File is too large (max 2 MB).' });
    setBusy(true);
    try {
      onPreview(await api.previewImport(file, into), into);
    } catch (err) {
      onMessage({ ok: false, text: err.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="actions">
      <a className="button" href={api.exportUrl()} download onClick={onExport}>Export CSV</a>
      {portfolios.length > 1 && (
        <label className="picker">
          <span className="sr-only">Import into portfolio</span>
          <select value={into ?? ''} onChange={(e) => setInto(Number(e.target.value))} title="Portfolio to import into">
            {portfolios.map((p) => <option key={p.id} value={p.id}>Import into {p.name}</option>)}
          </select>
        </label>
      )}
      <button type="button" onClick={() => fileRef.current?.click()} disabled={busy}>{busy ? 'Reading file…' : 'Import statement'}</button>
      <input ref={fileRef} type="file" accept=".xlsx,.csv,.json,.pdf,text/csv,application/json,application/pdf" hidden onChange={onFile} />
    </div>
  );
}

const FORMAT_LABEL = { xlsx: 'Excel', csv: 'CSV', json: 'JSON', pdf: 'PDF' };

const keyOf = (i) => `${i.symbol}|${i.broker ?? ''}`; // a file can have one row per broker for a stock
const withBroker = (b) => (b ? `with ${b}` : 'with no broker set');

/** One row's effect on a stock already held. */
function Change({ e, broker }) {
  if (e.ask) return <span className="warn">You hold this with {e.ask.join(' and ')}. Choose the broker above.</span>;
  return (
    <>
      {e.old ? 'Update' : <span className="pos">New {withBroker(broker)}</span>}
      {e.old && <div className="muted">was {shares(e.old.quantity)} for {money(e.old.invested)}{e.unset && ', broker not set'}</div>}
      {e.kept.length > 0 && <div className="muted">keeps {e.kept.map((b) => `${shares(b.quantity)} ${withBroker(b.broker)}`).join(' and ')}</div>}
    </>
  );
}

/** Shows what the uploaded statement would change; nothing is saved until the user confirms. */
export function ImportReview({ preview, brokers, into = null, intoName = null, onDone, onCancel }) {
  const [picked, setPicked] = useState(() => new Set(preview.items.map(keyOf)));
  // For rows that don't name a broker themselves (a broker's own statement never does).
  const [from, setFrom] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const toggle = (key) =>
    setPicked((s) => {
      const next = new Set(s);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });

  const chosen = preview.items.filter((i) => picked.has(keyOf(i)));
  const brokerOf = (i) => i.broker ?? (from.trim() || null);
  /** What saving this row replaces and leaves alone, of what is held now. */
  const effect = (i) => {
    const rows = preview.items.filter((x) => x.symbol === i.symbol && (x === i || picked.has(keyOf(x))));
    const held = i.current.brokers;
    const out = replacedBy(held, rows.map(brokerOf));
    if (out.status !== 'ok') return { ask: out.brokers };
    const perRow = rows.length > 1 && knownBrokers(held).length > 0;
    const old = perRow ? out.lots.filter((b) => b.broker === brokerOf(i)) : out.lots;
    return {
      old: old.length ? { quantity: old.reduce((s, b) => s + b.quantity, 0), invested: old.reduce((s, b) => s + b.invested, 0) } : null,
      unset: !!brokerOf(i) && old.some((b) => !b.broker),
      kept: held.filter((b) => !out.lots.includes(b)),
    };
  };
  const unclear = chosen.filter((i) => i.current && effect(i).ask);
  const confirm = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await api.importHoldings(
        chosen.map((i) => ({ symbol: i.symbol, quantity: i.quantity, invested: i.invested, purchaseDate: i.purchaseDate, broker: brokerOf(i) })),
        into,
      );
      onDone(r);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };

  return (
    <div className="review" role="region" aria-label="Import preview">
      <h3>
        Review import <span className="muted">({FORMAT_LABEL[preview.format] ?? preview.format} file{intoName ? `, into ${intoName}` : ''})</span>
      </h3>
      <p className="muted small">
        Nothing has been saved yet. Matching holdings are updated with the figures from the file, new ones are added, and nothing is removed.
        Check anything matched by name.
      </p>
      {preview.items.some((i) => !i.broker) && (
        <label className="picker small">
          This statement is from{' '}
          <BrokerSelect value={from} onChange={setFrom} brokers={brokers} label="Broker this statement is from" empty="Choose the broker (optional)" disabled={busy} />
          {' '}<span className="muted">Only what you hold with that broker is replaced. If a stock has no broker set yet, all of it is.</span>
        </label>
      )}
      {preview.items.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th><span className="sr-only">Include</span></th>
                <th>Holding</th>
                <th className="r">Qty</th>
                <th className="r">Invested</th>
                <th className="r">Bought</th>
                <th>Change</th>
              </tr>
            </thead>
            <tbody>
              {preview.items.map((i) => (
                <tr key={keyOf(i)}>
                  <td><input type="checkbox" checked={picked.has(keyOf(i))} onChange={() => toggle(keyOf(i))} aria-label={`Include ${i.symbol}`} /></td>
                  <td>
                    <strong>{i.symbol}</strong>
                    <div className="muted small">{i.name}{i.broker && ` · ${i.broker}`}</div>
                    {i.notes.map((n) => <div key={n} className="warn small">{n}</div>)}
                  </td>
                  <td className="r">{i.quantity}</td>
                  <td className="r">{money(i.invested)}</td>
                  <td className="r nowrap">{niceDate(i.purchaseDate)}</td>
                  <td className="small">
                    {i.action === 'add' ? <span className="pos">New</span> : <Change e={effect(i)} broker={brokerOf(i)} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {preview.errors.length > 0 && (
        <div className="error" role="status">
          {preview.errors.length} row{preview.errors.length === 1 ? '' : 's'} skipped:
          <ul className="small">
            {preview.errors.map((x, k) => <li key={k}>{x.name ? `${x.name}: ` : ''}{x.error}</li>)}
          </ul>
        </div>
      )}
      {unclear.length > 0 && <p className="warn small">Choose the broker above, or untick {[...new Set(unclear.map((i) => i.symbol))].join(', ')}.</p>}
      {error && <div className="error" role="alert">{error}</div>}
      <div className="actions">
        <button className="primary" onClick={confirm} disabled={busy || chosen.length === 0 || unclear.length > 0}>
          {busy ? 'Importing…' : `Import ${chosen.length} holding${chosen.length === 1 ? '' : 's'}`}
        </button>
        <button onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </div>
  );
}
