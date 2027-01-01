import { useEffect, useState } from 'react';
import {
  Alert, Box, Button, Checkbox, LinearProgress, MenuItem, Paper, Stack, Table, TableBody, TableCell,
  TableHead, TableRow, TableSortLabel, TextField, Typography,
} from '@mui/material';
import SvgIcon from '@mui/material/SvgIcon';
import ShowChartIcon from '@mui/icons-material/ShowChart';
import AccountBalanceWalletOutlinedIcon from '@mui/icons-material/AccountBalanceWalletOutlined';
import CalendarTodayOutlined from '@mui/icons-material/CalendarTodayOutlined';
import ChevronLeft from '@mui/icons-material/ChevronLeft';
import ChevronRight from '@mui/icons-material/ChevronRight';
import AddIcon from '@mui/icons-material/Add';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { useGetAssetsQuery, useGetAssetLabelsQuery, useRecordAssetTradeMutation } from '../../stores/api/assetsApi';
import { useGetOnBehalfUsersQuery } from '../../stores/api/usersApi';
import AssetDialog, { AssetFormDialog } from './AssetDialog';
import { money, quantity } from './format';
import { activityForYear, filterHolding, groupHoldings, total } from './holdings';
import '../Analytics/Analytics.css';
import './Assets.css';

const SELF = ':self';
const ALL = '*';
const UNASSIGNED = ':unassigned';

function Profit({ amount: value }) {
  return <span className={value < 0 ? 'loss' : value > 0 ? 'gain' : ''}>{amount(value)}</span>;
}

function DeleteTrade({ asset, trade, version, eligible, close }) {
  const [record, { isLoading, error }] = useRecordAssetTradeMutation();
  const buy = trade.type === 'buy';
  return (
    <AssetFormDialog title={buy ? 'Delete purchase?' : 'Delete sale?'} action="Delete transaction" color="error"
      close={close} saving={isLoading} canSave={eligible && !isLoading}
      save={() => record({ assetId: asset.id, version, deleting: true, body: { id: trade.id } })}>
      <Typography fontWeight={600}>{asset.name} · {quantity(trade.quantityMicros, asset.unit)} · {trade.timestamp} IST</Typography>
      <Typography>
        This also deletes the linked {buy ? 'expense' : 'income'} of {money(trade.cashPaise)}.
        {(asset.totalTrades ?? asset.trades.length) === 1 && ' This is the last transaction, so the holding will be removed.'}
      </Typography>
      {error ? <Alert severity="error">{error.data?.error || 'Could not confirm deletion. Check the asset history.'}</Alert>
        : !eligible && <Alert severity="warning">This transaction is no longer available to delete.</Alert>}
    </AssetFormDialog>
  );
}

