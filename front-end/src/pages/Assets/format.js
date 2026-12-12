const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const units = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 6 });

export const money = (paise) => rupees.format(paise / 100);
export const quantity = (micros, unit) => units.format(micros / 1e6) + ' ' + unit;

export function labelChoices(rows) {
  return (rows || []).map(({ id, L1, L2, L3 }) => ({
    id, name: [L1, L2, L3].filter(Boolean).join(' / '),
  })).sort((a, b) => a.name.localeCompare(b.name));
}

export function toPaise(value) {
  if (!/^([0-9]+([.][0-9]{0,2})?|[.][0-9]{1,2})$/.test(value)) return NaN;
  const [whole, fraction = ''] = value.split('.');
  return Number(whole + fraction.padEnd(2, '0'));
}
