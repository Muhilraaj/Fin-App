import { fireEvent, render, screen, within } from '@testing-library/react';
import Analytics from './Analytics';
import { categoryBreakdown, CategoryMix, CategoryTable } from './Categories';
import TrendChart from './TrendChart';
import { chartPoints, dateRange, rate } from './analyticsFormat';
import { useGetAnalyticsQuery } from '../../stores/api/monthlyTallyApi';

jest.mock('../../stores/api/monthlyTallyApi', () => ({ useGetAnalyticsQuery: jest.fn() }));

const current = {
  start: '2026-03-01', end: '2026-03-02', income: 10000000, expenses: 404050, count: 3,
  series: [{ income: 10000000, expenses: 400000 }, { income: 0, expenses: 4050 }],
};
const report = {
  current,
  previous: {
    start: '2026-02-01', end: '2026-02-02', income: 0, expenses: 300000, count: 1,
    series: [{ income: 0, expenses: 0 }, { income: 0, expenses: 300000 }],
  },
  spending: {
    Home: { current: 400000, previous: 300000, count: 1, details: { Rent: { current: 400000, previous: 300000, count: 1 } } },
    Snacks: { current: 4050, previous: 0, count: 1 },
  },
  sources: { Salary: { current: 10000000, previous: 0, count: 1 } },
};

beforeEach(() => {
  jest.useFakeTimers().setSystemTime(new Date('2026-03-01T19:00:00Z'));
  useGetAnalyticsQuery.mockReturnValue({ currentData: report });
});
afterEach(() => jest.useRealTimers());

test('selects Indian calendar periods and prevents forward navigation past the latest period', () => {
  render(<Analytics />);
  expect(useGetAnalyticsQuery).toHaveBeenLastCalledWith({ period: 'monthly', date: '2026-03' });
  expect(screen.getByLabelText('Next month')).toBeDisabled();
  fireEvent.click(screen.getByLabelText('Previous month'));
  expect(useGetAnalyticsQuery).toHaveBeenLastCalledWith({ period: 'monthly', date: '2026-02' });
  fireEvent.click(screen.getByText('YTD'));
  expect(useGetAnalyticsQuery).toHaveBeenLastCalledWith({ period: 'ytd', date: '2026' });
  fireEvent.click(screen.getByText('Yearly'));
  expect(useGetAnalyticsQuery).toHaveBeenLastCalledWith({ period: 'yearly', date: '2025' });
  expect(screen.getByLabelText('Next year')).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Year'), { target: { value: '2023' } });
  expect(useGetAnalyticsQuery).toHaveBeenLastCalledWith({ period: 'yearly', date: '2023' });
});

test('explores expenses and income separately and drills down to subcategories', () => {
  render(<Analytics />);
  expect(screen.getByText(/Expenses exclude construction costs/)).toBeInTheDocument();
  expect(screen.getByText('₹95,959.50')).toBeInTheDocument();
  expect(screen.getByText('Expense trend')).toBeInTheDocument();
  const table = within(screen.getByRole('table'));
  fireEvent.click(table.getByRole('button', { name: 'Home' }));
  expect(table.getByText('Rent')).toBeInTheDocument();
  expect(table.getByText('₹40.50')).toBeInTheDocument();
  fireEvent.click(screen.getByText('Daily'));
  expect(screen.getByRole('slider')).toHaveAttribute('aria-valuetext', '2 Mar ₹40.50 vs 2 Feb ₹3,000');
  fireEvent.click(screen.getByText('Income'));
  expect(screen.getByText('Income trend')).toBeInTheDocument();
  expect(within(screen.getByRole('table')).getByText('Salary')).toBeInTheDocument();
  expect(screen.queryByText('Rent')).not.toBeInTheDocument();
  expect(screen.getByText('1 entry')).toBeInTheDocument();
});

test('accumulates amounts only for the cumulative chart and handles absent income', () => {
  expect(chartPoints(current, true, true)[1].expenses).toBe(404050);
  expect(chartPoints(current, true, false)[1].expenses).toBe(4050);
  expect(rate(report.previous)).toBeNull();
  expect(dateRange(current)).toBe('1–2 Mar 2026');
});