function History({ asset, onTrade, recipientName }) {
  const [newest, setNewest] = useState(true);
  // API timestamps are zero-padded IST strings. Sort a copy, keeping ties stable.
  const trades = [...asset.trades].sort((a, b) =>
    (newest ? -1 : 1) * (a.timestamp || '').localeCompare(b.timestamp || ''));
  const hasSales = trades.some((trade) => trade.type === 'sell');
  const hasFees = trades.some((trade) => trade.feesPaise);
  const [deletion, setDeletion] = useState(null);
  const [now, setNow] = useState(Date.now);
  const canEdit = (trade) => !asset.pending && asset.version && Date.parse(trade.editExpiresAt) > now;
  const nextExpiry = asset.trades.reduce((end, trade) =>
    canEdit(trade) ? Math.min(end, Date.parse(trade.editExpiresAt)) : end, Infinity);
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, nextExpiry - Date.now()) + 1);
    return () => clearTimeout(timer);
  }, [nextExpiry]);
  return (
    <Table className="asset-history" size="small" aria-label={'Transaction history for ' + asset.name}>
      <TableHead>
        <TableRow>
          <TableCell sortDirection={newest ? 'desc' : 'asc'}>
            <TableSortLabel active direction={newest ? 'desc' : 'asc'} onClick={() => setNewest(!newest)}>
              Date and time (IST)
            </TableSortLabel>
          </TableCell>
          <TableCell>Trade</TableCell>
          <TableCell>On behalf of</TableCell>
          <TableCell align="right">Quantity</TableCell>
          <TableCell align="right">Gross</TableCell>
          {hasFees && <TableCell align="right">Fees</TableCell>}
          {(hasSales || hasFees) && <TableCell align="right">Cash flow</TableCell>}
          {hasSales && <TableCell align="right">Realised P/L</TableCell>}
          {Number.isFinite(nextExpiry) && <TableCell align="right">Actions</TableCell>}
        </TableRow>
      </TableHead>
      <TableBody>
        {trades.map((trade) => (
          <TableRow key={trade.id}>
            <TableCell className="trade-date">
              {trade.timestamp}
              {trade.note && <Typography variant="body2" color="text.secondary">{trade.note}</Typography>}
            </TableCell>
            <TableCell className="trade-kind">{trade.type === 'buy' ? 'Bought' : 'Sold'}</TableCell>
            <TableCell>{trade.type === 'buy' ? recipientName(trade) : '—'}</TableCell>
            <TableCell align="right" data-label="Quantity">{quantity(trade.quantityMicros, asset.unit)}</TableCell>
            <TableCell align="right" data-label="Gross">{money(trade.amountPaise)}</TableCell>
            {hasFees && <TableCell align="right" data-label="Fees">{money(trade.feesPaise)}</TableCell>}
            {(hasSales || hasFees) && <TableCell align="right" data-label="Cash flow">
              {money(trade.type === 'buy' ? -trade.cashPaise : trade.cashPaise)}
            </TableCell>}
            {hasSales && <TableCell align="right" data-label="Realised P/L">
              <Profit amount={trade.type === 'sell' ? trade.profitPaise : null} />
            </TableCell>}
            {Number.isFinite(nextExpiry) && <TableCell align="right">
              {canEdit(trade) && <>
                <Button size="small" onClick={() => onTrade({ asset, trade, type: trade.type, version: asset.version })}>
                  Edit
                </Button>
                <Button size="small" color="error" onClick={() => setDeletion({ trade, version: asset.version })}>
                  Delete
                </Button>
              </>}
            </TableCell>}
          </TableRow>
        ))}
      </TableBody>
      {deletion && <DeleteTrade {...deletion} asset={asset} close={() => setDeletion(null)}
        eligible={deletion.version === asset.version && canEdit(deletion.trade)} />}
    </Table>
  );
}

function PendingTrade({ asset, editing }) {
  const [record, { isLoading, error }] = useRecordAssetTradeMutation();
  const trade = asset.pending;
  const buy = trade.type === 'buy';
  const cash = trade.amountPaise + (buy ? trade.feesPaise : -trade.feesPaise);
  return (
    <Stack spacing={1}>
      <Alert severity="warning">
        {asset.name} · Pending {buy ? 'purchase' : 'sale'}{trade.deleting ? ' deletion' : editing && ' edit'} · {quantity(trade.quantityMicros, asset.unit)} · {money(cash)} · {trade.timestamp} IST.
        {' '}Cash reports may already reflect this change. Finish the transaction to update holdings.
        <Box><Button color="inherit" disabled={isLoading}
          onClick={() => record({ assetId: asset.id, body: { id: trade.id, retry: true } })}>
          Finish transaction
        </Button></Box>
      </Alert>
      {error && <Alert severity="error">{error.data?.error || 'Could not confirm the transaction. Refresh and retry.'}</Alert>}
    </Stack>
  );
}

const colors = ['#14796d', '#cb732f', '#437cab', '#a35078'];
function accent(group, index) {
  if (group.name.toLowerCase() === 'gold') return '#c58a1a';
  if (group.name.toLowerCase() === 'equity') return '#6065bb';
  return colors[index % colors.length];
}
const amount = (value) => value == null ? '—' : money(value);

function YearPicker({ years, year, setYear }) {
  const options = ['', ...years];
  const index = options.indexOf(year);
  return (
    <div className="analytics asset-year">
      <div className="an-picker">
        <button aria-label="Previous year" disabled={index === options.length - 1}
          onClick={() => setYear(options[index + 1])}><ChevronLeft /></button>
        <CalendarTodayOutlined />
        <select aria-label="Year" value={year} onChange={(event) => setYear(event.target.value)}>
          {options.map((value) => <option key={value} value={value}>{value || 'All years'}</option>)}
        </select>
        <button aria-label="Next year" disabled={!index}
          onClick={() => setYear(options[index - 1])}><ChevronRight /></button>
      </div>
    </div>
  );
}

