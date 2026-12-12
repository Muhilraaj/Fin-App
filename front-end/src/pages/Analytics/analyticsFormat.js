import dayjs from 'dayjs';

const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const compact = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 });
const decimal = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 });

export const money = (paise) => rupees.format(paise / 100).replace(/\.00$/, '');
export const shortMoney = (paise) => Math.abs(paise) < 100000 ? money(paise) : '₹' + compact.format(paise / 100);
export const percent = (value) => decimal.format(value) + '%';
export const net = (flow) => flow.income - flow.expenses;
export const rate = (flow) => flow.income > 0 ? 100 * net(flow) / flow.income : null;
export const entryCount = (report, type) => Object.values(type === 'income' ? report.sources : report.spending)
  .reduce((sum, row) => sum + row.count, 0);

export function dateRange({ start, end }) {
  const first = dayjs(start);
  const last = dayjs(end);
  if (start === end) return first.format('D MMM YYYY');
  return first.format(first.isSame(last, 'month') ? 'D' : 'D MMM') + '–' + last.format('D MMM YYYY');
}

export function chartPoints({ start, series }, daily, cumulative) {
  let income = 0;
  let expenses = 0;
  return series.map((flow, index) => {
    const date = dayjs(start).add(index, daily ? 'day' : 'month');
    income += flow.income;
    expenses += flow.expenses;
    return {
      label: date.format(daily ? 'D MMM' : 'MMM'),
      income: cumulative ? income : flow.income,
      expenses: cumulative ? expenses : flow.expenses,
    };
  });
}
