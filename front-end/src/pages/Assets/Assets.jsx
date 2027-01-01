import { useEffect, useState } from 'react';
import {
  Alert, Box, Button, LinearProgress, MenuItem, Paper, Stack, Table, TableBody, TableCell,
  TableContainer, TableFooter, TableHead, TableRow, TextField, Typography,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { useGetAssetsQuery, useGetAssetLabelsQuery, useRecordAssetTradeMutation } from '../../stores/api/assetsApi';
import { useGetOnBehalfUsersQuery } from '../../stores/api/usersApi';
import AssetDialog, { AssetFormDialog } from './AssetDialog';
import { money, quantity } from './format';

const SELF = ':self';
const ALL = '*';
const UNASSIGNED = ':unassigned';

function ProfitCell({ amount }) {
  const color = amount < 0 ? 'error.main' : amount > 0 ? 'success.main' : 'text.primary';
  return <TableCell align="right" sx={{ color }}>{amount == null ? '—' : money(amount)}</TableCell>;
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
    <Table size="small" aria-label={'Transaction history for ' + asset.name}>
      <TableHead>
        <TableRow>
          <TableCell>Date and time (IST)</TableCell>
          <TableCell>Trade</TableCell>
          <TableCell>On behalf of</TableCell>
          <TableCell align="right">Quantity</TableCell>
          <TableCell align="right">Gross</TableCell>
          <TableCell align="right">Fees</TableCell>
          <TableCell align="right">Cash flow</TableCell>
          <TableCell align="right">Realised P/L</TableCell>
          {Number.isFinite(nextExpiry) && <TableCell align="right">Actions</TableCell>}
        </TableRow>
      </TableHead>
      <TableBody>
        {[...asset.trades].reverse().map((trade) => (
          <TableRow key={trade.id}>
            <TableCell sx={{ minWidth: 130 }}>
              {trade.timestamp}
              {trade.note && <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 240 }}>{trade.note}</Typography>}
            </TableCell>
            <TableCell>{trade.type === 'buy' ? 'Bought' : 'Sold'}</TableCell>
            <TableCell>{trade.type === 'buy' ? recipientName(trade) : '—'}</TableCell>
            <TableCell align="right">{quantity(trade.quantityMicros, asset.unit)}</TableCell>
            <TableCell align="right">{money(trade.amountPaise)}</TableCell>
            <TableCell align="right">{money(trade.feesPaise)}</TableCell>
            <TableCell align="right">{money(trade.type === 'buy' ? -trade.cashPaise : trade.cashPaise)}</TableCell>
            <ProfitCell amount={trade.type === 'sell' ? trade.profitPaise : null} />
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

function PendingTrade({ asset }) {
  const [record, { isLoading, error }] = useRecordAssetTradeMutation();
  const trade = asset.pending;
  const editing = asset.trades.some((saved) => saved.id === trade.id);
  const buy = trade.type === 'buy';
  const cash = trade.amountPaise + (buy ? trade.feesPaise : -trade.feesPaise);
  return (
    <Stack spacing={1}>
      <Alert severity="warning">
        Pending {buy ? 'purchase' : 'sale'}{trade.deleting ? ' deletion' : editing && ' edit'} · {quantity(trade.quantityMicros, asset.unit)} · {money(cash)} · {trade.timestamp} IST.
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

function HoldingRow({ asset, label, recipients, recipientName, onTrade }) {
  const [expanded, setExpanded] = useState(false);
  const showPending = asset.pending && !asset.hidePending;
  return (
    <>
      <TableRow hover>
        <TableCell component="th" scope="row" sx={{ minWidth: 170, py: 1.5 }}>
          {label && !asset.name.startsWith(label.name) && <Typography variant="caption">{label.name}</Typography>}
          <Typography variant="subtitle2" fontWeight={600}>{asset.name}</Typography>
          {!!asset.trades.length && (
            <Button size="small" aria-expanded={expanded} aria-label={'Transaction history for ' + asset.name}
              sx={{ p: 0, textTransform: 'none', color: 'text.secondary' }} onClick={() => setExpanded(!expanded)}
              endIcon={<ExpandMoreIcon sx={{ transform: expanded ? 'rotate(180deg)' : 'none' }} />}>
              History ({asset.trades.length})
            </Button>
          )}
        </TableCell>
        <TableCell>{recipients.join(', ')}</TableCell>
        <TableCell align="right">{asset.quantityMicros == null ? '—' : quantity(asset.quantityMicros, asset.unit)}</TableCell>
        <TableCell align="right">{asset.costPaise == null ? '—' : money(asset.costPaise)}</TableCell>
        <ProfitCell amount={asset.profitPaise} />
        <TableCell align="right">
          {asset.pending ? <Typography variant="body2" color="warning.dark">Pending</Typography> : (
            <Stack direction="row" justifyContent="flex-end" spacing={1}>
              <Button size="small" variant="outlined" color="success" onClick={() => onTrade({ asset, type: 'buy' })}>Buy</Button>
              <Button size="small" variant="outlined" disabled={!asset.quantityMicros} onClick={() => onTrade({ asset, type: 'sell' })}>Sell</Button>
            </Stack>
          )}
        </TableCell>
      </TableRow>
      {(showPending || expanded) && (
        <TableRow>
          <TableCell colSpan={6} sx={{ bgcolor: 'grey.50', py: 1.5 }}>
            {showPending && <PendingTrade asset={asset} />}
            {expanded && !!asset.trades.length && <History asset={asset} onTrade={onTrade} recipientName={recipientName} />}
          </TableCell>
        </TableRow>
      )}
    </>
  );
}

export default function Assets() {
  const { data: assets, isFetching, error, refetch } = useGetAssetsQuery();
  const settings = useGetAssetLabelsQuery();
  const users = useGetOnBehalfUsersQuery();
  const labels = settings.data?.labels || [];
  const [recipient, setRecipient] = useState(SELF);
  const [dialog, setDialog] = useState(null);
  const selfIds = new Set(users.data?.selfIds);
  const names = new Map([[SELF, 'Self'], [ALL, 'All recipients']]);
  for (const [name, id] of Object.entries(users.data?.userKeyByName ?? {})) {
    if (!selfIds.has(id)) names.set(id, name);
  }
  names.set(UNASSIGNED, 'Unassigned');
  const filter = names.has(recipient) ? recipient : SELF;
  function recipientKey({ onBehalfId }) {
    if (selfIds.has(onBehalfId)) return SELF;
    return names.has(onBehalfId) ? onBehalfId : UNASSIGNED;
  }
  const recipientName = (trade) => names.get(recipientKey(trade));

  const visible = (assets || []).map((asset) => {
    const buys = asset.trades.filter((trade) => trade.type === 'buy');
    const recipients = new Set(buys.map(recipientKey));
    const pendingRecipient = asset.pending?.type === 'buy' && recipientKey(asset.pending);
    if (pendingRecipient) recipients.add(pendingRecipient);
    if (!recipients.size) recipients.add(UNASSIGNED);
    if (filter !== ALL && !recipients.has(filter)) return null;
    if (filter === ALL || recipients.size === 1) return { asset, recipients };

    const trades = buys.filter((trade) => recipientKey(trade) === filter);
    // A pending purchase for someone else doesn't change the current owner's balance.
    if (trades.length === buys.length) return { asset: { ...asset, hidePending: true }, recipients: [filter] };
    // Sales have no recipient, so a shared balance is only known for the whole holding.
    const sharedSale = trades.length > 0 && buys.length !== asset.trades.length;
    const filtered = {
      ...asset, trades, totalTrades: asset.trades.length, hidePending: pendingRecipient !== filter,
      quantityMicros: sharedSale ? null : trades.reduce((sum, trade) => sum + trade.quantityMicros, 0),
      costPaise: sharedSale ? null : trades.reduce((sum, trade) => sum + trade.cashPaise, 0),
      profitPaise: sharedSale ? null : 0,
    };
    return { asset: filtered, recipients: [filter] };
  }).filter(Boolean);
  const hasSharedSales = visible.some(({ asset }) => asset.costPaise == null);
  const total = (field) => visible.reduce((sum, { asset }) => sum + asset[field], 0);
  return (
    <Stack spacing={2.5} sx={{
      maxWidth: { xs: 'calc(100vw - 32px)', sm: 'calc(100vw - 48px)', md: 1200 },
      mx: 'auto', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere',
    }}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" gap={2} flexWrap="wrap">
        <Typography variant="h5" component="h1">Holdings</Typography>
        <Stack direction="row" alignItems="center" gap={1.5} flexWrap="wrap">
          <TextField select size="small" label="Filter by on-behalf" value={filter}
            onChange={(event) => setRecipient(event.target.value)} sx={{ minWidth: 170 }}>
            {[...names].map(([id, name]) => <MenuItem key={id} value={id}>{name}</MenuItem>)}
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
      {assets && !error && (!users.isLoading || filter === ALL) && (visible.length ? (
        <Box>
          <TableContainer component={Paper} variant="outlined" tabIndex={0}>
            <Table size="small" aria-label="Asset holdings" sx={{
              '& .MuiTableCell-alignRight, & .MuiTableCell-head': { whiteSpace: 'nowrap' },
              '& .MuiTableCell-head': { fontWeight: 600 },
            }}>
              <TableHead sx={{ bgcolor: 'grey.100' }}>
                <TableRow>
                  <TableCell>Asset</TableCell>
                  <TableCell>On behalf of</TableCell>
                  <TableCell align="right">Quantity held</TableCell>
                  <TableCell align="right">Holding cost</TableCell>
                  <TableCell align="right">Realised P/L</TableCell>
                  <TableCell align="right">Actions</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {visible.map(({ asset, recipients }) => (
                  <HoldingRow key={asset.id} asset={asset} onTrade={setDialog}
                    recipientName={recipientName} recipients={[...recipients].map((id) => names.get(id))}
                    label={labels.find((label) => label.id === asset.assetLabelId)} />
                ))}
              </TableBody>
              <TableFooter sx={{ bgcolor: '#f0f7f4', '& .MuiTableCell-root': { fontSize: 14, fontWeight: 600, border: 0 } }}>
                <TableRow>
                  <TableCell component="th" scope="row" colSpan={3}>{filter === ALL ? 'Portfolio total' : 'Shown holdings total'}</TableCell>
                  <TableCell align="right">{hasSharedSales ? '—' : money(total('costPaise'))}</TableCell>
                  <ProfitCell amount={hasSharedSales ? null : total('profitPaise')} />
                  <TableCell />
                </TableRow>
              </TableFooter>
            </Table>
          </TableContainer>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1.5 }}>
            Holding cost uses average purchase prices including fees. Realised profit or loss includes all completed sales.
            {hasSharedSales && ' Select All recipients to see balances for shared holdings with sales.'}
          </Typography>
        </Box>
      ) : assets.length ? (
        <Alert severity="info" action={<Button color="inherit" onClick={() => setRecipient(ALL)}>Show all</Button>}>
          No holdings match this on-behalf filter.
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
