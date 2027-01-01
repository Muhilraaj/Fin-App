import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Assets from './Assets';
import ManageAssetLabels from './ManageAssetLabels';
import {
  useGetAssetsQuery, useRecordAssetTradeMutation,
  useGetAssetLabelsQuery, useSaveAssetLabelMutation,
} from '../../stores/api/assetsApi';

jest.mock('../../stores/api/assetsApi', () => ({
  useGetAssetsQuery: jest.fn(), useRecordAssetTradeMutation: jest.fn(),
  useGetAssetLabelsQuery: jest.fn(), useSaveAssetLabelMutation: jest.fn(),
}));
jest.mock('../../stores/api/labelsApi', () => ({
  useGetExpenseLabelsQuery: () => ({ data: [{ id: 'gold', L1: 'Savings', L2: 'Gold' }] }),
  useGetIncomeLabelsQuery: () => ({ data: [{ id: 'sale', L1: 'Sales', L2: 'Gold' }] }),
}));
jest.mock('../../stores/api/usersApi', () => ({
  useGetOnBehalfUsersQuery: () => ({
    data: { options: ['Me', 'Family'], userKeyByName: { Me: 'me', Family: 'family' }, selfIds: ['me'] },
  }),
}));

const asset = {
  id: 'a', assetLabelId: 'gold-type', name: 'Gold', unit: 'g', quantityMicros: 1250000, costPaise: 11000, profitPaise: -50,
  trades: [{ id: 'b', type: 'buy', onBehalfId: 'me', quantityMicros: 1250000, amountPaise: 10900, feesPaise: 100, cashPaise: 11000 }],
};
const record = jest.fn();

const saveLabel = jest.fn();
const gold = {
  id: 'gold-type', name: 'Gold', unit: 'g', active: true, fields: ['Purity', 'Form', 'Vault'],
  fieldNames: { Vault: 'Vault', Purity: 'Purity', Form: 'Form' },
  requiredFields: {},
  fieldTypes: { Vault: 'value', Purity: 'dropdown', Form: 'dropdown' },
  fieldExamples: { Vault: 'Home safe' },
  fieldOptions: { Purity: ['18K', '22K', '24K'], Form: ['Coin', 'Bar'] }, expenseLabelId: 'gold', incomeLabelId: 'sale',
};
const change = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name) => fireEvent.click(screen.getByRole('button', { name }));
function select(label, name) {
  fireEvent.mouseDown(screen.getByRole('combobox', { name: label }));
  fireEvent.click(screen.getByRole('option', { name }));
}

function addGold() {
  render(<Assets />);
  click('Add asset');
  select(/Asset type/, 'Gold');
}

function savePurchase(quantity = '1') {
  change(/Quantity/, quantity);
  change(/Total before fees/, '100');
  select(/On behalf of/, 'Me');
  click('Save purchase');
}

beforeEach(() => {
  Object.defineProperty(window, 'crypto', { configurable: true, value: { randomUUID: () => 'trade-id' } });
  record.mockReset().mockResolvedValue({ data: null });
  saveLabel.mockReset().mockResolvedValue({ data: gold });
  useSaveAssetLabelMutation.mockReturnValue([saveLabel, {}]);
  useGetAssetLabelsQuery.mockReturnValue({ data: { version: 'v1', labels: [gold, { ...gold, id: 'land', name: 'Land', active: false }] } });
  useGetAssetsQuery.mockReturnValue({ data: [asset] });
  useRecordAssetTradeMutation.mockReturnValue([record, {}]);
});