function Allocation({ groups, cost, year }) {
  // Costs share one currency even when the quantities use different units.
  const byType = new Map();
  groups.forEach((group, i) => {
    const slice = byType.get(group.name);
    if (slice) slice.costPaise += group.costPaise;
    else byType.set(group.name, { name: group.name, costPaise: group.costPaise, color: accent(group, i) });
  });
  const slices = [...byType.values()];
  let offset = 0;
  return (
    <div className="an-card asset-mix">
      <div className="an-label">{year ? 'Purchases by type' : 'Allocation by cost'}</div>
      {cost > 0 ? <div className="asset-chart">
        <svg viewBox="0 0 100 100" aria-hidden="true">
          {slices.map((group) => {
            const share = 100 * group.costPaise / cost;
            const start = offset;
            offset += share;
            return <circle key={group.name} cx="50" cy="50" r="41" pathLength="100" fill="none"
              stroke={group.color} strokeWidth="15" strokeDasharray={share + ' 100'}
              strokeDashoffset={-start} transform="rotate(-90 50 50)" />;
          })}
        </svg>
        <div className="asset-legend">
          {slices.map((group) => (
            <div key={group.name}><i style={{ background: group.color }} />
              <span>{group.name}</span><b>{(100 * group.costPaise / cost).toFixed(1)}%</b>
            </div>
          ))}
        </div>
      </div> : <div className="an-empty">{cost === null ? 'Select all owners to view allocation.' : 'No cost to allocate.'}</div>}
    </div>
  );
}

function transactionCount(count, profit) {
  return count + (profit == null ? ' visible ' : ' ') + (count === 1 ? 'transaction' : 'transactions');
}

function Overview({ groups, rows, cost, profit, year }) {
  const sales = rows.flatMap(({ asset }) => asset.trades.filter((trade) => trade.type === 'sell'));
  const count = rows.reduce((sum, { asset }) => sum + asset.trades.length, 0);
  return (
    <div className="analytics income asset-summary">
      <div className="an-summary">
        <div className="an-card an-metric an-net">
          <span className="an-label"><i><AccountBalanceWalletOutlinedIcon /></i>{year ? 'Purchases' : 'Total cost'}</span>
          <strong>{amount(cost)}</strong>
          <span className="an-meta">{transactionCount(count, profit)} · {year || 'All years'}</span>
        </div>
        <div className="an-card an-metric">
          <span className="an-label"><i><ShowChartIcon /></i>Realised P/L</span>
          <strong><Profit amount={profit} /></strong>
          <span className="an-meta">{profit == null ? 'Shared sales' : sales.length
            ? money(sales.reduce((sum, t) => sum + t.cashPaise, 0)) + ' in sale proceeds'
            : 'No sales'}</span>
        </div>
        <Allocation groups={groups} cost={cost} year={year} />
      </div>
    </div>
  );
}

function Balance({ item }) {
  return (
    <>
      <span className="asset-quantity">{item.quantityMicros == null ? '—' : quantity(item.quantityMicros, item.unit)}</span>
      <span className="asset-cost">{amount(item.costPaise)}</span>
      <span className="asset-profit"><Profit amount={item.profitPaise} /></span>
    </>
  );
}

