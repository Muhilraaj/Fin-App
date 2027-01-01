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

function filterBy(...choices) {
  fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Filter by on-behalf' }));
  for (const name of choices) fireEvent.click(screen.getByRole('option', { name }));
  fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
}

function openGold() {
  click(/^Gold /);
  click('Transaction history for Gold');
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
  if (type === 'sell') filterBy('All recipients');
  openGold();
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
  if (type === 'sell') filterBy('All recipients');
  openGold();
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
    openGold();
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
  openGold();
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
  filterBy('All recipients');
  expect(screen.getByText('Total cost').parentElement).toHaveTextContent('₹110.00');
  expect(screen.getByText('₹17.50')).toBeInTheDocument();
  click(/^Bond /);
  click('Transaction history for Bond');
  expect(screen.getByRole('button', { name: 'Sell' })).toBeDisabled();
  const history = screen.getByRole('table', { name: 'Transaction history for Bond' });
  expect(history).toHaveTextContent('Redeemed');
  expect(history).toHaveTextContent('₹118.00');
  expect(history).not.toHaveTextContent('Bought');
  click('Transaction history for Bond');
  expect(history).not.toBeInTheDocument();
});

test('expands type totals into holdings and sorts the selected history by IST date', () => {
  const buy = asset.trades[0];
  const coin = { ...asset, name: 'Gold · 22K · Coin', trades: [
    { ...buy, timestamp: '2026-03-02 09:00:00' },
    { ...buy, id: 'old', timestamp: '2025-12-01 09:00:00' },
    { ...buy, id: 'late', timestamp: '2026-03-02 12:00:00' },
  ] };
  const ring = { ...asset, id: 'ring', name: 'Gold · 22K · Jewellery' };
  useGetAssetsQuery.mockReturnValue({ data: [ring, coin] });
  render(<Assets />);
  const group = screen.getByRole('button', { name: /^Gold / });
  expect(group).toHaveTextContent('2.5 g');
  expect(group).toHaveTextContent('₹220.00');
  expect(group).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByText(/Jewellery/)).not.toBeInTheDocument();
  fireEvent.click(group);
  expect(screen.getByText(/Jewellery/)).toBeInTheDocument();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  click('Transaction history for Gold · 22K · Coin');
  const history = within(screen.getByRole('table'));
  const dates = () => history.getAllByRole('row').slice(1).map((row) => row.cells[0].textContent);
  const sorted = ['2026-03-02 12:00:00', '2026-03-02 09:00:00', '2025-12-01 09:00:00'];
  expect(dates()).toEqual(sorted);
  click('Date and time (IST)');
  expect(dates()).toEqual([...sorted].reverse());
  fireEvent.click(group);
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
});

test('multi-select updates shared history, group balances and portfolio totals together', () => {
  const familyBuy = { ...asset.trades[0], id: 'family-buy', onBehalfId: 'family', quantityMicros: 2000000, cashPaise: 5000 };
  const familyOnly = { ...asset, id: 'silver', assetLabelId: 'silver', name: 'Silver', costPaise: 5000, trades: [familyBuy] };
  const legacy = { ...familyBuy, id: 'legacy', onBehalfId: undefined };
  const shared = { ...asset, quantityMicros: 5250000, costPaise: 21000, trades: [...asset.trades, familyBuy, legacy] };
  useGetAssetsQuery.mockReturnValue({ data: [shared, familyOnly] });
  render(<Assets />);
  expect(screen.getByRole('combobox', { name: 'Filter by on-behalf' })).toHaveTextContent('Self');
  const goldRow = screen.getByRole('button', { name: /^Gold / });
  expect(goldRow).toHaveTextContent('1.25 g');
  expect(screen.queryByText('Silver')).not.toBeInTheDocument();
  openGold();
  const history = within(screen.getByRole('table'));
  expect(history.getByRole('cell', { name: 'Self' })).toBeInTheDocument();
  expect(history.queryByText('Family')).not.toBeInTheDocument();
  filterBy('Family');
  expect(history.getByText('Family')).toBeInTheDocument();
  expect(history.getByText('Self')).toBeInTheDocument();
  expect(history.queryByText('Unassigned')).not.toBeInTheDocument();
  expect(goldRow).toHaveTextContent('3.25 g');
  expect(screen.getByText('Total cost').parentElement).toHaveTextContent('₹210.00');
  filterBy('Self');
  expect(history.queryByText('Self')).not.toBeInTheDocument();
  expect(goldRow).toHaveTextContent('2 g');
  expect(screen.getByText('Total cost').parentElement).toHaveTextContent('₹100.00');
  filterBy('All recipients');
  expect(history.getByText('Unassigned')).toBeInTheDocument();
  expect(goldRow).toHaveTextContent('5.25 g');
  filterBy('Unassigned');
  expect(history.queryByText('Family')).not.toBeInTheDocument();
  expect(screen.queryByText('Silver')).not.toBeInTheDocument();
});