test('Add asset records the first purchase with configured details in one request', async () => {
  useGetAssetsQuery.mockReturnValue({ data: [] });
  render(<Assets />);
  click('Add asset');
  fireEvent.mouseDown(screen.getByRole('combobox', { name: /Asset type/ }));
  expect(screen.queryByRole('option', { name: 'Land' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('option', { name: 'Gold' }));
  expect(screen.queryByLabelText(/Holding name|Expense label/)).not.toBeInTheDocument();
  select(/Purity/, '22K');
  select(/Form/, 'Coin');
  expect(screen.getByPlaceholderText('Home safe')).toHaveValue('');
  change(/Vault/, 'Home safe');
  savePurchase('2');
  await waitFor(() => expect(record).toHaveBeenCalledWith({
    assetId: undefined, body: expect.objectContaining({
      type: 'buy', assetLabelId: gold.id, unit: 'g', details: { Purity: '22K', Form: 'Coin', Vault: 'Home safe' },
      quantity: '2', amount: '100', onBehalfId: 'me',
    }),
  }));
  expect(record.mock.calls[0][0].body).not.toHaveProperty('labelId');
});

test('Add asset reuses an existing holding with matching details', async () => {
  useGetAssetsQuery.mockReturnValue({ data: [{ ...asset, details: { Purity: ' 22k ' } }] });
  addGold();
  select(/Purity/, '22K');
  savePurchase();
  await waitFor(() => expect(record).toHaveBeenCalledWith(expect.objectContaining({ assetId: 'a' })));
});

test('settings saves the unit and mappings with the original settings version', async () => {
  render(<ManageAssetLabels />);
  click('Edit Gold');
  change(/Unit/, 'oz');
  expect(screen.getByRole('combobox', { name: 'Input type for Purity' })).toHaveTextContent('Dropdown');
  change(/Detail name 1/, 'Karat');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Required on purchase for Karat' }));
  expect(screen.getByLabelText('Example for Vault')).toHaveValue('Home safe');
  select(/Input type for Vault/, 'Dropdown');
  expect(screen.queryByLabelText('Example for Vault')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Save label' })).toBeDisabled();
  change(/Choices for Vault/, ' Home \n\n Bank ');
  select(/Input type for Form/, 'Value');
  change(/Example for Form/, 'Jewellery');
  select(/Purchase expense label/, 'Unconfigured');
  fireEvent.click(screen.getByLabelText('Available for new holdings'));
  click('Save label');
  await waitFor(() => expect(saveLabel).toHaveBeenCalledWith({
    version: 'v1', label: {
      ...gold, fieldTypes: { Purity: 'dropdown', Form: 'value', Vault: 'dropdown' },
      fieldNames: { ...gold.fieldNames, Purity: 'Karat' }, requiredFields: { Purity: true },
      fieldOptions: { Purity: gold.fieldOptions.Purity, Vault: ['Home', 'Bank'] },
      fieldExamples: { Form: 'Jewellery' },
      unit: 'oz', active: false, expenseLabelId: '',
    },
  }));
});

test('adds a new asset label with independent expense and income defaults', async () => {
  render(<ManageAssetLabels />);
  click('Add asset label');
  change(/Asset label/, 'Silver');
  change(/Unit/, 'g');
  click('Add field');
  change(/Detail name 1/, 'Grade');
  select(/Purchase expense label/, 'Savings / Gold');
  select(/Sale income label/, 'Sales / Gold');
  click('Save label');
  await waitFor(() => expect(saveLabel).toHaveBeenCalledWith({
    version: 'v1', label: expect.objectContaining({
      name: 'Silver', unit: 'g', active: true, expenseLabelId: 'gold', incomeLabelId: 'sale',
      fields: ['trade-id'], fieldNames: { 'trade-id': 'Grade' }, fieldTypes: { 'trade-id': 'value' },
    }),
  }));
});

test.each(['buy', 'sell'])('edits a recent %s using the original trade ID and version', async (type) => {
  const trade = { ...asset.trades[0], type, timestamp: '2026-01-03 11:15:20', quantityMicros: 1250001,
    onBehalfId: type === 'buy' ? 'me' : '', note: 'Original', editExpiresAt: new Date(Date.now() + 60000).toISOString() };
  const expired = { ...trade, id: 'old', editExpiresAt: new Date(Date.now() - 1000).toISOString() };
  useGetAssetsQuery.mockReturnValue({ data: [{ ...asset, version: 'v1', trades: [expired, trade] }] });
  useGetAssetLabelsQuery.mockReturnValue({ data: { labels: [] } });
  render(<Assets />);
  if (type === 'sell') select('Filter by on-behalf', 'All recipients');
  click('Transaction history for Gold');
  click('Edit');
  expect(screen.getByLabelText(/Quantity/)).toHaveValue('1.250001');
  expect(screen.getByLabelText(/Total before fees/)).toHaveValue('109');
  expect(screen.getByLabelText(/Fees/)).toHaveValue('1');
  expect(screen.getByLabelText(/Note/)).toHaveValue('Original');
  expect(screen.queryByLabelText(/Asset type/)).not.toBeInTheDocument();
  if (type === 'buy') expect(screen.getByRole('combobox', { name: /On behalf of/ })).toHaveTextContent('Me');
  else expect(within(screen.getByRole('dialog')).queryByRole('combobox', { name: 'On behalf of' })).not.toBeInTheDocument();
  change(/Total before fees/, '123.45');
  change(/Note/, 'Updated');
  click('Save changes');
  await waitFor(() => expect(record).toHaveBeenCalledWith({
    assetId: asset.id, version: 'v1', body: expect.objectContaining({
      id: trade.id, type, amount: '123.45', fees: '1', timestamp: trade.timestamp, quantity: '1.250001', note: 'Updated',
    }),
  }));
});

test.each([['buy', 'expense'], ['sell', 'income']])('confirms deletion of a recent %s and its linked %s', async (type, linked) => {
  const trade = { ...asset.trades[0], type, timestamp: '2026-01-03 11:15:20', editExpiresAt: new Date(Date.now() + 60000).toISOString() };
  useGetAssetsQuery.mockReturnValue({ data: [{ ...asset, version: 'v1', trades: [trade] }] });
  render(<Assets />);
  if (type === 'sell') select('Filter by on-behalf', 'All recipients');
  click('Transaction history for Gold');
  click('Delete');
  expect(screen.getByRole('dialog')).toHaveTextContent('linked ' + linked);
  click('Cancel');
  expect(record).not.toHaveBeenCalled();
  click('Delete');
  click('Delete transaction');
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(record).toHaveBeenCalledWith({ assetId: asset.id, version: 'v1', deleting: true, body: { id: trade.id } });
});

test('removes Edit and Delete when an open history reaches the deadline', () => {
  jest.useFakeTimers();
  try {
    const trade = { ...asset.trades[0], editExpiresAt: new Date(Date.now() + 1000).toISOString() };
    useGetAssetsQuery.mockReturnValue({ data: [{ ...asset, version: 'v1', trades: [trade] }] });
    render(<Assets />);
    click('Transaction history for Gold');
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument();
    act(() => jest.advanceTimersByTime(1001));
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
  } finally {
    jest.useRealTimers();
  }
});

test('a missing default directs the user to Settings and prevents posting', () => {
  useGetAssetLabelsQuery.mockReturnValue({ data: { labels: [{ ...gold, expenseLabelId: '' }] } });
  render(<Assets />);
  click('Buy');
  expect(screen.getByRole('link', { name: 'Open asset labels' })).toHaveAttribute('href', '/page/manageAssetLabels');
  expect(screen.getByRole('button', { name: 'Save purchase' })).toBeDisabled();
});

test('compares holdings, totals only money and expands the selected history', () => {
  const sold = { id: 's', type: 'sell', quantityMicros: 1000000, amountPaise: 12000, feesPaise: 200,
    cashPaise: 11800, profitPaise: 1800, timestamp: '2026-04-05 11:15:00', note: 'Redeemed' };
  const bond = { ...asset, id: 'b', assetLabelId: 'bond', name: 'Bond', quantityMicros: 0, unit: 'bonds',
    costPaise: 0, profitPaise: sold.profitPaise, trades: [sold] };
  useGetAssetsQuery.mockReturnValue({ data: [asset, bond] });
  render(<Assets />);
  select('Filter by on-behalf', 'All recipients');
  const holdings = within(screen.getByRole('table', { name: 'Asset holdings' }));
  expect(holdings.getByRole('columnheader', { name: 'Quantity held' })).toBeInTheDocument();
  const total = within(holdings.getByRole('row', { name: /Portfolio total/ }));
  expect(total.getByText('₹110.00')).toBeInTheDocument();
  expect(total.getByText('₹17.50')).toBeInTheDocument();
  expect(within(holdings.getByRole('row', { name: /Bond/ })).getByRole('button', { name: 'Sell' })).toBeDisabled();
  click('Transaction history for Bond');
  const history = screen.getByRole('table', { name: 'Transaction history for Bond' });
  expect(history).toHaveTextContent('Redeemed');
  expect(history).toHaveTextContent('₹118.00');
  expect(history).not.toHaveTextContent('Bought');
  click('Transaction history for Bond');
  expect(history).not.toBeInTheDocument();
});

test('defaults to Self and filters purchases within a shared holding', () => {
  const familyBuy = { ...asset.trades[0], id: 'family-buy', onBehalfId: 'family', quantityMicros: 2000000, cashPaise: 5000 };
  const familyOnly = { ...asset, id: 'family-only', name: 'Silver', costPaise: 5000, trades: [familyBuy] };
  const unassigned = { ...asset, id: 'legacy', name: 'Legacy bond', trades: [{ ...familyBuy, onBehalfId: undefined }] };
  const shared = { ...asset, quantityMicros: 3250000, costPaise: 16000, trades: [...asset.trades, familyBuy] };
  useGetAssetsQuery.mockReturnValue({ data: [shared, familyOnly, unassigned] });
  render(<Assets />);
  const holdings = within(screen.getByRole('table', { name: 'Asset holdings' }));
  expect(screen.getByRole('combobox', { name: 'Filter by on-behalf' })).toHaveTextContent('Self');
  expect(holdings.getByRole('columnheader', { name: 'On behalf of' })).toBeInTheDocument();
  const goldRow = holdings.getByRole('row', { name: /Gold/ });
  expect(goldRow).not.toHaveTextContent('Family');
  expect(goldRow).toHaveTextContent('1.25 g');
  expect(holdings.queryByRole('row', { name: /Silver/ })).not.toBeInTheDocument();
  click('Transaction history for Gold');
  const history = within(screen.getByRole('table', { name: 'Transaction history for Gold' }));
  expect(history.getByRole('cell', { name: 'Self' })).toBeInTheDocument();
  expect(history.queryByText('Family')).not.toBeInTheDocument();
  select('Filter by on-behalf', 'Family');
  expect(history.queryByText('Self')).not.toBeInTheDocument();
  expect(goldRow).toHaveTextContent('2 g');
  expect(holdings.getByRole('row', { name: /Silver/ })).toBeInTheDocument();
  expect(holdings.getByRole('row', { name: /Shown holdings total/ })).toHaveTextContent('₹100.00');
  select('Filter by on-behalf', 'All recipients');
  expect(goldRow).toHaveTextContent('Self, Family');
  expect(goldRow).toHaveTextContent('3.25 g');
  select('Filter by on-behalf', 'Unassigned');
  expect(holdings.getByRole('row', { name: /Legacy bond/ })).toBeInTheDocument();
  expect(holdings.queryByRole('row', { name: /Silver/ })).not.toBeInTheDocument();
});

test('shows holdings and posts a purchase with fees and an expense recipient', async () => {
  render(<Assets />);
  expect(screen.getByRole('cell', { name: '1.25 g' })).toBeInTheDocument();
  expect(screen.getAllByText('-₹0.50')).toHaveLength(2);
  click('Buy');
  expect(screen.getByRole('combobox', { name: 'Purity' })).toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: 'Form' })).toBeInTheDocument();
  change(/Date and time/, '2026-01-03T11:15');
  change(/Quantity/, '0.25');
  change(/Total before fees/, '100.10');
  change(/Fees/, '0.20');
  expect(screen.queryByLabelText(/Expense label/)).not.toBeInTheDocument();
  select(/On behalf of/, 'Me');
  expect(screen.getByText(/Expense entry/)).toHaveTextContent('₹100.30');
  click('Save purchase');
  await waitFor(() => expect(record).toHaveBeenCalledWith({
    assetId: 'a', body: expect.objectContaining({
      type: 'buy', onBehalfId: 'me', timestamp: '2026-01-03 11:15:00',
      quantity: '0.25', amount: '100.10', fees: '0.20', id: 'trade-id',
    }),
  }));
});