function HoldingRow({ asset, group, recipients, recipientName, onTrade }) {
  const [expanded, setExpanded] = useState(false);
  const { currentQuantity = asset.quantityMicros } = asset;
  const prefix = group.name + ' · ';
  const name = asset.name.startsWith(prefix) ? asset.name.slice(prefix.length) : asset.name;
  return (
    <>
      <button className="asset-row asset-holding" aria-expanded={expanded}
        aria-label={'Transaction history for ' + asset.name} onClick={() => setExpanded(!expanded)}>
        <span className="asset-name">
          <ExpandMoreIcon />
          <span>{name}<small>{recipients.join(', ')}</small></span>
        </span>
        <Balance item={asset} />
      </button>
      {expanded && <div className="asset-details">
        <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={1} mb={1}>
          <Typography variant="subtitle2">
            {transactionCount(asset.trades.length, asset.profitPaise)}
          </Typography>
          {asset.pending ? <Typography variant="body2" color="warning.dark">Pending</Typography> : (
            <Stack direction="row" spacing={1}>
              <Button size="small" variant="outlined" color="success" onClick={() => onTrade({ asset, type: 'buy' })}>Buy</Button>
              <Button size="small" variant="outlined" disabled={!currentQuantity}
                onClick={() => onTrade({ asset, type: 'sell', selectedQuantity: currentQuantity })}>Sell</Button>
            </Stack>
          )}
        </Stack>
        {!!asset.trades.length && <History asset={asset} onTrade={onTrade} recipientName={recipientName} />}
      </div>}
    </>
  );
}

function GoldCoinIcon() {
  return (
    <SvgIcon>
      <circle cx="12" cy="13" r="10" fill="#b3740c" />
      <circle cx="12" cy="11.5" r="10" fill="#ffda62" stroke="#cd8b13" />
      <circle cx="12" cy="11.5" r="7.6" fill="#ffc338" stroke="#fff1aa" />
    </SvgIcon>
  );
}

function AssetGroup({ group, color, names, recipientName, onTrade }) {
  const [expanded, setExpanded] = useState(false);
  const Icon = group.name.toLowerCase() === 'gold' ? GoldCoinIcon
    : group.unit === 'shares' ? ShowChartIcon : AccountBalanceWalletOutlinedIcon;
  return (
    <section className="asset-group">
      <button className="asset-row asset-type" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <span className="asset-name">
          <ExpandMoreIcon />
          <span className="asset-icon" style={{ color }}><Icon /></span>
          <span>{group.name}<small>{group.rows.length} {group.rows.length === 1 ? 'holding' : 'holdings'}</small></span>
        </span>
        <Balance item={group} />
      </button>
      {expanded && group.rows.map(({ asset, recipients }) => (
        <HoldingRow key={asset.id} asset={asset} group={group} onTrade={onTrade}
          recipients={recipients.map((id) => names.get(id))} recipientName={recipientName} />
      ))}
    </section>
  );
}

