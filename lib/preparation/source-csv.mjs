/** Parse UTF-8 CSV, including quoted commas, newlines and escaped quotes. */
export function parseCsv(text) {
  text = text.replace(/^\uFEFF/, "");
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  function endRow() {
    row.push(field);
    if (row.length > 1 || field) rows.push(row);
    row = [];
    field = "";
  }
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && !field) quoted = true;
    else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\r" || char === "\n") {
      if (char === "\r" && text[i + 1] === "\n") i++;
      endRow();
    } else field += char;
  }
  if (quoted) throw new Error("Unterminated quoted CSV value");
  endRow();
  const header = rows.shift();
  if (!header || new Set(header).size !== header.length) throw new Error("Invalid CSV header");
  return rows.map((cells, index) => {
    if (cells.length !== header.length) throw new Error(`Invalid CSV row ${index + 2}`);
    return Object.fromEntries(header.map((name, i) => [name, cells[i]]));
  });
}
