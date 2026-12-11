import dagre from "@dagrejs/dagre";
import type { Edge, Node, Viewport } from "@xyflow/react";
import type { ErModel, ErLayout, ForeignKeyInfo, TableMetadata } from "../../types/domain";

export const ER_NODE_WIDTH = 300;
export const ER_NODE_HEADER_HEIGHT = 52;
export const ER_NODE_ROW_HEIGHT = 30;
export const ER_NODE_FOOTER_HEIGHT = 28;
export const ER_NODE_BORDER = 2;

export type ErObjectFilter = "all" | "table" | "view";

export interface ErTableNodeData extends Record<string, unknown> {
  table: TableMetadata;
  showFields: boolean;
  matchedColumns: string[];
  dimmed: boolean;
  [key: string]: unknown;
}

export type ErTableNode = Node<ErTableNodeData, "erTable">;

export interface ErEdgeData extends Record<string, unknown> {
  relationship: ForeignKeyInfo;
  sourceTable: TableMetadata;
  targetTable: TableMetadata;
  [key: string]: unknown;
}

export type ErRelationshipEdge = Omit<Edge<ErEdgeData>, "data"> & { data: ErEdgeData };

export function erTableId(table: Pick<TableMetadata, "name" | "schema">): string {
  return table.schema ? `${table.schema}.${table.name}` : table.name;
}

export function erTableLabel(table: Pick<TableMetadata, "name" | "schema">): string {
  return table.schema ? `${table.schema}.${table.name}` : table.name;
}

export function isErView(table: Pick<TableMetadata, "kind">): boolean {
  return /view/i.test(table.kind);
}

export function erNodeHeight(columnCount: number, showFields: boolean): number {
  return ER_NODE_HEADER_HEIGHT +
    ER_NODE_FOOTER_HEIGHT +
    ER_NODE_BORDER +
    (showFields ? columnCount * ER_NODE_ROW_HEIGHT : 0);
}

export function matchesErColumn(columnName: string, query: string): boolean {
  return columnName.toLocaleLowerCase().includes(query);
}

export function buildErGraph(model: ErModel): { nodes: ErTableNode[]; edges: ErRelationshipEdge[] } {
  const nodes: ErTableNode[] = [...model.tables]
    .sort((left, right) => erTableLabel(left).localeCompare(erTableLabel(right), undefined, { sensitivity: "base" }))
    .map((table) => ({
      id: erTableId(table),
      type: "erTable",
      position: { x: 0, y: 0 },
      data: {
        table,
        showFields: true,
        matchedColumns: [],
        dimmed: false,
      },
      style: { width: ER_NODE_WIDTH },
      dragHandle: ".er-table-node__header",
    }));

  const tableById = new Map(nodes.map((node) => [node.id, node.data.table]));
  const edges: ErRelationshipEdge[] = [];

  for (const sourceTable of model.tables) {
    const sourceId = erTableId(sourceTable);
    for (const relationship of sourceTable.foreign_keys) {
      const target = resolveReferencedTable(sourceTable, relationship, model.tables);
      if (!target) continue;

      const targetId = erTableId(target);
      if (!tableById.has(targetId)) continue;

      const sourceColumn = relationship.columns[0];
      const targetColumn = relationship.referenced_columns[0];
      edges.push({
        id: `${sourceId}:${targetId}:${relationship.name}:${relationship.columns.join(",")}`,
        source: sourceId,
        target: targetId,
        sourceHandle: sourceColumn ? `source:column:${sourceColumn}` : "table-source",
        targetHandle: targetColumn ? `target:column:${targetColumn}` : "table-target",
        type: "smoothstep",
        data: { relationship, sourceTable, targetTable: target },
      });
    }
  }

  return { nodes, edges };
}

function resolveReferencedTable(
  sourceTable: TableMetadata,
  relationship: ForeignKeyInfo,
  tables: TableMetadata[],
): TableMetadata | undefined {
  const namedTables = tables.filter((table) => table.name === relationship.referenced_table);
  if (namedTables.length === 0) return undefined;
  if (namedTables.length === 1) return namedTables[0];

  const sameSchema = namedTables.find((table) => table.schema === sourceTable.schema);
  if (sameSchema) return sameSchema;

  return namedTables.find((table) => table.schema === relationship.referenced_schema) ?? namedTables[0];
}

export function calculateErLayout(
  tables: TableMetadata[],
  edges: ErRelationshipEdge[],
  showFields: boolean,
): Record<string, { x: number; y: number }> {
  if (tables.length === 0) return {};

  const graph = new dagre.graphlib.Graph();
  graph.setGraph({
    rankdir: "LR",
    nodesep: 48,
    ranksep: 120,
    marginx: 48,
    marginy: 48,
    ranker: "network-simplex",
  });
  graph.setDefaultEdgeLabel(() => ({}));

  for (const table of tables) {
    graph.setNode(erTableId(table), {
      width: ER_NODE_WIDTH,
      height: erNodeHeight(table.columns.length, showFields),
    });
  }

  const visibleIds = new Set(tables.map(erTableId));
  for (const edge of edges) {
    if (visibleIds.has(edge.source) && visibleIds.has(edge.target)) {
      graph.setEdge(edge.source, edge.target);
    }
  }

  dagre.layout(graph);
  const positions: Record<string, { x: number; y: number }> = {};
  for (const table of tables) {
    const node = graph.node(erTableId(table));
    positions[erTableId(table)] = {
      x: node.x - ER_NODE_WIDTH / 2,
      y: node.y - erNodeHeight(table.columns.length, showFields) / 2,
    };
  }
  return positions;
}

export function createErNodes(
  model: ErModel,
  showFields: boolean,
  positions?: Record<string, { x: number; y: number }>,
): ErTableNode[] {
  return [...model.tables]
    .sort((left, right) => erTableLabel(left).localeCompare(erTableLabel(right), undefined, { sensitivity: "base" }))
    .map((table) => ({
      id: erTableId(table),
      type: "erTable",
      position: positions?.[erTableId(table)] ?? { x: 0, y: 0 },
      data: {
        table,
        showFields,
        matchedColumns: [],
        dimmed: false,
      },
      style: { width: ER_NODE_WIDTH },
      dragHandle: ".er-table-node__header",
    }));
}

export function applyErLayout(nodes: ErTableNode[], layout: ErLayout): ErTableNode[] {
  return nodes.map((node) => ({
    ...node,
    position: layout.positions[node.id] ?? node.position,
    data: { ...node.data, showFields: layout.show_fields },
  }));
}

export function latestErLayout(layouts: ErLayout[] | undefined): ErLayout | undefined {
  return layouts?.reduce<ErLayout | undefined>((latest, layout) => {
    if (!latest) return layout;
    return new Date(layout.updated_at).getTime() > new Date(latest.updated_at).getTime() ? layout : latest;
  }, undefined);
}

export function collectErPositions(
  nodes: ErTableNode[],
  viewport: Viewport,
): Pick<ErLayout, "positions" | "viewport" | "show_fields"> {
  return {
    positions: Object.fromEntries(nodes.map((node) => [node.id, { x: node.position.x, y: node.position.y }])),
    viewport: { x: viewport.x, y: viewport.y, zoom: viewport.zoom },
    show_fields: nodes[0]?.data.showFields ?? true,
  };
}

export function erGraphSummary(model: ErModel | undefined, edgeCount: number): string {
  if (!model) return "";
  const columnCount = model.tables.reduce((total, table) => total + table.columns.length, 0);
  return `${model.tables.length} tables · ${columnCount} fields · ${edgeCount} relationships`;
}
