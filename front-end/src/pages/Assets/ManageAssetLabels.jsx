import { useState } from 'react';
import {
  Alert, Box, Button, Card, Checkbox, Chip,
  FormControlLabel, LinearProgress, MenuItem, Stack, Switch, TextField, Typography,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import { useGetAssetLabelsQuery, useSaveAssetLabelMutation } from '../../stores/api/assetsApi';
import { useGetExpenseLabelsQuery, useGetIncomeLabelsQuery } from '../../stores/api/labelsApi';
import { AssetFormDialog } from './AssetDialog';
import { labelChoices } from './format';

const emptyLabel = { name: '', unit: '', fields: [], expenseLabelId: '', incomeLabelId: '', active: true };
const emptyDetail = { name: '', type: 'value', values: '', example: '', required: false };

function dropdownChoices(values) {
  return values.split('\n').map((value) => value.trim().replace(/\s+/g, ' ')).filter(Boolean);
}

function choicesError(values) {
  const choices = dropdownChoices(values);
  if (!choices.length) return 'Enter at least one choice.';
  if (choices.some((choice) => choice.length > 100)) return 'Use up to 100 characters per choice.';
  if (new Set(choices.map((choice) => choice.toLowerCase())).size !== choices.length) {
    return 'Enter each choice only once.';
  }
  return '';
}

function DetailEditor({ detail, index, disabled, onChange, onRemove }) {
  const { name, type, values, example } = detail;
  const title = name.trim() || 'field ' + (index + 1);
  const error = type === 'dropdown' ? choicesError(values) : '';
  const change = (key) => (event) => onChange({ ...detail, [key]: event.target.value });

  return (
    <Stack spacing={1.5} sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 1.5 }}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
        <TextField fullWidth required size="small" label={'Detail name ' + (index + 1)} value={name}
          disabled={disabled} inputProps={{ maxLength: 60 }} onChange={change('name')} />
        <TextField select size="small" label="Input type" sx={{ minWidth: 145 }}
          SelectProps={{ SelectDisplayProps: { 'aria-label': 'Input type for ' + title, 'aria-labelledby': undefined } }}
          value={type} disabled={disabled} onChange={change('type')}>
          <MenuItem value="value">Value</MenuItem>
          <MenuItem value="dropdown">Dropdown</MenuItem>
        </TextField>
      </Stack>
      {type === 'dropdown' ? (
        <TextField fullWidth required multiline minRows={2} maxRows={5} size="small"
          label={'Choices for ' + title} value={values} disabled={disabled}
          error={!!values && !!error} helperText={(values && error) || 'Enter one choice per line.'}
          onChange={change('values')} />
      ) : (
        <TextField fullWidth size="small" label={'Example for ' + title} value={example}
          helperText="Optional hint shown in the purchase form." disabled={disabled}
          inputProps={{ maxLength: 100 }} onChange={change('example')} />
      )}
      <Stack direction="row" justifyContent="space-between">
        <FormControlLabel label="Required on purchase" control={
          <Checkbox checked={detail.required} disabled={disabled} color="success"
            inputProps={{ 'aria-label': 'Required on purchase for ' + title }}
            onChange={(_, required) => onChange({ ...detail, required })} />
        } />
        <Button size="small" color="inherit" disabled={disabled}
          aria-label={'Remove ' + title} onClick={onRemove}>Remove field</Button>
      </Stack>
    </Stack>
  );
}

function DefaultLabel({ options, value, ...props }) {
  const missing = value && !options.some((option) => option.id === value);
  return (
    <TextField select value={value} {...props}>
      <MenuItem value="">Unconfigured</MenuItem>
      {missing && <MenuItem disabled value={value}>Unavailable label</MenuItem>}
      {options.map(({ id, name }) => <MenuItem key={id} value={id}>{name}</MenuItem>)}
    </TextField>
  );
}