test('posts a sale with net income and no recipient', async () => {
  render(<Assets />);
  click('Sell');
  change(/Quantity/, '1');
  change(/Total before fees/, '150');
  change(/Fees/, '2');
  expect(screen.queryByLabelText(/Income label/)).not.toBeInTheDocument();
  expect(within(screen.getByRole('dialog')).queryByRole('combobox', { name: 'On behalf of' })).not.toBeInTheDocument();
  expect(screen.getByText(/Income entry/)).toHaveTextContent('₹148.00');
  click('Save sale');
  await waitFor(() => expect(record).toHaveBeenCalledWith({
    assetId: 'a', body: expect.objectContaining({ type: 'sell', amount: '150', fees: '2' }),
  }));
});

test('buys into an existing holding without newly required details', async () => {
  useGetAssetLabelsQuery.mockReturnValue({ data: { labels: [{ ...gold, requiredFields: { Vault: true } }] } });
  render(<Assets />);
  click('Buy');
  expect(screen.getByLabelText('Vault')).not.toBeRequired();
  savePurchase();
  await waitFor(() => expect(record).toHaveBeenCalledWith(expect.objectContaining({
    assetId: 'a', body: expect.objectContaining({ details: {} }),
  })));
});

test('required dropdown and text fields use permanent keys after renaming', async () => {
  useGetAssetLabelsQuery.mockReturnValue({ data: { labels: [{
    ...gold, fieldNames: { ...gold.fieldNames, Purity: 'Karat' }, requiredFields: { Purity: true, Vault: true },
  }] } });
  useGetAssetsQuery.mockReturnValue({ data: [{ ...asset, details: { Purity: '22K', Vault: 'Bank' } }] });
  addGold();
  const save = screen.getByRole('button', { name: 'Save purchase' });
  expect(save).toBeDisabled();
  select(/Karat/, '22K');
  change(/Vault/, '  ');
  expect(save).toBeDisabled();
  change(/Vault/, 'Bank');
  expect(save).toBeEnabled();
  savePurchase();
  await waitFor(() => expect(record).toHaveBeenCalledWith(expect.objectContaining({
    assetId: asset.id, body: expect.objectContaining({ details: { Purity: '22K', Vault: 'Bank' } }),
  })));
});

test('matching a pending holding still allows choosing another holding', () => {
  useGetAssetsQuery.mockReturnValue({ data: [{ ...asset, pending: asset.trades[0] }] });
  addGold();
  const save = screen.getByRole('button', { name: 'Save purchase' });
  expect(save).toBeDisabled();
  expect(screen.getByRole('combobox', { name: /Asset type/ })).not.toHaveAttribute('aria-disabled', 'true');
  select(/Purity/, '24K');
  expect(save).toBeEnabled();
  expect(screen.getByText(/This purchase starts a new holding/)).toBeInTheDocument();
});

test('a pending trade can only be resumed with its existing ID', () => {
  useGetAssetsQuery.mockReturnValue({ data: [{ ...asset, pending: asset.trades[0] }] });
  render(<Assets />);
  expect(screen.queryByRole('button', { name: 'Buy' })).not.toBeInTheDocument();
  click('Finish transaction');
  expect(record).toHaveBeenCalledWith({ assetId: 'a', body: { id: 'b', retry: true } });
});