test('year and on-behalf filters apply to the same trades, totals and groups', () => {
  const buy = asset.trades[0];
  const trades = [
    { ...buy, timestamp: '2025-12-31 23:59:59' },
    { ...buy, id: 'second', timestamp: '2026-01-01 00:00:00' },
    { ...buy, id: 'family', onBehalfId: 'family', timestamp: '2026-07-12 15:00:00' },
  ];
  const silver = { ...asset, id: 'silver', assetLabelId: 'silver', name: 'Silver', trades: trades.slice(0, 1) };
  useGetAssetsQuery.mockReturnValue({ data: [{ ...asset, trades, quantityMicros: 3750000, costPaise: 33000 }, silver] });
  render(<Assets />);
  expect(screen.getByLabelText('Year')).toHaveDisplayValue('All years');
  change('Year', '2026');
  expect(screen.queryByText('Silver')).not.toBeInTheDocument();
  expect(screen.getAllByText('Purchases')[0].parentElement).toHaveTextContent('₹110.00');
  openGold();
  filterBy('Family');
  expect(screen.getAllByText('Purchases')[0].parentElement).toHaveTextContent('₹220.00');
  expect(screen.getByRole('button', { name: /^Gold / })).toHaveTextContent('2.5 g');
  expect(screen.getByRole('table')).not.toHaveTextContent('2025-');
  click('Previous year');
  expect(screen.getByRole('table')).toHaveTextContent('2025-12-31');
  expect(screen.getByRole('button', { name: 'Transaction history for Gold' })).not.toHaveTextContent('Family');
  expect(screen.getByRole('table')).not.toHaveTextContent('2026-');
  change('Year', '');
  expect(screen.getByText('Total cost').parentElement).toHaveTextContent('₹440.00');
});

test('annual activity shows sales of older units and keeps sell eligibility tied to current holdings', () => {
  const buy = { ...asset.trades[0], timestamp: '2025-03-04 09:00:00' };
  const sale = { id: 's', type: 'sell', quantityMicros: 1250000, amountPaise: 12000, feesPaise: 0,
    cashPaise: 12000, profitPaise: 1000, timestamp: '2026-05-06 12:00:00' };
  useGetAssetsQuery.mockReturnValue({ data: [{ ...asset, quantityMicros: 0, costPaise: 0, profitPaise: 1000, trades: [buy, sale] }] });
  render(<Assets />);
  change('Year', '2026');
  expect(screen.getAllByText('Purchases')[0].parentElement).toHaveTextContent('₹0.00');
  expect(screen.getByText('₹120.00 in sale proceeds')).toBeInTheDocument();
  const group = screen.getByRole('button', { name: /^Gold / });
  expect(group).toHaveTextContent('-1.25 g');
  expect(group).toHaveTextContent('₹10.00');
  openGold();
  expect(screen.getByRole('table')).not.toHaveTextContent('Bought');
  change('Year', '2025');
  expect(group).toHaveTextContent('₹110.00');
  expect(screen.getByRole('button', { name: 'Sell' })).toBeDisabled();
});