function AssetLabelForm({ initial, expenses, income, close }) {
  const [label, setLabel] = useState(initial.label);
  const [details, setDetails] = useState(() => initial.label.fields.map((id) => ({
    id, name: initial.label.fieldNames[id],
    type: initial.label.fieldTypes[id],
    required: initial.label.requiredFields[id] === true,
    example: Object.hasOwn(initial.label.fieldExamples || {}, id) ? initial.label.fieldExamples[id] : '',
    values: Object.hasOwn(initial.label.fieldOptions, id) ? initial.label.fieldOptions[id].join('\n') : '',
  })));
  const [save, { isLoading, error }] = useSaveAssetLabelMutation();
  const canSave = !isLoading && label.name.trim() && label.unit.trim() && details.every((detail) =>
    detail.name.trim() && (detail.type === 'value' || !choicesError(detail.values)));
  const bind = (key) => ({
    value: label[key], disabled: isLoading,
    onChange: (event) => setLabel({ ...label, [key]: event.target.value }),
  });

  function submit() {
    const config = {
      fields: [], fieldNames: Object.create(null), requiredFields: Object.create(null),
      fieldTypes: Object.create(null), fieldOptions: Object.create(null), fieldExamples: Object.create(null),
    };
    for (const { id, name, required, type, values, example } of details) {
      config.fields.push(id);
      config.fieldNames[id] = name;
      config.fieldTypes[id] = type;
      if (required) config.requiredFields[id] = true;
      if (type === 'dropdown') config.fieldOptions[id] = dropdownChoices(values);
      else if (example.trim()) config.fieldExamples[id] = example.trim();
    }
    return save({ label: { ...label, ...config }, version: initial.version });
  }

  return (
    <AssetFormDialog title={label.id ? 'Edit asset label' : 'Add asset label'} action="Save label"
      close={close} saving={isLoading} canSave={canSave} save={submit}>
      <TextField required label="Asset label" placeholder="Gold" inputProps={{ maxLength: 60 }} {...bind('name')} />
      <TextField required label="Unit" placeholder="g" inputProps={{ maxLength: 24 }}
        helperText="New holdings use this unit. Existing holdings keep their original unit." {...bind('unit')} />
      <Stack spacing={1}>
        <Typography variant="subtitle2">Asset details</Typography>
        {details.map((detail, index) => (
          <DetailEditor key={detail.id} detail={detail} index={index} disabled={isLoading}
            onChange={(next) => setDetails(details.map((field, i) => i === index ? next : field))}
            onRemove={() => setDetails(details.filter((_, i) => i !== index))} />
        ))}
        <Button disabled={isLoading} sx={{ alignSelf: 'flex-start' }} startIcon={<AddIcon />}
          onClick={() => setDetails([...details, { ...emptyDetail, id: window.crypto.randomUUID() }])}>Add field</Button>
      </Stack>
      <Box>
        <Typography variant="subtitle2">Transaction defaults</Typography>
        <Typography variant="body2" color="text.secondary">
          Purchases and sales use these labels automatically. Set each default before recording that type of transaction.
        </Typography>
      </Box>
      <DefaultLabel label="Purchase expense label" options={expenses} {...bind('expenseLabelId')} />
      <DefaultLabel label="Sale income label" options={income} {...bind('incomeLabelId')} />
      <FormControlLabel label="Available for new holdings" control={
        <Switch checked={label.active} disabled={isLoading} color="success"
          onChange={(_, active) => setLabel({ ...label, active })} />
      } />
      {error && <Alert severity="error">{error.data?.error || 'Could not save this asset label.'}</Alert>}
    </AssetFormDialog>
  );
}

function mapping(options, id) {
  if (!id) return 'Unconfigured';
  return options.find((option) => option.id === id)?.name || 'Unavailable label';
}

export default function ManageAssetLabels() {
  const settings = useGetAssetLabelsQuery();
  const purchases = useGetExpenseLabelsQuery();
  const sales = useGetIncomeLabelsQuery();
  const [editing, setEditing] = useState(null);
  const expenses = labelChoices(purchases.data);
  const income = labelChoices(sales.data);
  const open = (label) => setEditing({ label, version: settings.data.version });
  const failed = settings.error || purchases.error || sales.error;
  const retry = () => [settings, purchases, sales].forEach((query) => query.refetch());

  return (
    <Stack spacing={2} sx={{ maxWidth: 900, mx: 'auto' }}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" gap={2} flexWrap="wrap">
        <Typography variant="h5" component="h1">Asset labels</Typography>
        <Button variant="contained" color="success" startIcon={<AddIcon />} onClick={() => open(emptyLabel)}
          disabled={!settings.data || !!failed}>Add asset label</Button>
      </Stack>
      <Typography color="text.secondary">
        Choose the unit for each asset and the labels used for purchases and sales.
      </Typography>
      {(settings.isFetching || purchases.isLoading || sales.isLoading) && <LinearProgress />}
      {failed && <Alert severity="error" action={<Button color="inherit" onClick={retry}>Retry</Button>}>
        {failed.data?.error || 'Could not load labels.'}
      </Alert>}
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(2, minmax(0, 1fr))' }, gap: 2 }}>
        {settings.data?.labels.map((label) => (
          <Card key={label.id} variant="outlined" sx={{ p: 2.5, overflowWrap: 'anywhere' }}>
            <Stack spacing={1.5}>
              <Stack direction="row" alignItems="center" gap={1}>
                <Typography variant="h6" component="h2">{label.name}</Typography>
                <Chip size="small" label={label.unit} />
                {!label.active && <Chip size="small" label="Inactive" />}
                <Button sx={{ ml: 'auto' }} disabled={!!failed} aria-label={'Edit ' + label.name} onClick={() => open(label)}>Edit</Button>
              </Stack>
              <Box>
                <Typography variant="caption" color="text.secondary">Asset details</Typography>
                {label.fields.length ? label.fields.map((field) => (
                  <Typography key={field} variant="body2">
                    {label.fieldNames[field]} · {label.fieldTypes[field] === 'value' ? 'Value' : 'Dropdown'}
                    {label.requiredFields[field] === true && ' · Required'}
                  </Typography>
                )) : <Typography variant="body2">Unit only</Typography>}
              </Box>
              <Box>
                <Typography variant="caption" color="text.secondary">Purchase expense</Typography>
                <Typography variant="body2">{mapping(expenses, label.expenseLabelId)}</Typography>
              </Box>
              <Box>
                <Typography variant="caption" color="text.secondary">Sale income</Typography>
                <Typography variant="body2">{mapping(income, label.incomeLabelId)}</Typography>
              </Box>
            </Stack>
          </Card>
        ))}
      </Box>
      {editing && <AssetLabelForm initial={editing} expenses={expenses} income={income} close={() => setEditing(null)} />}
    </Stack>
  );
}
