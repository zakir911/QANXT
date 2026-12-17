/**
 * A table as a CSV file the browser saves.
 *
 * CSV rather than a workbook so it opens in Excel, Numbers, Google Sheets and any import tool
 * with no library behind it. A leading byte-order mark makes Excel read the text as UTF-8, and
 * a value that starts with = + - or @ is prefixed with an apostrophe so a test name can never
 * run as a formula on the machine that opens the file.
 */
export function toCsv(header: string[], rows: (string | number | null | undefined)[][]): string {
  const cell = (value: string | number | null | undefined) => {
    let text = value === null || value === undefined ? '' : String(value);
    // Only text is guarded: a duration of -5 written as '-5 would no longer sort as a number.
    if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return '\uFEFF' + [header, ...rows].map(row => row.map(cell).join(',')).join('\r\n');
}

export function downloadCsv(fileName: string, csv: string): void {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
