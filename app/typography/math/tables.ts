// Resolve legacy columnalign lists on the rendered copy. Row entries override
// table entries, and the last entry repeats across remaining logical columns.
export function alignMathColumns(doc: Document) {
  for (const table of doc.querySelectorAll("math mtable:is([columnalign], :has(> mtr[columnalign]))")) {
    const tableAlign = alignments(table);
    const occupiedUntil: number[] = [];
    const rows = table.querySelectorAll(":scope > mtr");
    for (const [index, row] of rows.entries()) {
      const columns = alignments(row) ?? tableAlign;
      let column = 0;
      for (const cell of row.querySelectorAll(":scope > mtd")) {
        while (occupiedUntil[column] > index) column++;
        if (columns && !cell.hasAttribute("columnalign")) {
          cell.setAttribute("columnalign", columns[Math.min(column, columns.length - 1)]);
        }
        const width = Math.min(1000, Math.max(1, parseInt(cell.getAttribute("columnspan") ?? "", 10) || 1));
        if (cell.hasAttribute("rowspan")) {
          const height = parseInt(cell.getAttribute("rowspan")!, 10);
          const end = height === 0 ? rows.length : index + Math.min(height, 65534);
          if (end > index + 1) {
            for (let i = column; i < column + width; i++) occupiedUntil[i] = end;
          }
        }
        column += width;
      }
    }
  }
}

function alignments(element: Element) {
  const value = element.getAttribute("columnalign")?.trim().toLowerCase();
  return value && /^(left|center|right)(\s+(left|center|right))*$/u.test(value)
    ? value.split(/\s+/u)
    : null;
}
