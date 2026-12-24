import { useState } from 'react';
import { api } from '../../api.js';
import { money } from '../../format.js';
import { KITE_BROKER } from '../../brokers.js';
import BrokerSelect from './BrokerSelect.jsx';
import { labelOf, niceDate, plural, shares } from './shared.js';

const MIXED = '__mixed__';

/**
 * Say which broker the purchases without one are with, many at once. What the Kite sync worked out is filled in for the
 * user to check; nothing is saved until they choose to.
 */
export default function SetBrokers({ holdings, funds = false, brokers, onChanged, onMessage }) {
  const unset = holdings.map((h) => ({ ...h, unset: h.lots.filter((l) => !l.broker) })).filter((h) => h.unset.length);
  const mixed = unset.filter((h) => brokers.mixed[h.id]);
  const hinted = unset.some((h) => h.unset.some((l) => brokers.hints[l.id]));
  const [open, setOpen] = useState(false);
  const [elsewhere, setElsewhere] = useState('');
  const [picked, setPicked] = useState({}); // lot id -> what the user chose
  const [expanded, setExpanded] = useState({}); // holding id -> shown purchase by purchase
  const [busy, setBusy] = useState(false);

  // Someone with one broker never needs this, so it only shows once a broker is in use or Kite says some are elsewhere.
  const inUse = holdings.some((h) => h.lots.some((l) => l.broker));
  if (!unset.length || (!inUse && !hinted && !mixed.length)) return null;

  const choice = (l) => picked[l.id] ?? { kite: KITE_BROKER, elsewhere }[brokers.hints[l.id]] ?? '';
  const pick = (lots, broker) => setPicked((s) => ({ ...s, ...Object.fromEntries(lots.map((l) => [l.id, broker])) }));
  const count = unset.reduce((s, h) => s + h.unset.length, 0);
  const ready = unset.flatMap((h) => h.unset).filter((l) => choice(l).trim());
  const awaiting = unset.some((h) => h.unset.some((l) => brokers.hints[l.id] === 'elsewhere' && picked[l.id] === undefined));

  const save = async () => {
    const groups = new Map();
    for (const l of ready) groups.set(choice(l).trim(), [...(groups.get(choice(l).trim()) ?? []), l.id]);
    setBusy(true);
    try {
      const r = await api.setLotBrokers([...groups].map(([broker, lotIds]) => ({ broker, lotIds })));
      onMessage({ ok: true, text: `Broker set for ${plural(r.count, 'purchase', 'purchases')}.` });
      setPicked({});
      setExpanded({});
      await onChanged();
    } catch (e) {
      onMessage({ ok: false, text: e.message });
    } finally {
      setBusy(false);
    }
  };

  const unit = funds ? 'units' : 'shares';
  return (
    <section className="card" aria-labelledby="set-brokers">
      <div className="card-head">
        <h2 id="set-brokers">Set your brokers <span className="muted">({plural(count, 'purchase', 'purchases')} without one)</span></h2>
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? 'Hide' : 'Set brokers'}</button>
      </div>
      <p className="muted small">
        A sale uses up your oldest {unit} with the same broker, and so does its tax. This matters for {funds ? 'funds' : 'stocks'} you hold with more than one.
      </p>
      {mixed.length > 0 && (
        <div className="warn box">
          {mixed.map(labelOf).join(', ')}: partly in Kite and partly elsewhere. Set the broker of each purchase before you record a sale, or its profit and tax can come out wrong.
        </div>
      )}
      {open && (
        <div className="set-brokers">
          {hinted && <p className="small">Filled in from your Kite sync where it could be worked out. Check it before saving.</p>}
          {awaiting && (
            <label className="picker small">
              The shares you marked as held elsewhere are with{' '}
              <BrokerSelect value={elsewhere} onChange={setElsewhere} brokers={brokers} label="Broker of the shares held elsewhere" empty="Choose…" disabled={busy} />
            </label>
          )}
          <ul>
            {unset.map((h) => {
              const choices = [...new Set(h.unset.map(choice))];
              const several = h.unset.length > 1;
              const show = several && (expanded[h.id] ?? (choices.length > 1 || !!brokers.mixed[h.id]));
              const total = h.unset.reduce((s, l) => s + l.quantity, 0);
              return (
                <li key={h.id}>
                  <div className="broker-row">
                    <div>
                      <strong>{labelOf(h)}</strong>{h.portfolioName && <span className="mk-tag">{h.portfolioName}</span>}
                      <div className="muted small">
                        {shares(total)} {unit}{several && ` in ${h.unset.length} purchases`}
                        {brokers.mixed[h.id] ? `, ${shares(brokers.mixed[h.id])} of them held elsewhere` : ''}
                      </div>
                    </div>
                    <div className="actions">
                      {several && (
                        <button type="button" className="link small" onClick={() => setExpanded((s) => ({ ...s, [h.id]: !show }))} aria-expanded={show}>
                          {show ? 'Set all together' : 'Set each purchase'}
                        </button>
                      )}
                      {!show && (choices.length > 1
                        ? (
                          <select value={MIXED} onChange={(e) => pick(h.unset, e.target.value)} aria-label={`Broker for ${labelOf(h)}`} disabled={busy}>
                            <option value={MIXED}>Different brokers</option>
                            <option value="">Not set</option>
                            {[...brokers.used, ...brokers.common].map((b) => <option key={b} value={b}>{b}</option>)}
                          </select>
                        )
                        : <BrokerSelect value={choices[0]} onChange={(b) => pick(h.unset, b)} brokers={brokers} label={`Broker for ${labelOf(h)}`} disabled={busy} />)}
                    </div>
                  </div>
                  {show && h.unset.map((l) => (
                    <div className="broker-row purchase" key={l.id}>
                      <div className="small">{l.purchase_date ? niceDate(l.purchase_date) : 'No date'} · {shares(l.quantity)} {unit} · {money(l.invested)}</div>
                      <BrokerSelect value={choice(l)} onChange={(b) => pick([l], b)} brokers={brokers} label={`Broker for ${shares(l.quantity)} ${labelOf(h)} bought ${niceDate(l.purchase_date)}`} disabled={busy} />
                    </div>
                  ))}
                </li>
              );
            })}
          </ul>
          <div className="actions">
            <button type="button" className="primary" onClick={save} disabled={busy || !ready.length}>
              {busy ? 'Saving…' : ready.length ? `Save for ${plural(ready.length, 'purchase', 'purchases')}` : 'Choose a broker first'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
