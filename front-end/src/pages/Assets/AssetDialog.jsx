import { useState } from 'react';
import {
  Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, Stack, TextField, Typography,
} from '@mui/material';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import { useRecordAssetTradeMutation } from '../../stores/api/assetsApi';
import { money, quantity, toPaise } from './format';

dayjs.extend(utc);

export function AssetFormDialog({ title, action, color = 'success', cancel = 'Cancel', saving, canSave, save, close, children }) {
  async function submit(event) {
    event.preventDefault();
    if (!canSave) return;
    const result = await save();
    if (!result.error) close();
  }

  return (
    <Dialog open fullWidth maxWidth="sm" onClose={saving ? undefined : close}
      PaperProps={{ component: 'form', onSubmit: submit }}>
      <DialogTitle>{title}</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2.5} sx={{ pt: 1 }}>{children}</Stack>
      </DialogContent>
      <DialogActions>
        <Button disabled={saving} onClick={close}>{cancel}</Button>
        <Button type="submit" variant="contained" color={color} disabled={!canSave}>{action}</Button>
      </DialogActions>
    </Dialog>
  );
}

function detailKey(details = {}) {
  return JSON.stringify(Object.entries(details)
    .filter(([, value]) => value.trim())
    .map(([key, value]) => [key.toLowerCase(), value.trim().replace(/\s+/g, ' ').toLowerCase()])
    .sort(([a], [b]) => a.localeCompare(b)));
}

// Keep the full stored precision when pre-filling a purchase or sale.
function decimal(value, places) {
  const digits = String(value).padStart(places + 1, '0');
  const fraction = digits.slice(-places).replace(/0+$/, '');
  return digits.slice(0, -places) + (fraction ? '.' + fraction : '');
}

