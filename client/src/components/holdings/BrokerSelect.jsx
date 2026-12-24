import { useState } from 'react';

const OTHER = '__other__';

/** Pick a broker: the ones in use first, then common ones, or type another. `value` and what onChange gets: '' is none. */
export default function BrokerSelect({ value, onChange, brokers, label = 'Broker', empty = 'Not set', disabled = false }) {
  const [typing, setTyping] = useState(false);
  if (typing) {
    return (
      <span className="broker-other">
        <input type="text" maxLength={40} value={value} onChange={(e) => onChange(e.target.value)} placeholder="Broker's name" aria-label={`${label}, name`} disabled={disabled} autoFocus />
        <button type="button" className="link small" onClick={() => { setTyping(false); onChange(''); }}>List</button>
      </span>
    );
  }
  const used = value && !brokers.used.includes(value) && !brokers.common.includes(value) ? [...brokers.used, value] : brokers.used;
  return (
    <select
      value={value}
      onChange={(e) => { if (e.target.value === OTHER) { setTyping(true); onChange(''); } else onChange(e.target.value); }}
      aria-label={label}
      disabled={disabled}
    >
      <option value="">{empty}</option>
      {used.map((b) => <option key={b} value={b}>{b}</option>)}
      {brokers.common.filter((b) => !used.includes(b)).map((b) => <option key={b} value={b}>{b}</option>)}
      <option value={OTHER}>Other…</option>
    </select>
  );
}
