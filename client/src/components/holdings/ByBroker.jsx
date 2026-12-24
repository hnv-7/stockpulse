import { money, signedMoney, pct, tone } from '../../format.js';
import { byBroker } from '../../brokers.js';

/** What is with each broker, once the holdings on this tab are with more than one (or some have none set). */
export default function ByBroker({ rows, funds = false }) {
  const groups = byBroker(rows.flatMap((h) => h.lots.map((l) => ({ ...l, symbol: h.symbol, price: h.price })))).map((g) => {
    const value = g.lots.some((l) => l.price == null) ? null : g.lots.reduce((s, l) => s + l.price * l.quantity, 0);
    return { ...g, count: new Set(g.lots.map((l) => l.symbol)).size, value, pnl: value == null ? null : value - g.invested };
  });
  if (groups.length < 2) return null;
  return (
    <section className="card">
      <h2>By broker</h2>
      <div className="table-wrap">
        <table>
          <thead>
            <tr><th>Broker</th><th className="r">{funds ? 'Funds' : 'Stocks'}</th><th className="r">Invested</th><th className="r">Current value</th><th className="r">Profit</th></tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <tr key={g.broker ?? ''}>
                <td>{g.broker ? <strong>{g.broker}</strong> : <span className="muted">Not set</span>}</td>
                <td className="r">{g.count}</td>
                <td className="r">{money(g.invested)}</td>
                <td className="r">{g.value == null ? '—' : money(g.value)}</td>
                <td className={`r ${tone(g.pnl)}`}>{g.pnl == null ? '—' : <>{signedMoney(g.pnl)} <span className="small">({pct((g.pnl / g.invested) * 100)})</span></>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small">A {funds ? 'fund' : 'stock'} with two brokers is counted under both.</p>
    </section>
  );
}
