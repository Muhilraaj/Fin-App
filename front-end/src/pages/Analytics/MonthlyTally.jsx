import { useState } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Divider from '@mui/material/Divider';
import LinearProgress from '@mui/material/LinearProgress';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { AdapterDayjs } from '@mui/x-date-pickers/AdapterDayjs';
import { DatePicker } from '@mui/x-date-pickers/DatePicker';
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import dayjs from 'dayjs';
import { useGetMonthlyTallyQuery } from '../../stores/api/monthlyTallyApi';

const start = dayjs('2026-01-01');
const indiaDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata' });
const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });

function Total({ label, amount }) {
  return (
    <Stack direction="row" justifyContent="space-between" gap={2} flexWrap="wrap">
      <Typography color="text.secondary">{label}</Typography>
      <Typography fontWeight={600}>{rupees.format(amount)}</Typography>
    </Stack>
  );
}

export default function MonthlyTally() {
  const currentMonth = dayjs(indiaDate.format(new Date())).startOf('month');
  const [month, setMonth] = useState(currentMonth);
  const valid = month?.isValid() && !month.isBefore(start, 'month') && !month.isAfter(currentMonth, 'month');
  const { currentData, isFetching, error, refetch } = useGetMonthlyTallyQuery(
    valid ? month.format('YYYYMM') : undefined,
    { skip: !valid }
  );

  return (
    <Stack spacing={3} sx={{ maxWidth: 620, mx: 'auto' }}>
      <LocalizationProvider dateAdapter={AdapterDayjs}>
        <DatePicker
          label="Through month"
          views={['year', 'month']}
          format="MMMM YYYY"
          minDate={start}
          maxDate={currentMonth.endOf('month')}
          value={month}
          onChange={setMonth}
          slotProps={{
            textField: {
              fullWidth: true,
              error: !valid,
              helperText: valid ? undefined : 'Select a month from January 2026 through the current month.',
            },
          }}
        />
      </LocalizationProvider>
      {valid && isFetching && <LinearProgress aria-label="Loading monthly tally" />}
      {valid && error && (
        <Alert severity="error" action={<Button color="inherit" onClick={refetch}>Retry</Button>}>
          {error.status === 401 ? 'Sign in to view the monthly tally.' : error.data?.error || 'Could not load the monthly tally.'}
        </Alert>
      )}
      {valid && currentData && !error && (
        <Card variant="outlined" aria-live="polite">
          <CardContent sx={{ p: { xs: 2, sm: 3 }, fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }}>
            <Stack spacing={2}>
              <Typography variant="subtitle1" fontWeight={600}>
                {start.format('D MMM YYYY')} – {month.endOf('month').format('D MMM YYYY')}
              </Typography>
              <Total label="Total income" amount={currentData.totalIncome} />
              <Total label="Total expenses" amount={currentData.totalExpense} />
              <Divider />
              <Stack spacing={0.5}>
                <Typography color="text.secondary">Running balance</Typography>
                <Typography
                  variant="h4"
                  fontWeight={700}
                  color={currentData.balance < 0 ? 'error.main' : 'text.primary'}
                >
                  {rupees.format(currentData.balance)}
                </Typography>
              </Stack>
            </Stack>
          </CardContent>
        </Card>
      )}
    </Stack>
  );
}
