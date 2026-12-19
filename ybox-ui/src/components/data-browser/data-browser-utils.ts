import type { ColumnInfo, DataFilter, DataRow } from "../../types/domain";

export function isTextColumn(column: ColumnInfo): boolean {
  return /char|text|clob|uuid|enum|set/i.test(column.data_type);
}

export function isNumericColumn(column: ColumnInfo): boolean {
  return /int|decimal|numeric|number|real|double|float|money/i.test(column.data_type);
}

export function isBooleanColumn(column: ColumnInfo): boolean {
  return /bool/i.test(column.data_type);
}

export function isTemporalColumn(column: ColumnInfo): boolean {
  return /date|time|timestamp|datetime/i.test(column.data_type);
}

export function isJsonColumn(column: ColumnInfo): boolean {
  return /json/i.test(column.data_type);
}

export function serializeCellValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "1" : "0";
  if (typeof value === "object") return JSON.stringify(value) ?? null;
  return String(value);
}

export function displayCellValue(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export function columnDefaultValue(column: ColumnInfo): string {
  // 数据库默认值不预填为可提交文本，避免把 CURRENT_TIMESTAMP 等表达式当字符串写入。
  if (
    !column.nullable
    && !column.auto_increment
    && isBooleanColumn(column)
    && (column.default_value === undefined || column.default_value === null || column.default_value === "")
  ) {
    return "0";
  }
  return "";
}

export function columnPlaceholder(column: ColumnInfo, insert: boolean): string {
  if (
    insert
    && column.default_value !== undefined
    && column.default_value !== null
    && column.default_value !== ""
  ) {
    return `默认: ${column.default_value}`;
  }
  return column.nullable ? "NULL" : "必填";
}

export function primaryKeyColumns(columns: ColumnInfo[]): ColumnInfo[] {
  return columns.filter((column) => column.primary_key);
}

export function isGeneratedOnInsert(column: ColumnInfo): boolean {
  if (column.auto_increment) return true;
  return /AUTOINCREMENT|NEXTVAL\s*\(/i.test(column.default_value ?? "");
}

export function rowIdentity(row: DataRow, keyColumns: ColumnInfo[]): string {
  return JSON.stringify(keyColumns.map((column) => row.values[column.name] ?? null));
}

export function hasRowIdentity(row: DataRow, keyColumns: ColumnInfo[]): boolean {
  return keyColumns.length > 0 && keyColumns.every(({ name }) => row.values[name] != null);
}

export function rowKeyValues(row: DataRow, keyColumns: ColumnInfo[]): Record<string, string | null> {
  return Object.fromEntries(
    keyColumns.map((column) => [column.name, serializeCellValue(row.values[column.name])]),
  );
}

export const FILTER_OPERATORS: Array<{ value: DataFilter["operator"]; label: string }> = [
  { value: "eq", label: "等于" },
  { value: "neq", label: "不等于" },
  { value: "contains", label: "包含" },
  { value: "gt", label: "大于" },
  { value: "gte", label: "大于等于" },
  { value: "lt", label: "小于" },
  { value: "lte", label: "小于等于" },
  { value: "is_null", label: "为 NULL" },
  { value: "not_null", label: "不为 NULL" },
];

