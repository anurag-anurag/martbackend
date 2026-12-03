export const csvCell = value => {
  const text = String(value ?? '');
  return '"' + (/^\s*[=+\-@]/.test(Array.from(text, character => character.charCodeAt(0) < 32 ? ' ' : character).join('')) ? "'" : '') + text.replaceAll('"','""') + '"';
};

export const writeCSV = (res, name, headers, rows) => res.type('text/csv').attachment(name + '.csv').send('\ufeff' + [headers, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n'));