test('Self can be cleared before choosing a different recipient', () => {
  const trade = { ...asset.trades[0], onBehalfId: 'family' };
  useGetAssetsQuery.mockReturnValue({ data: [{ ...asset, trades: [trade] }] });
  render(<Assets />);
  filterBy('Self');
  expect(screen.getByText(/Choose one or more recipients/)).toBeInTheDocument();
  filterBy('Family');
  expect(screen.getByRole('combobox', { name: 'Filter by on-behalf' })).toHaveTextContent(/^Family$/);
  expect(screen.getByRole('button', { name: /^Gold / })).toHaveTextContent('1.25 g');
});

test('shared sales are included only when all buyers are selected', () => {
  const family = { ...asset.trades[0], id: 'family', onBehalfId: 'family' };
  const sale = { id: 'sale', type: 'sell', quantityMicros: 500000, cashPaise: 6000, amountPaise: 6000, profitPaise: 500 };
  useGetAssetsQuery.mockReturnValue({ data: [{ ...asset, trades: [...asset.trades, family, sale],
    quantityMicros: 2000000, profitPaise: 500, costPaise: 17600 }] });
  render(<Assets />);
  openGold();
  expect(screen.getByText('Total cost').parentElement).toHaveTextContent('—');
  expect(screen.queryByText('Sold')).not.toBeInTheDocument();
  filterBy('Family');
  expect(screen.getByText('Total cost').parentElement).toHaveTextContent('₹176.00');
  expect(screen.getByText('Sold')).toBeInTheDocument();
});

test('shared sales affect only the sale year and stay unattributed until all owners are selected', () => {
  const buy = { ...asset.trades[0], timestamp: '2025-04-01 10:00:00' };
  const family = { ...buy, id: 'family', onBehalfId: 'family' };
  const sale = { id: 's', type: 'sell', quantityMicros: 500000, cashPaise: 6000, amountPaise: 6000,
    profitPaise: 1600, timestamp: '2026-04-01 10:00:00' };
  useGetAssetsQuery.mockReturnValue({ data: [{ ...asset, trades: [buy, family, sale],
    quantityMicros: 2000000, costPaise: 17600, profitPaise: 1600 }] });
  render(<Assets />);
  change('Year', '2025');
  expect(screen.getByRole('button', { name: /^Gold / })).toHaveTextContent('1.25 g');
  expect(screen.getByText('No sales')).toBeInTheDocument();
  openGold();
  expect(screen.getByRole('button', { name: 'Sell' })).toBeDisabled();
  change('Year', '2026');
  expect(screen.getByText('Shared sales')).toBeInTheDocument();
  expect(screen.getByText('0 visible transactions · 2026')).toBeInTheDocument();
  expect(screen.queryByText('Sold')).not.toBeInTheDocument();
  filterBy('Family');
  expect(screen.getByText('Sold')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /^Gold / })).toHaveTextContent('-0.5 g');
  expect(screen.getByText('₹60.00 in sale proceeds')).toBeInTheDocument();
});

test('allocation combines the cost of one type across units while keeping quantities separate', () => {
  const ounces = { ...asset, id: 'oz', unit: 'oz', quantityMicros: 1000000 };
  useGetAssetsQuery.mockReturnValue({ data: [asset, ounces] });
  render(<Assets />);
  const chart = within(screen.getByText('Allocation by cost').parentElement);
  expect(chart.getByText('Gold').parentElement).toHaveTextContent('100.0%');
  expect(screen.getByText('1.25 g')).toBeInTheDocument();
  expect(screen.getByText('1 oz')).toBeInTheDocument();
});

