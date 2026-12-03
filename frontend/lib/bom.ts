export type Decision = 'pending' | 'approved' | 'excluded';
export type Review = {decision: Decision; note: string};
export type Line = {
  item: string; quantity: string; unit: string; rate: string | null;
  currency: string | null; amount: string | null; location: string; chunk: number; quote: string;
};
export type DocumentRecord = {
  id: string; filename: string; status: 'queued' | 'complete' | 'failed'; error?: string | null;
  result: {rows: Line[]; rejected: number; chunks: number} | null;
  reviews: Record<string, Review>;
};
export type Batch = {id: string; documents: DocumentRecord[]};
export type Summary = {
  id: string; created_at: string; total: number; complete: number; failed: number; first_filename: string;
};
export type Evidence = {filename: string; location: string; body: string};
export type LineView = Line & Review & {key: string; docId: string; filename: string; index: number};

export function flatten(documents: DocumentRecord[]): LineView[] {
  return documents.flatMap(doc => (doc.result?.rows || []).map((row, index) => ({
    ...row, ...(doc.reviews?.[index] || {decision: 'pending', note: ''}),
    key: `${doc.id}:${index}`, docId: doc.id, filename: doc.filename, index,
  })));
}

export function totals(rows: LineView[]) {
  const currencies = new Map<string, {value: bigint; scale: number}>();
  for (const row of rows) {
    if (row.amount === null || !row.currency) continue;
    // Existing batches can contain scientific notation from Python Decimal.
    const [mantissa, exponent = '0'] = row.amount.toLowerCase().split('e');
    const [integer, fraction = ''] = mantissa.split('.');
    const places = fraction.length - Number(exponent);
    const value = BigInt(integer + fraction) * 10n ** BigInt(Math.max(-places, 0));
    const rowScale = Math.max(places, 0);
    const existing = currencies.get(row.currency) || {value: 0n, scale: 0};
    const scale = Math.max(rowScale, existing.scale);
    currencies.set(row.currency, {
      scale,
      value: existing.value * 10n ** BigInt(scale - existing.scale) + value * 10n ** BigInt(scale - rowScale),
    });
  }
  return [...currencies].sort(([a], [b]) => a.localeCompare(b)).map(([currency, {value, scale}]) => {
    const base = 10n ** BigInt(scale);
    const fraction = scale ? (value % base).toString().padStart(scale, '0').replace(/0+$/, '') : '';
    return `${currency} ${(value / base).toLocaleString('en-AE')}${fraction ? '.' + fraction : ''}`;
  });
}

export function downloadCsv(rows: LineView[], filename: string) {
  const fields = ['filename','item','quantity','unit','rate','currency','amount','decision','note','location','chunk','quote'] as const;
  const escape = (value: string | number | null) => {
    const string = String(value ?? '');
    // Neutralize spreadsheet formulas, including values preceded by whitespace.
    return '"' + (/^\s*[=+\-@]|^[\t\r\n]/.test(string) ? "'" : '') + string.replaceAll('"', '""') + '"';
  };
  const content = [fields.join(','), ...rows.map(row => fields.map(key => escape(row[key])).join(','))].join('\r\n');
  const url = URL.createObjectURL(new Blob(['\uFEFF', content], {type:'text/csv;charset=utf-8'}));
  const link = Object.assign(document.createElement('a'), {href: url, download: filename});
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