export default function AssetDialog({ asset, assets, trade, version, type = 'buy', labels, users, close, selectedQuantity }) {
  const buy = type === 'buy';
  const [fields, setFields] = useState(() => ({
    id: trade?.id || window.crypto.randomUUID(), type,
    timestamp: trade ? trade.timestamp.replace(' ', 'T') : dayjs().utcOffset(330).format('YYYY-MM-DDTHH:mm:ss'),
    quantity: trade ? decimal(trade.quantityMicros, 6) : '',
    amount: trade ? decimal(trade.amountPaise, 2) : '',
    fees: trade ? decimal(trade.feesPaise, 2) : '',
    onBehalfId: trade?.onBehalfId || '', note: trade?.note || '',
    assetLabelId: asset?.assetLabelId || '', details: asset?.details || {},
  }));
  const [record, { isLoading, error }] = useRecordAssetTradeMutation();
  const recipients = users.data?.options || [];
  const choices = labels.filter((label) => label.id === asset?.assetLabelId ||
    (label.active && (buy || label.unit === asset?.unit)));
  const selected = choices.find((label) => label.id === fields.assetLabelId);
  const details = detailKey(fields.details);
  const originalType = asset && (!asset.assetLabelId || asset.assetLabelId === selected?.id);
  const originalHolding = !!trade || (originalType && detailKey(asset.details) === details);
  const unit = originalHolding ? asset.unit : selected?.unit;
  const matches = originalHolding ? [asset] : assets.filter((item) =>
    item.assetLabelId === selected?.id && item.unit === unit && detailKey(item.details) === details);
  const target = matches.length === 1 ? matches[0] : undefined;
  const confirmed = !trade && target?.trades.some((saved) => saved.id === fields.id);
  const expired = trade && !(Date.parse(trade.editExpiresAt) > Date.now());
  const locked = isLoading || confirmed || expired;
  const configured = buy ? selected?.expenseLabelId : selected?.incomeLabelId;
  const detailValue = (id) => Object.hasOwn(fields.details, id) ? fields.details[id] : '';
  const required = (id) => buy && !target && selected.requiredFields[id] === true;
  const missingRequired = selected?.fields.some((id) => required(id) && !detailValue(id).trim());
  const canSave = !locked && !target?.pending && (trade ? !!version :
    selected && configured && !missingRequired && matches.length <= 1 && (target || selected.active));
  const fees = toPaise(fields.fees || '0');
  const net = toPaise(fields.amount) + (buy ? fees : -fees);
  const savedFields = originalType ? Object.keys(asset.details || {}) : [];
  const detailFields = buy ? [...new Set([...(selected?.fields || []), ...savedFields])] : savedFields;
  const bind = (key) => ({
    value: fields[key], disabled: locked,
    onChange: (event) => setFields({ ...fields, [key]: event.target.value }),
  });

  async function save() {
    let timestamp = fields.timestamp.replace('T', ' ');
    if (timestamp.length === 16) timestamp += ':00';
    const result = await record({ assetId: target?.id, version, body: { ...fields, unit, timestamp } });
    if (!trade && result.error?.data?.code === 'asset_cash_conflict') {
      setFields((current) => ({ ...current, id: window.crypto.randomUUID() }));
    }
    return result;
  }

  return (
    <AssetFormDialog title={trade ? (buy ? 'Edit purchase' : 'Edit sale') : (buy ? 'Buy asset' : 'Sell asset')}
      action={trade ? 'Save changes' : (buy ? 'Save purchase' : 'Save sale')}
      cancel="Close" close={close} saving={isLoading} canSave={canSave} save={save}>
      {trade ? <Typography fontWeight={600}>{asset.name}</Typography> : <>
        <TextField required select label="Asset type" value={selected?.id || ''} disabled={locked || (!buy && !!asset?.assetLabelId)}
          onChange={(event) => setFields({
            ...fields, assetLabelId: event.target.value,
            details: event.target.value === asset?.assetLabelId ? asset.details || {} : {},
          })}>
          {choices.map((label) => <MenuItem key={label.id} value={label.id}>{label.name}</MenuItem>)}
        </TextField>
        {!choices.length && <Alert severity="warning">Configure an asset type in Settings → Asset labels.</Alert>}
        {selected && !configured && (
          <Alert severity="warning">
            Set the default {buy ? 'purchase expense' : 'sale income'} label for {selected.name} before saving.
            <Button href="/page/manageAssetLabels" color="inherit">Open asset labels</Button>
          </Alert>
        )}
        {selected && <>
          {detailFields.map((field) => {
            const label = Object.hasOwn(selected.fieldNames, field) ? selected.fieldNames[field] : field;
            const value = detailValue(field);
            const options = buy && selected.fieldTypes[field] === 'dropdown' ? selected.fieldOptions[field] : null;
            return (
              <TextField key={field} label={label} value={value} select={!!options} disabled={locked}
                required={required(field)} inputProps={{ readOnly: !buy, maxLength: 100 }}
                placeholder={buy && Object.hasOwn(selected.fieldExamples || {}, field) ? selected.fieldExamples[field] : undefined}
                onChange={(event) => setFields({ ...fields, details: { ...fields.details, [field]: event.target.value } })}>
                {options && <MenuItem value="">None</MenuItem>}
                {options && value && !options.includes(value) && <MenuItem value={value}>{value}</MenuItem>}
                {options?.map((option) => <MenuItem key={option} value={option}>{option}</MenuItem>)}
              </TextField>
            );
          })}
          {matches.length > 1 && <Alert severity="warning">Several holdings match. Open the one you want and select Buy.</Alert>}
          {target && (!buy && selectedQuantity != null && selectedQuantity !== target.quantityMicros ? (
            <Alert severity="warning">
              {target.name} · Selected recipients hold {quantity(selectedQuantity, unit)} of {quantity(target.quantityMicros, unit)}.
              {' '}Sales apply to the combined holding and cannot be assigned to a recipient.
            </Alert>
          ) : <Typography variant="body2">{target.name} · {quantity(target.quantityMicros, unit)} held</Typography>)}
          {!matches.length && selected.active && <Typography variant="body2">This purchase starts a new holding. Matching purchases share an average cost.</Typography>}
          {!matches.length && !selected.active && <Alert severity="warning">Enable this asset type in Settings to start a new holding.</Alert>}
        </>}
      </>}
      {(selected || trade) && <>
        <TextField required label="Date and time (IST)" type="datetime-local" inputProps={{ step: 1 }}
          InputLabelProps={{ shrink: true }} {...bind('timestamp')} />
        <TextField required label={'Quantity (' + unit + ')'} inputProps={{ inputMode: 'decimal' }} {...bind('quantity')} />
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
          <TextField fullWidth required label="Total before fees (₹)" inputProps={{ inputMode: 'decimal' }} {...bind('amount')} />
          <TextField fullWidth label="Fees (₹)" placeholder="0" inputProps={{ inputMode: 'decimal' }} {...bind('fees')} />
        </Stack>
        {buy && users.isError && <Alert severity="error">Could not load on-behalf entries.</Alert>}
        {buy && users.isSuccess && !recipients.length && <Alert severity="warning">Add an on-behalf entry in Settings first.</Alert>}
        {buy && (
          <TextField required select label="On behalf of" {...bind('onBehalfId')}>
            {recipients.map((name) => <MenuItem key={name} value={users.data.userKeyByName[name]}>{name}</MenuItem>)}
          </TextField>
        )}
        <TextField label="Note" inputProps={{ maxLength: 500 }} {...bind('note')} />
        <Alert severity="info">
          {Number.isSafeInteger(net) && net >= 0 && <strong>{buy ? 'Expense' : 'Income'} entry · {money(net)}. </strong>}
          {trade ? 'Saving updates the linked entry and recalculates this holding.' :
            'Saving posts the ' + (buy ? 'purchase including fees to Expense' : 'sale after fees to Income') + ' using your default label.'}
          {' '}You can edit or delete this transaction in History for seven days after the original save.
        </Alert>
      </>}
      {expired && <Alert severity="warning">The seven-day edit window has ended.</Alert>}
      {confirmed && <Alert severity="success">Saved. You can close this form.</Alert>}
      {!confirmed && target?.pending && <Alert severity="warning">Choose a different holding or select Finish transaction on the dashboard.</Alert>}
      {!confirmed && !expired && !target?.pending && error && <Alert severity="error">{error.data?.error || 'Save could not be confirmed. Check the dashboard before entering it again.'}</Alert>}
    </AssetFormDialog>
  );
}