test('a later buyer cannot change an earlier sale or appear in that year', () => {
  const buy = { ...asset.trades[0], timestamp: '2025-01-01 10:00:00' };
  const sale = { id: 's', type: 'sell', quantityMicros: 500000, cashPaise: 6000, amountPaise: 6000,
    profitPaise: 1600, timestamp: '2025-04-01 10:00:00' };
  const family = { ...buy, id: 'family', onBehalfId: 'family', timestamp: '2026-01-01 10:00:00' };
  useGetAssetsQuery.mockReturnValue({ data: [{ ...asset, trades: [buy, sale, family],
    quantityMicros: 2000000, costPaise: 17600, profitPaise: 1600 }] });
  render(<Assets />);
  expect(screen.getByText('Total cost').parentElement).toHaveTextContent('₹66.00');
  change('Year', '2025');
  openGold();
  expect(screen.getByRole('button', { name: /^Gold / })).toHaveTextContent('0.75 g');
  expect(screen.getByText('₹60.00 in sale proceeds')).toBeInTheDocument();
  filterBy('Family');
  expect(screen.getByRole('button', { name: 'Transaction history for Gold' })).not.toHaveTextContent('Family');
  filterBy('Self');
  expect(screen.getByText(/No transactions match/)).toBeInTheDocument();
});

test('Sell distinguishes the selected balance from the combined holding', () => {
  const family = { ...asset.trades[0], id: 'family', onBehalfId: 'family' };
  useGetAssetsQuery.mockReturnValue({ data: [{ ...asset, quantityMicros: 2500000, trades: [...asset.trades, family] }] });
  render(<Assets />);
  openGold();
  click('Sell');
  expect(screen.getByRole('dialog')).toHaveTextContent('Selected recipients hold 1.25 g of 2.5 g');
  expect(screen.getByRole('dialog')).toHaveTextContent('Sales apply to the combined holding');
});

test('a pending shared sale can be resumed under Self without showing other purchases', () => {
  const family = { ...asset.trades[0], id: 'family', onBehalfId: 'family' };
  const pending = { ...asset.trades[0], type: 'sell', id: 'sale', onBehalfId: undefined };
  useGetAssetsQuery.mockReturnValue({ data: [{ ...asset, trades: [...asset.trades, family], pending }] });
  render(<Assets />);
  openGold();
  expect(screen.getByRole('table')).not.toHaveTextContent('Family');
  click('Finish transaction');
  expect(record).toHaveBeenCalledWith({ assetId: asset.id, body: { id: 'sale', retry: true } });
});

test('a full shared sale clears the balance before a new Self purchase', () => {
  const buy = { ...asset.trades[0], timestamp: '2025-01-01 10:00:00' };
  const family = { ...buy, id: 'family', onBehalfId: 'family' };
  const sale = { id: 'sale', type: 'sell', timestamp: '2025-03-01 10:00:00', quantityMicros: 2500000,
    cashPaise: 24000, amountPaise: 24000, profitPaise: 2000 };
  const later = { ...buy, id: 'later', timestamp: '2026-04-01 10:00:00' };
  useGetAssetsQuery.mockReturnValue({ data: [{ ...asset, trades: [buy, family, sale, later], profitPaise: 2000 }] });
  render(<Assets />);
  expect(screen.getByText('Total cost').parentElement).toHaveTextContent('₹110.00');
  expect(screen.getByRole('button', { name: /^Gold / })).toHaveTextContent('1.25 g');
  expect(screen.getByText('Shared sales')).toBeInTheDocument();
  openGold();
  expect(screen.getByRole('button', { name: 'Sell' })).toBeEnabled();
  change('Year', '2026');
  expect(screen.getByRole('button', { name: 'Sell' })).toBeEnabled();
  change('Year', '2025');
  expect(screen.getByText('Shared sales')).toBeInTheDocument();
  filterBy('Family');
  expect(screen.getByText('₹240.00 in sale proceeds')).toBeInTheDocument();
});