export default function Assets() {
  const { data: assets, isFetching, error, refetch } = useGetAssetsQuery();
  const settings = useGetAssetLabelsQuery();
  const users = useGetOnBehalfUsersQuery();
  const labels = settings.data?.labels || [];
  const [selectedYear, setYear] = useState('');
  const [recipients, setRecipients] = useState([SELF]);
  const [dialog, setDialog] = useState(null);
  const selfIds = new Set(users.data?.selfIds);
  const names = new Map([[SELF, 'Self'], [ALL, 'All recipients']]);
  for (const [name, id] of Object.entries(users.data?.userKeyByName ?? {})) {
    if (!selfIds.has(id)) names.set(id, name);
  }
  names.set(UNASSIGNED, 'Unassigned');
  const filter = recipients.filter((id) => names.has(id));
  const all = filter.includes(ALL);
  const selected = (id) => all || filter.includes(id);
  function changeFilter(event) {
    const value = event.target.value;
    setRecipients(value.includes(ALL) && !all ? [ALL] : value.filter((id) => id !== ALL));
  }
  function recipientKey({ onBehalfId }) {
    if (selfIds.has(onBehalfId)) return SELF;
    return names.has(onBehalfId) ? onBehalfId : UNASSIGNED;
  }
  const recipientName = (trade) => names.get(recipientKey(trade));

  const years = new Set();
  for (const asset of assets || []) {
    for (const trade of asset.trades) if (trade.timestamp) years.add(trade.timestamp.slice(0, 4));
    if (asset.pending?.timestamp) years.add(asset.pending.timestamp.slice(0, 4));
  }
  const year = years.has(selectedYear) ? selectedYear : '';
  const filtered = (assets || []).map((asset) => filterHolding(asset, recipientKey, selected)).filter(Boolean);
  const visible = activityForYear(filtered, year, recipientKey);
  const groups = groupHoldings(visible, labels);
  const cost = total(visible, 'costPaise');
  const profit = total(visible, 'profitPaise');
  return (
    <Stack className={'asset-dashboard' + (year ? ' asset-annual' : '')} spacing={2.5}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" gap={2} flexWrap="wrap">
        <Typography variant="h5" fontWeight={700} component="h1">Holdings</Typography>
        <Stack className="asset-controls" direction="row" alignItems="center" gap={1.5}>
          <YearPicker years={[...years].sort().reverse()} year={year} setYear={setYear} />
          <TextField select size="small" label="Filter by on-behalf" value={filter}
            onChange={changeFilter} SelectProps={{
              multiple: true,
              renderValue: (ids) => ids.map((id) => names.get(id)).join(', '),
            }}>
            {[...names].map(([id, name]) => (
              <MenuItem key={id} value={id} onKeyDown={(event) => {
                if (event.key !== ' ') return;
                event.preventDefault();
                event.stopPropagation();
                if (!event.repeat) event.currentTarget.click();
              }}>
                <Checkbox checked={filter.includes(id)} size="small" tabIndex={-1} disableRipple color="success" />
                {name}
              </MenuItem>
            ))}
          </TextField>
          <Button variant="contained" color="success" startIcon={<AddIcon />} disabled={!assets || !!error || !settings.data || !!settings.error}
            onClick={() => setDialog({})}>Add asset</Button>
        </Stack>
      </Stack>
      {(isFetching || settings.isLoading || users.isLoading) && <LinearProgress aria-label="Loading assets" />}
      {users.error && <Alert severity="warning" action={<Button color="inherit" onClick={users.refetch}>Retry</Button>}>
        Could not load on-behalf recipients. Select All recipients to view holdings.
      </Alert>}
      {settings.error && <Alert severity="warning" action={<Button color="inherit" onClick={settings.refetch}>Retry</Button>}>
        {settings.error.data?.error || 'Could not load asset labels.'}
      </Alert>}
      {error && <Alert severity="error" action={<Button color="inherit" onClick={refetch}>Retry</Button>}>
        {error.data?.error || 'Could not load assets.'}
      </Alert>}
      {!error && (!users.isLoading || all) && filtered.filter(({ asset }) => asset.pending && !asset.hidePending).map(({ asset, editing }) => (
        <PendingTrade key={asset.id} asset={asset} editing={editing} />
      ))}
      {assets && !error && (!users.isLoading || all) && (visible.length ? (
        <Stack spacing={2}>
          <Overview groups={groups} rows={visible} cost={cost} profit={profit} year={year} />
          {profit == null && <Alert severity="info">
            Select all owners of a shared holding to include its sales and realised profit or loss.
          </Alert>}
          <div className="asset-groups an-card">
            <h2>{year ? year + ' activity' : 'Holdings by type'}</h2>
            <div className="asset-row asset-columns">
              <span>Asset type</span><span>{year ? 'Net quantity' : 'Quantity held'}</span>
              <span>{year ? 'Purchases' : 'Holding cost'}</span><span>Realised P/L</span>
            </div>
            {groups.map((group, i) => (
              <AssetGroup key={group.key} group={group} color={accent(group, i)} names={names}
                recipientName={recipientName} onTrade={setDialog} />
            ))}
          </div>
        </Stack>
      ) : assets.length ? (
        <Alert severity="info" action={<Button color="inherit" onClick={() => { setRecipients([ALL]); setYear(''); }}>Show all</Button>}>
          {filter.length ? 'No transactions match the selected filters.' : 'Choose one or more recipients to view holdings.'}
        </Alert>
      ) : (
        <Paper variant="outlined" sx={{ p: 4, textAlign: 'center' }}>
          <Typography variant="h6">Track your first asset</Typography>
          <Typography color="text.secondary">Select Add asset to record your first purchase. Configure asset types and transaction defaults in Settings → Asset labels.</Typography>
          <Typography sx={{ mt: 2 }}>Purchases create expenses. Sales create income. Avoid entering transactions already recorded in either report.</Typography>
        </Paper>
      ))}
      {dialog && <AssetDialog {...dialog} labels={labels} assets={assets || []} users={users}
        asset={assets?.find((a) => a.id === dialog.asset?.id) || dialog.asset}
        close={() => setDialog(null)} />}
    </Stack>
  );
}
