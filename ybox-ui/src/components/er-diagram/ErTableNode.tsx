import { memo } from "react";
import { Handle, Position, type NodeProps, type Node } from "@xyflow/react";
import { Binary, CalendarClock, Hash, KeyRound, Link2, ListChecks, Table2, Type } from "lucide-react";
import { cn } from "../../lib/utils";
import { isErView, type ErTableNodeData } from "./model";

function columnIcon(dataType: string) {
  const normalized = dataType.toLowerCase();
  if (/int|numeric|decimal|float|double|real|money/.test(normalized)) return Hash;
  if (/date|time/.test(normalized)) return CalendarClock;
  if (/bool|bit/.test(normalized)) return Binary;
  if (/json|blob|binary|bytea/.test(normalized)) return ListChecks;
  return Type;
}

function ErTableNodeComponent({ data, selected }: NodeProps<Node<ErTableNodeData, "erTable">>) {
  const { table, showFields, matchedColumns, dimmed } = data;
  const foreignKeys = new Map<string, string>();

  for (const relationship of table.foreign_keys) {
    relationship.columns.forEach((column, index) => {
      const target = relationship.referenced_columns[index] ?? relationship.referenced_columns[0];
      foreignKeys.set(column, `${relationship.referenced_table}.${target ?? ""}`);
    });
  }

  const primaryKeyCount = table.columns.filter((column) => column.primary_key).length;
  const view = isErView(table);

  return (
    <div
      className={cn("er-table-node", selected && "is-selected", dimmed && "is-dimmed")}
      title={table.comment || undefined}
    >
      <div className="er-table-node__header">
        <span className={cn("er-table-node__object-icon", view && "is-view")}>
          <Table2 size={16} strokeWidth={1.8} />
        </span>
        <div className="er-table-node__heading">
          <div className="er-table-node__title-row">
            <span className="er-table-node__title">{table.name}</span>
            {view && <span className="er-table-node__kind">VIEW</span>}
          </div>
          <span className="er-table-node__schema">{table.schema || table.database}</span>
        </div>
        <span className="er-table-node__count">{table.columns.length}</span>
        <Handle
          id="table-source"
          type="source"
          position={Position.Right}
          className="er-table-node__table-handle er-table-node__table-handle--source"
        />
        <Handle
          id="table-target"
          type="target"
          position={Position.Left}
          className="er-table-node__table-handle er-table-node__table-handle--target"
        />
      </div>

      {showFields && (
        <div className="er-table-node__fields">
          {table.columns.map((column) => {
            const ColumnIcon = columnIcon(column.data_type);
            const foreignKey = foreignKeys.get(column.name);
            const matched = matchedColumns.includes(column.name);
            return (
              <div
                key={column.name}
                className={cn(
                  "er-table-node__field",
                  column.primary_key && "is-primary-key",
                  foreignKey && "is-foreign-key",
                  matched && "is-match",
                )}
                title={[
                  `${column.name}: ${column.data_type}`,
                  column.nullable ? "Nullable" : "Not null",
                  column.primary_key ? "Primary key" : undefined,
                  foreignKey ? `References ${foreignKey}` : undefined,
                  column.comment,
                ].filter(Boolean).join(" · ")}
              >
                <span className="er-table-node__field-key" aria-label={column.primary_key ? "Primary key" : foreignKey ? "Foreign key" : undefined}>
                  {column.primary_key ? <KeyRound size={12} /> : foreignKey ? <Link2 size={12} /> : <ColumnIcon size={11} />}
                </span>
                <span className="er-table-node__field-name">{column.name}</span>
                <span className="er-table-node__field-type">{column.data_type}</span>
                <span className={cn("er-table-node__nullable", !column.nullable && "is-required")}>
                  {column.nullable ? "◇" : "•"}
                </span>
                <Handle
                  id={`target:column:${column.name}`}
                  type="target"
                  position={Position.Left}
                  className="er-table-node__column-handle er-table-node__column-handle--target"
                />
                <Handle
                  id={`source:column:${column.name}`}
                  type="source"
                  position={Position.Right}
                  className="er-table-node__column-handle er-table-node__column-handle--source"
                />
              </div>
            );
          })}
        </div>
      )}

      <div className="er-table-node__footer">
        <span className={cn(primaryKeyCount > 0 && "has-keys")}>
          <KeyRound size={11} /> {primaryKeyCount} PK
        </span>
        <span className={cn(table.foreign_keys.length > 0 && "has-keys")}>
          <Link2 size={11} /> {table.foreign_keys.length} FK
        </span>
      </div>
    </div>
  );
}

export const ErTableNode = memo(ErTableNodeComponent);