test('KPI buttons announce the amount, change and entry count', () => {
  render(<Analytics />);
  expect(screen.getByRole('button', { name: /Total expenses.*₹4,040.50.*Up 34.7%.*2 entries/ })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /Total income.*₹1,00,000.*New.*1 entry/ })).toBeInTheDocument();
});

test('refunds use the same gross shares in the donut and table even within one category', () => {
  const breakdown = categoryBreakdown({
    Food: { current: 8000, credits: 2000, previous: 0, count: 2 },
    Refund: { current: -2000, credits: 2000, previous: 0, count: 1 },
  });
  render(<>
    <CategoryMix breakdown={breakdown} title="Expense categories" expenses />
    <CategoryTable breakdown={breakdown} expenses />
  </>);
  expect(screen.getByRole('button', { name: /Food.*₹100.*100%/ })).toBeInTheDocument();
  expect(screen.getByText('Net expenses')).toHaveTextContent('₹60');
  expect(screen.getByText('Refunds')).toHaveTextContent('-₹40');
  const table = within(screen.getByRole('table'));
  expect(table.getByRole('row', { name: /^Food/ })).toHaveTextContent('100%');
  expect(table.getByRole('row', { name: /^Refund / })).toHaveTextContent('0%');
});

test('reversals without positive income show net income without inventing a share', () => {
  const breakdown = categoryBreakdown({ Interest: { current: -50, previous: 0, count: 1, credits: 50 } });
  render(<>
    <CategoryMix breakdown={breakdown} title="Income sources" expenses={false} />
    <CategoryTable breakdown={breakdown} expenses={false} />
  </>);
  expect(screen.getByText('Net income')).toHaveTextContent('-₹0.50');
  expect(screen.getByText('No positive amounts in this period.')).toBeInTheDocument();
  expect(within(screen.getByRole('table')).getByText('—')).toBeInTheDocument();
});

test('direct postings reconcile mixed-depth labels and both sort orders reach every level', () => {
  const breakdown = categoryBreakdown({
    Home: {
      current: 12000, previous: 1010000, count: 2,
      direct: { current: 2000, previous: 0, count: 1 },
      details: {
        Bills: {
          current: 10000, previous: 1010000, count: 1,
          details: {
            Power: { current: 10000, previous: 10000, count: 1 },
            Water: { current: 0, previous: 1000000, count: 0 },
          },
        },
      },
    },
  });
  render(<CategoryTable breakdown={breakdown} expenses />);
  fireEvent.click(screen.getByRole('button', { name: 'Home' }));
  fireEvent.click(screen.getByRole('button', { name: 'Bills' }));
  const labels = () => screen.getAllByRole('rowheader').map((element) => element.textContent);
  expect(labels()).toEqual(['Home', 'Bills', 'Power', 'Water', 'Posted directly']);
  expect(screen.getByRole('row', { name: /^Posted directly/ })).toHaveTextContent('₹20');
  fireEvent.change(screen.getByLabelText('Order categories'), { target: { value: 'change' } });
  expect(labels()).toEqual(['Home', 'Bills', 'Water', 'Power', 'Posted directly']);
  fireEvent.change(screen.getByLabelText('Order categories'), { target: { value: 'amount' } });
  expect(labels()).toEqual(['Home', 'Bills', 'Power', 'Water', 'Posted directly']);
});

test.each([1, 10, -10])('trend ticks remain distinct at %i paise', (expenses) => {
  const period = (amount) => ({ ...current, expenses: amount, series: [{ expenses: amount, income: 0 }] });
  const data = { ...report, current: period(expenses), previous: period(0) };
  const { container } = render(<TrendChart report={data} type="expenses" daily />);
  const labels = [...container.querySelectorAll('.an-gridline')].map((tick) => tick.textContent);
  expect(labels.length).toBeGreaterThan(1);
  expect(new Set(labels).size).toBe(labels.length);
  expect(labels).toContain('₹0');
  if (expenses === 1) expect(labels).toContain('₹0.01');
});

test('hides stale figures on failure and allows retry', () => {
  const refetch = jest.fn();
  useGetAnalyticsQuery.mockReturnValue({ currentData: report, error: { status: 500 }, refetch });
  render(<Analytics />);
  expect(screen.queryByText('Expense trend')).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('Retry'));
  expect(refetch).toHaveBeenCalled();
});
