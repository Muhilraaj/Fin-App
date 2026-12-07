import { fireEvent, render, screen } from '@testing-library/react';
import MonthlyTally from './MonthlyTally';
import { useGetMonthlyTallyQuery } from '../../stores/api/monthlyTallyApi';

jest.mock('../../stores/api/monthlyTallyApi', () => ({
  useGetMonthlyTallyQuery: jest.fn(),
}));

test('defaults to the current Indian month and displays a signed cumulative shortfall', () => {
  jest.useFakeTimers().setSystemTime(new Date('2026-01-31T19:00:00Z'));
  try {
    useGetMonthlyTallyQuery.mockReturnValue({
      currentData: { totalIncome: 100000, totalExpense: 108000.25, balance: -8000.25 },
    });
    render(<MonthlyTally />);

    expect(useGetMonthlyTallyQuery).toHaveBeenCalledWith('202602', { skip: false });
    expect(screen.getByText('1 Jan 2026 – 28 Feb 2026')).toBeInTheDocument();
    expect(screen.getByText('₹1,00,000.00')).toBeInTheDocument();
    expect(screen.getByText('₹1,08,000.25')).toBeInTheDocument();
    expect(screen.getByText('-₹8,000.25')).toBeInTheDocument();
  } finally {
    jest.useRealTimers();
  }
});

test('offers a retry and hides outdated totals after a failed request', () => {
  const refetch = jest.fn();
  useGetMonthlyTallyQuery.mockReturnValue({
    currentData: { totalIncome: 1000, totalExpense: 0, balance: 1000 },
    error: { status: 500, data: { error: 'Could not load expenses.' } },
    refetch,
  });
  render(<MonthlyTally />);

  expect(screen.getByRole('alert')).toHaveTextContent('Could not load expenses.');
  expect(screen.queryByText('Running balance')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(refetch).toHaveBeenCalledTimes(1);
});
