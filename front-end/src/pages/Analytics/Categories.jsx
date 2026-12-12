import { useState } from 'react';
import ChevronRight from '@mui/icons-material/ChevronRight';
import { money, percent, shortMoney } from './analyticsFormat';

const colors = ['var(--accent)', 'var(--slice-secondary)', '#e5ad40', '#439bc3', 'var(--slice-fifth)', '#a4b2bf'];

const byAmount = ([, a], [, b]) => b.current - a.current || b.previous - a.previous;
const byDifference = ([, a], [, b]) => Math.abs(b.current - b.previous) - Math.abs(a.current - a.previous);
const creditsOf = (row) => row.credits ?? Math.max(0, -row.current);
const grossOf = (row) => row.current + creditsOf(row);
const shareOf = (amount, gross) => gross > 0 ? amount / gross * 100 : null;

// Gross shares are additive even when a refund and purchase share a label.
export function categoryBreakdown(groups) {
  const rows = Object.entries(groups);
  const credits = rows.reduce((sum, [, row]) => sum + creditsOf(row), 0);
  const gross = rows.reduce((sum, [, row]) => sum + grossOf(row), 0);
  return { rows, credits, gross };
}

export function Change({ current, previous, expenses }) {
  const delta = current - previous;
  if (!delta) return <span className="an-change">No change</span>;
  const change = previous ? percent(Math.abs(delta / previous) * 100) : 'New';
  const good = expenses ? delta < 0 : delta > 0;
  return (
    <span className={'an-change ' + (good ? 'gain' : 'loss')} title={money(delta)}>
      <span aria-hidden="true">{delta > 0 ? '↑ ' : '↓ '}</span>
      <span className="visually-hidden">{delta > 0 ? 'Up ' : 'Down '}</span>{change}
    </span>
  );
}

export function CategoryMix({ breakdown, title, expenses }) {
  const [active, setActive] = useState(null);
  const { rows, gross, credits } = breakdown;
  const positive = rows.map(([name, row]) => [name, grossOf(row)])
    .filter(([, amount]) => amount > 0).sort(([, a], [, b]) => b - a);
  const slices = positive.length > 6
    ? [...positive.slice(0, 5), ['All others', positive.slice(5).reduce((n, [, amount]) => n + amount, 0)]]
    : positive;
  const selected = slices[active];
  const amount = selected ? selected[1] : gross;
  let start = 0;
  return (
    <section className="an-card an-mix">
      <h2>{title}</h2>
      {!gross ? <p className="an-empty">No positive amounts in this period.</p> : (
        <>
          <div className="an-ring">
            <svg viewBox="0 0 120 120" aria-hidden="true">
              {slices.map(([, value], i) => {
                const size = shareOf(value, gross);
                const gap = slices.length === 1 ? 0 : Math.min(0.6, size / 3);
                const offset = -start;
                start += size;
                return (
                  <circle key={i} cx="60" cy="60" r="50" pathLength="100" fill="none" stroke={colors[i]}
                    strokeWidth={active === i ? 18 : 14} strokeDasharray={`${size - gap} ${100 - size + gap}`}
                    strokeDashoffset={offset} onPointerEnter={() => setActive(i)} onPointerLeave={() => setActive(null)} />
                );
              })}
            </svg>
            <div><small>{selected ? selected[0] : credits ? 'Gross total' : 'Total'}</small>
              <b title={money(amount)}>{money(amount).length > 10 ? shortMoney(amount) : money(amount)}</b>
            </div>
          </div>
          <div className="an-legend">
            {slices.map(([name, value], i) => (
              <button key={i} onMouseEnter={() => setActive(i)} onMouseLeave={() => setActive(null)}
                onClick={() => setActive(i)} onFocus={() => setActive(i)} onBlur={() => setActive(null)}>
                <i style={{ background: colors[i] }} /><span>{name}</span>
                <b>{money(value)}</b><span>{percent(shareOf(value, gross))}</span>
              </button>
            ))}
          </div>
        </>
      )}
      {credits > 0 && (
        <div className="an-reconciliation">
          <div>{expenses ? 'Refunds' : 'Reversals'} <b>{money(-credits)}</b></div>
          <div>{expenses ? 'Net expenses' : 'Net income'} <b>{money(gross - credits)}</b></div>
        </div>
      )}
    </section>
  );
}

function CategoryRow({ name, row, gross, expenses, compare, depth = 0 }) {
  const [open, setOpen] = useState(false);
  const details = Object.entries(row.details || {});
  if (row.direct) details.push([null, row.direct]);
  const share = shareOf(grossOf(row), gross);
  const credits = creditsOf(row);
  return (
    <>
      <tr className={depth ? 'an-child' : ''}>
        <th scope="row" style={{ paddingLeft: 18 + depth * 16 }}>
          {details.length ? (
            <button aria-expanded={open} onClick={() => setOpen(!open)}>
              <ChevronRight fontSize="small" />{name}
            </button>
          ) : <span>{name ?? 'Posted directly'}</span>}
        </th>
        <td className="an-entries">{row.count}<span className="an-mobile"> {row.count === 1 ? 'entry' : 'entries'}</span></td>
        <td className="an-amount">
          <b>{money(row.current)}</b>
          {credits > 0 && <small>{expenses ? 'Refunds' : 'Reversals'} {money(-credits)}</small>}
        </td>
        <td className="an-prior"><span className="an-mobile">Previous </span>{money(row.previous)}</td>
        <td className="an-delta">
          <span>{row.current > row.previous && '+'}{money(row.current - row.previous)}</span>
          <Change current={row.current} previous={row.previous} expenses={expenses} />
        </td>
        <td className="an-proportion"><div className="an-share">
          <span><i style={{ width: (share ?? 0) + '%' }} /></span>
          {share == null ? '—' : percent(share)}
        </div></td>
      </tr>
      {open && details.sort(compare).map(([label, child]) => (
        <CategoryRow key={label ?? ''} name={label} row={child} depth={depth + 1} gross={gross} expenses={expenses} compare={compare} />
      ))}
    </>
  );
}

export function CategoryTable({ breakdown, expenses }) {
  const [byChange, setByChange] = useState(false);
  const { rows, gross, credits } = breakdown;
  const compare = byChange ? byDifference : byAmount;
  const sorted = [...rows].sort(compare);
  return (
    <section className="an-card an-details">
      <div className="an-row">
        <h2>{expenses ? 'Expense' : 'Income'} breakdown</h2>
        <select aria-label="Order categories" value={byChange ? 'change' : 'amount'}
          onChange={(event) => setByChange(event.target.value === 'change')}>
          <option value="amount">Highest amount</option>
          <option value="change">Biggest change (₹)</option>
        </select>
      </div>
      {credits > 0 && <p className="an-basis">
        Amounts are net. Shares use gross {expenses ? 'expenses before refunds' : 'income before reversals'}.
      </p>}
      {!sorted.length ? <p className="an-empty">No entries in either period.</p> : (
        <div className="an-scroll">
          <table aria-label={expenses ? 'Expense categories' : 'Income sources'}>
            <thead><tr>
              <th>{expenses ? 'Category' : 'Source'}</th><th>Entries</th><th>Selected</th><th>Previous</th><th>Change</th><th>Share</th>
            </tr></thead>
            <tbody>
              {sorted.map(([name, row]) => <CategoryRow key={name} name={name} row={row} gross={gross} expenses={expenses} compare={compare} />)}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
