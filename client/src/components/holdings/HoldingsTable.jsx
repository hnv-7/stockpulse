import { Fragment } from 'react';
import { useSort, SortTh } from '../../sort.jsx';
import HoldingRow from './HoldingRow.jsx';
import SellRow from './SellRow.jsx';

/**
 * One section of the holdings tab: stocks (with ETFs, which trade like shares) or mutual funds. Each sorts on its own.
 * Funds are listed by name, since their symbol is only an AMFI scheme code.
 */
export default function HoldingsTable({ title, rows, funds = false, sellingId, onSelling, onChanged, onSold, portfolios }) {
  const first = funds ? 'name' : 'symbol';
  const { sorted, sort, toggle } = useSort(rows, { key: first, dir: 'asc' });

  return (
    <section className="card">
      <h2>{title} <span className="muted">({rows.length})</span></h2>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <SortTh label={funds ? 'Fund' : 'Stock'} k={first} textual right={false} sort={sort} toggle={toggle} />
              <SortTh label={funds ? 'Units' : 'Qty'} k="quantity" sort={sort} toggle={toggle} />
              <SortTh label="Invested" k="invested" sort={sort} toggle={toggle} />
              <SortTh label="Bought" k="purchase_date" sort={sort} toggle={toggle} />
              <SortTh label="Current value" k="value" sort={sort} toggle={toggle} />
              <SortTh label="Profit %" k="pnlPct" sort={sort} toggle={toggle} />
              <SortTh label={funds ? 'NAV' : 'Price'} k="price" sort={sort} toggle={toggle} />
              <th />
            </tr>
          </thead>
          <tbody>
            {sorted.map((h) => (
              <Fragment key={h.id}>
                <HoldingRow h={h} onChanged={onChanged} selling={sellingId === h.id} onSell={() => onSelling(sellingId === h.id ? null : h.id)} portfolios={portfolios} />
                {sellingId === h.id && <SellRow h={h} onDone={onSold} onCancel={() => onSelling(null)} />}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