test('a former owner cannot resume a sale on a later holding', () => {
  const buy = { ...asset.trades[0], timestamp: '2025-01-01 10:00:00' };
  const sale = { id: 'sale', type: 'sell', timestamp: '2025-02-01 10:00:00', quantityMicros: 1250000,
    cashPaise: 12000, amountPaise: 12000, feesPaise: 0, profitPaise: 1000 };
  const family = { ...buy, id: 'family', onBehalfId: 'family', timestamp: '2026-01-01 10:00:00' };
  const pending = { ...sale, id: 'next', timestamp: '2026-03-01 10:00:00' };
  useGetAssetsQuery.mockReturnValue({ data: [{ ...asset, trades: [buy, sale, family], pending }] });
  render(<Assets />);
  expect(screen.queryByText('Finish transaction')).not.toBeInTheDocument();
  change('Year', '2026');
  expect(screen.getByText(/No transactions match/)).toBeInTheDocument();
  filterBy('Family', 'Self');
  click('Finish transaction');
  expect(record).toHaveBeenCalledWith({ assetId: 'a', body: { id: 'next', retry: true } });
});

test('a pending sale edit keeps its label when the shared sale is filtered out', () => {
  const family = { ...asset.trades[0], id: 'family', onBehalfId: 'family' };
  const sale = { id: 'sale', type: 'sell', quantityMicros: 2500000, amountPaise: 24000, feesPaise: 0,
    cashPaise: 24000, profitPaise: 2000, timestamp: '2025-02-01 10:00:00' };
  useGetAssetsQuery.mockReturnValue({ data: [{ ...asset, trades: [...asset.trades, family, sale],
    quantityMicros: 0, costPaise: 0, pending: { ...sale, amountPaise: 25000 } }] });
  render(<Assets />);
  expect(screen.getByText(/Pending sale edit/)).toBeInTheDocument();
  expect(screen.getByText('Finish transaction')).toBeInTheDocument();
  openGold();
  expect(screen.queryByText('Sold')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: /^Gold / })).toHaveTextContent('0 g');
});

test('Equity and ETF have distinct chart colours even when both use shares', () => {
  const shares = (name) => ({ ...asset, name, id: name, assetLabelId: name, unit: 'shares' });
  useGetAssetsQuery.mockReturnValue({ data: [shares('Equity'), shares('ETF')] });
  const { container } = render(<Assets />);
  const strokes = [...container.querySelectorAll('.asset-chart circle')].map((circle) => circle.getAttribute('stroke'));
  expect(new Set(strokes).size).toBe(2);
});

test('Space toggles the focused recipient and keeps the menu open', () => {
  render(<Assets />);
  fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Filter by on-behalf' }));
  const family = screen.getByRole('option', { name: 'Family' });
  family.focus();
  for (const selected of ['true', 'false']) {
    fireEvent.keyDown(family, { key: ' ' });
    fireEvent.keyUp(family, { key: ' ' });
    expect(family).toHaveAttribute('aria-selected', selected);
  }
});

test('shows holdings and posts a purchase with fees and an expense recipient', async () => {
  render(<Assets />);
  expect(screen.getByText('1.25 g')).toBeInTheDocument();
  expect(screen.getAllByText('-₹0.50')).toHaveLength(2);
  openGold();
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
  openGold();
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
  openGold();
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

test('a pending trade can be resumed with its existing ID even when viewing another year', () => {
  const pending = { ...asset.trades[0], timestamp: '2026-02-01 12:00:00' };
  const prior = { ...pending, id: 'prior', timestamp: '2025-02-01 12:00:00' };
  useGetAssetsQuery.mockReturnValue({ data: [{ ...asset, trades: [prior], pending }] });
  render(<Assets />);
  change('Year', '2025');
  openGold();
  expect(screen.getByRole('table')).not.toHaveTextContent('2026-');
  expect(screen.queryByRole('button', { name: 'Buy' })).not.toBeInTheDocument();
  click('Finish transaction');
  expect(record).toHaveBeenCalledWith({ assetId: 'a', body: { id: 'b', retry: true } });
});
