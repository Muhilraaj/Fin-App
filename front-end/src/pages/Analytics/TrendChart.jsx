import { useState } from 'react';
import { chartPoints, entryCount, money, shortMoney } from './analyticsFormat';

function axis(min, max) {
  const roughStep = (max - min || 100) / 4;
  const unit = 10 ** Math.floor(Math.log10(roughStep));
  const step = Math.ceil([1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((n) => n * unit >= roughStep) * unit);
  const first = Math.floor(min / step);
  const last = Math.ceil(max / step) || (min === 0 ? 4 : 0);
  return Array.from({ length: last - first + 1 }, (_, index) => (first + index) * step);
}

export default function TrendChart({ report, type, daily }) {
  const [cumulative, setCumulative] = useState(true);
  const [active, setActive] = useState(null);
  const current = chartPoints(report.current, daily, cumulative);
  const previous = chartPoints(report.previous, daily, cumulative);
  const length = Math.max(current.length, previous.length);
  const values = [...current, ...previous].map((point) => point[type]);
  const ticks = axis(Math.min(0, ...values), Math.max(0, ...values));
  const step = 600 / (cumulative && length > 1 ? length - 1 : length);
  const x = (index) => step * (index + (cumulative && length > 1 ? 0 : 0.5));
  const y = (amount) => 200 * (1 - (amount - ticks[0]) / (ticks[ticks.length - 1] - ticks[0]));
  const path = (points) => points.map((point, index) => (index ? 'L' : 'M') + x(index) + ' ' + y(point[type])).join(' ');
  const sparse = Array.from({ length: Math.min(length, 6) }, (_, i) => length <= 6 ? i : Math.round(i * (length - 1) / 5));
  const labels = daily ? sparse : Array.from({ length }, (_, i) => i);
  const peak = report.current.series.reduce((best, row, i, series) => row[type] > series[best][type] ? i : best, 0);
  const count = entryCount(report, type);
  const valueAt = (points, index) => points[index] ? money(points[index][type]) : '—';
  const title = type === 'expenses' ? 'Expense' : 'Income';
  const barWidth = Math.min(28, step * 0.35);

  return (
    <section className="an-card an-trend">
      <div className="an-row">
        <h2>{title} trend</h2>
        <div className="an-switch small" role="group" aria-label="Chart view">
          <button aria-pressed={cumulative} onClick={() => setCumulative(true)}>Cumulative</button>
          <button aria-pressed={!cumulative} onClick={() => setCumulative(false)}>{daily ? 'Daily' : 'Monthly'}</button>
        </div>
      </div>
      <div className="an-key"><span>Selected period</span><span>Previous period</span></div>
      <div className="an-plot">
        {ticks.map((value) => (
          <div key={value} style={{ top: y(value) / 2 + '%' }} className="an-gridline"><span>{shortMoney(value)}</span></div>
        ))}
        <svg aria-hidden="true" viewBox="0 0 600 200" preserveAspectRatio="none">
          <defs>
            <linearGradient id="an-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="var(--accent)" stopOpacity=".24" />
              <stop offset="1" stopColor="var(--accent)" stopOpacity=".015" />
            </linearGradient>
          </defs>
          {cumulative && <path fill="url(#an-fill)" d={path(current) + ' L' + x(current.length - 1) + ' ' + y(0) + ' L' + x(0) + ' ' + y(0) + 'Z'} />}
          {[previous, current].map((points, k) => (
            <g key={k} color={k ? 'var(--accent)' : '#939cb2'}>
              {cumulative ? (
                <path d={path(points)} stroke="currentColor" strokeWidth={k ? 3 : 2} strokeDasharray={k ? '' : '5 6'}
                  strokeLinecap="round" strokeLinejoin="round" fill="none" vectorEffect="non-scaling-stroke" />
              ) : points.map((point, i) => (
                <rect key={i} fill="currentColor" x={x(i) + (k ? 1 : -barWidth - 1)} width={barWidth} rx="2"
                  y={Math.min(y(0), y(point[type]))} height={Math.abs(y(0) - y(point[type]))} />
              ))}
            </g>
          ))}
        </svg>
        {cumulative && [previous, current].map((points, i) => {
          const index = active ?? points.length - 1;
          return points[index] && <i key={i} className="an-point" style={{
            left: x(index) / 6 + '%', top: y(points[index][type]) / 2 + '%', background: i ? 'var(--accent)' : '#939cb2',
          }} />;
        })}
        {labels.map((i) => {
          const point = current[i] || previous[i];
          return <span className={'an-tick' + (sparse.includes(i) ? '' : ' extra')} key={i} style={{ left: x(i) / 6 + '%' }}>
            {daily ? point.label.split(' ')[0] : point.label}
          </span>;
        })}
        <input type="range" min="0" max={length - 1} value={active ?? length - 1}
          aria-label={title + ' trend by ' + (daily ? 'day' : 'month')}
          aria-valuetext={[current, previous].map((points) => {
            const index = active ?? length - 1;
            return points[index] ? points[index].label + ' ' + valueAt(points, index) : 'No data';
          }).join(' vs ')}
          onFocus={() => setActive(length - 1)} onBlur={() => setActive(null)}
          onChange={(event) => setActive(Number(event.target.value))}
          onPointerMove={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            const next = Math.round(((event.clientX - rect.left) * 600 / rect.width - x(0)) / step);
            setActive(Math.max(0, Math.min(next, length - 1)));
          }}
          onPointerLeave={() => setActive(null)}
        />
        {active != null && (
          <div className="an-guide" style={{ left: x(active) / 6 + '%' }}>
            <div className={'an-tooltip' + (active > (length - 1) / 2 ? ' left' : '')}>
              {[current, previous].map((points, i) => (
                <div key={i}><span>{points[active]?.label || '—'} · {i ? 'Previous' : 'Selected'}</span><b>{valueAt(points, active)}</b></div>
              ))}
            </div>
          </div>
        )}
      </div>
      <div className="an-foot">
        <span>Peak {daily ? 'day' : 'month'}<b>{report.current.series[peak][type] > 0
          ? current[peak].label + ' · ' + money(report.current.series[peak][type]) : '—'}</b></span>
        <span>Average per entry<b>{count ? money(report.current[type] / count) : '—'}</b></span>
      </div>
    </section>
  );
}
