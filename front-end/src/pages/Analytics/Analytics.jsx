import { useState } from 'react';
import dayjs from 'dayjs';
import { Alert, Button, LinearProgress } from '@mui/material';
import CalendarTodayOutlined from '@mui/icons-material/CalendarTodayOutlined';
import ChevronLeft from '@mui/icons-material/ChevronLeft';
import ChevronRight from '@mui/icons-material/ChevronRight';
import ArrowOutward from '@mui/icons-material/ArrowOutward';
import SouthWest from '@mui/icons-material/SouthWest';
import AccountBalanceWalletOutlined from '@mui/icons-material/AccountBalanceWalletOutlined';
import { Link } from 'react-router-dom';
import { useGetAnalyticsQuery } from '../../stores/api/monthlyTallyApi';
import { dateRange, entryCount, money, net, percent, rate } from './analyticsFormat';
import TrendChart from './TrendChart';
import { categoryBreakdown, CategoryMix, CategoryTable, Change } from './Categories';
import './Analytics.css';

const indiaDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata' });
const periods = { monthly: 'Monthly', ytd: 'YTD', yearly: 'Yearly' };

function PeriodPicker({ today, period, date, onChange }) {
  const monthly = period === 'monthly';
  const unit = monthly ? 'month' : 'year';
  const latest = period === 'yearly' ? today.subtract(1, 'year') : today;
  const changeYear = (year) => {
    const next = date.year(Number(year));
    onChange(next.isAfter(latest, unit) ? latest : next);
  };
  return (
    <div className="an-picker">
      <button aria-label={'Previous ' + unit} disabled={date.isSame('1900-01-01', unit)}
        onClick={() => onChange(date.subtract(1, unit))}><ChevronLeft /></button>
      <CalendarTodayOutlined fontSize="small" />
      {monthly && (
        <select aria-label="Month" value={date.month()} onChange={(event) => onChange(date.month(Number(event.target.value)))}>
          {Array.from({ length: date.year() === today.year() ? today.month() + 1 : 12 }, (_, month) => (
            <option key={month} value={month}>{date.month(month).format('MMM')}</option>
          ))}
        </select>
      )}
      <select aria-label="Year" value={date.year()} onChange={(event) => changeYear(event.target.value)}>
        {Array.from({ length: latest.year() - 1899 }, (_, i) => <option key={i}>{latest.year() - i}</option>)}
      </select>
      <button aria-label={'Next ' + unit} disabled={date.isSame(latest, unit)}
        onClick={() => onChange(date.add(1, unit))}><ChevronRight /></button>
    </div>
  );
}

function Metric({ report, type, onClick }) {
  const expenses = type === 'expenses';
  const { current, previous } = report;
  const count = entryCount(report, type);
  const values = current.series.map((day) => day[type]);
  const max = Math.max(1, ...values);
  return (
    <button className={'an-card an-metric ' + type} onClick={onClick}>
      <span className="an-label"><i>{expenses ? <ArrowOutward /> : <SouthWest />}</i>
        {expenses ? 'Total expenses' : 'Total income'}
      </span>
      <strong>{money(current[type])}</strong>
      <span className="an-meta">
        <Change current={current[type]} previous={previous[type]} expenses={expenses} />
        {count} {count === 1 ? 'entry' : 'entries'}
      </span>
      <span className="an-spark" aria-hidden="true" hidden={money(current[type]).length > 10 || max === 1}>
        {values.map((n, i) => <i key={i} style={{ height: Math.max(4, 100 * n / max) + '%' }} />)}
      </span>
    </button>
  );
}

function Summary({ report, onFocus }) {
  const { current } = report;
  const remaining = rate(current);
  return (
    <div className="an-summary">
      <Metric report={report} type="expenses" onClick={() => onFocus('expenses')} />
      <Metric report={report} type="income" onClick={() => onFocus('income')} />
      <div className="an-card an-metric an-net">
        <svg aria-hidden="true" viewBox="0 0 180 150" preserveAspectRatio="none">
          {Array.from({ length: 18 }, (_, i) => (
            <path key={i} d={`M0 ${150 + i * 4} C90 ${130 - i * 6} 90 ${170 - i * 5} 185 ${-20 + i * 9}`} />
          ))}
        </svg>
        <span className="an-label"><i><AccountBalanceWalletOutlined /></i>Net cash flow</span>
        <strong>{money(net(current))}</strong>
        <span className="an-meta">{remaining == null ? 'Income less expenses' : remaining < 0
          ? 'Expenses exceeded income by ' + percent(-remaining)
          : percent(remaining) + ' of income left'}</span>
      </div>
    </div>
  );
}

function Dashboard({ report, daily, type, setType }) {
  const expenses = type === 'expenses';
  const groups = expenses ? report.spending : report.sources;
  const breakdown = categoryBreakdown(groups);
  const title = expenses ? 'Expense categories' : 'Income sources';
  return (
    <>
      <p className="an-range">{dateRange(report.current)} <span>vs</span> {dateRange(report.previous)}</p>
      {!report.current.count && <Alert severity="info">No entries in this period. Select another period to explore your transactions.</Alert>}
      <Summary report={report} onFocus={setType} />
      <div className="an-analysis">
        <div className="an-tabs" role="group" aria-label="Analyse transactions">
          {['expenses', 'income'].map((key) => (
            <button key={key} aria-pressed={key === type} onClick={() => setType(key)}>
              {key === 'income' ? 'Income' : 'Expenses'}
            </button>
          ))}
        </div>
        <div className="an-panels">
          <TrendChart report={report} type={type} daily={daily} />
          <CategoryMix key={type} breakdown={breakdown} title={title} expenses={expenses} />
        </div>
        <CategoryTable key={type} breakdown={breakdown} expenses={expenses} />
      </div>
      <p className="an-note">Dates use IST. Expenses exclude construction costs and include asset purchases. Income includes asset sales.</p>
    </>
  );
}

export default function Analytics() {
  const today = dayjs(indiaDate.format(new Date()));
  const [period, setPeriod] = useState('monthly');
  const [dates, setDates] = useState({ monthly: today.startOf('month'), ytd: today, yearly: today.subtract(1, 'year') });
  const [type, setType] = useState('expenses');
  const daily = period === 'monthly';
  const date = dates[period].format(daily ? 'YYYY-MM' : 'YYYY');
  const { currentData, error, isFetching, refetch } = useGetAnalyticsQuery({ period, date });

  return (
    <div className={'analytics ' + type}>
      <div className="an-head">
        <h1>Income &amp; expenses</h1>
        <div className="an-controls">
          <div className="an-switch" role="group" aria-label="Reporting period">
            {Object.entries(periods).map(([key, label]) => (
              <button key={key} aria-pressed={period === key} onClick={() => setPeriod(key)}>{label}</button>
            ))}
          </div>
          <PeriodPicker today={today.startOf('month')} period={period} date={dates[period]}
            onChange={(value) => setDates({ ...dates, [period]: value })} />
        </div>
      </div>
      {isFetching && <LinearProgress aria-label="Loading analytics" color="success" />}
      {error && (
        <Alert severity="error" action={error.status === 401
          ? <Button color="inherit" component={Link} to="/page/login">Sign in</Button>
          : <Button color="inherit" onClick={refetch}>Retry</Button>}>
          {error.status === 401 ? 'Sign in to view analytics.' : error.data?.error || 'Could not load analytics.'}
        </Alert>
      )}
      {currentData && !error && <Dashboard key={period + date} report={currentData} daily={daily} type={type} setType={setType} />}
    </div>
  );
}
