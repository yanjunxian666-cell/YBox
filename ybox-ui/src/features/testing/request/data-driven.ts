export const maxDataRows = 200;
export const maxDataColumns = 50;
const variableNamePattern = /^[A-Za-z_][\w.-]*$/;

export type DataRow = Record<string, string>;

export function parseCsvRows(text: string): DataRow[] {
  const input = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (inQuotes) {
      if (char === "\"") {
        if (input[index + 1] === "\"") {
          field += "\"";
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
    } else if (char === "\"") {
      inQuotes = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\r" || char === "\n") {
      if (char === "\r" && input[index + 1] === "\n") index += 1;
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
    } else {
      field += char;
    }
  }
  if (inQuotes) throw new Error("CSV 中存在未闭合的引号。");
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  const filtered = rows.filter((cells) => cells.some((cell) => cell.trim() !== ""));
  if (!filtered.length) throw new Error("CSV 内容为空。");
  const headers = filtered[0].map((header) => header.trim());
  if (headers.some((header) => !variableNamePattern.test(header))) {
    throw new Error("CSV 首行需为变量名（字母或下划线开头，可包含字母、数字、下划线、点和连字符）。");
  }
  if (new Set(headers).size !== headers.length) throw new Error("CSV 变量名不能重复。");
  if (headers.length > maxDataColumns) throw new Error(`变量列不能超过 ${maxDataColumns} 个。`);
  const dataRows = filtered.slice(1).map((cells) => {
    if (cells.length > headers.length) throw new Error("CSV 行的列数超过表头列数。");
    const data: DataRow = {};
    headers.forEach((header, index) => {
      data[header] = cells[index] ?? "";
    });
    return data;
  });
  if (!dataRows.length) throw new Error("CSV 至少需要一行数据。");
  if (dataRows.length > maxDataRows) throw new Error(`数据行不能超过 ${maxDataRows} 行。`);
  return dataRows;
}

export function parseJsonRows(text: string): DataRow[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("数据不是有效的 JSON。");
  }
  const list = Array.isArray(data)
    ? data
    : data && typeof data === "object" && Array.isArray((data as { rows?: unknown }).rows)
      ? (data as { rows: unknown[] }).rows
      : null;
  if (!list) throw new Error("JSON 数据需为对象数组或 { rows: [...] } 格式。");
  if (!list.length) throw new Error("数据至少需要一行。");
  if (list.length > maxDataRows) throw new Error(`数据行不能超过 ${maxDataRows} 行。`);
  return list.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`第 ${index + 1} 行需为键值对象。`);
    const entries = Object.entries(raw as Record<string, unknown>);
    if (entries.length > maxDataColumns) throw new Error(`变量列不能超过 ${maxDataColumns} 个。`);
    const row: DataRow = {};
    for (const [name, value] of entries) {
      if (!variableNamePattern.test(name)) throw new Error(`变量名无效：${name}`);
      if (typeof value === "string") row[name] = value;
      else if (typeof value === "number" || typeof value === "boolean") row[name] = String(value);
      else if (value === null || value === undefined) row[name] = "";
      else throw new Error(`变量 ${name} 的值需为字符串、数字或布尔值。`);
    }
    return row;
  });
}

export function parseDataRows(text: string): DataRow[] {
  const trimmed = text.trim();
  if (!trimmed) throw new Error("请输入数据行（CSV 或 JSON）。");
  return trimmed.startsWith("[") || trimmed.startsWith("{") ? parseJsonRows(trimmed) : parseCsvRows(text);
}
