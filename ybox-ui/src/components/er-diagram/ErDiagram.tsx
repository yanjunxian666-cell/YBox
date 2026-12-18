import {
  Background,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type NodeChange,
  type NodeTypes,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  ArrowDownToLine,
  Check,
  ChevronRight,
  CircleHelp,
  Download,
  Eye,
  EyeOff,
  FileImage,
  Filter,
  Focus,
  LayoutDashboard,
  LayoutTemplate,
  Link2,
  Loader2,
  Maximize2,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Save,
  Search,
  Share2,
  Table2,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toPng, toSvg } from "html-to-image";
import { toast } from "sonner";
import type { ErLayout, ErModel, TableMetadata } from "../../types/domain";
import { cn } from "../../lib/utils";
import {
  applyErLayout,
  buildErGraph,
  calculateErLayout,
  collectErPositions,
  createErNodes,
  ER_NODE_WIDTH,
  erGraphSummary,
  erTableId,
  erTableLabel,
  isErView,
  matchesErColumn,
  type ErObjectFilter,
  type ErRelationshipEdge,
  type ErTableNode,
} from "./model";
import { ErTableNode as ErTableNodeView } from "./ErTableNode";
import "./er-diagram.css";

const nodeTypes: NodeTypes = { erTable: ErTableNodeView };

export interface ErDiagramProps {
  connectionId: string;
  database: string;
  schema?: string;
  onOpenTable?: (table: TableMetadata) => void;
}

interface ErDiagramContentProps extends ErDiagramProps {
  model: ErModel;
  layouts: ErLayout[];
  loadingLayouts: boolean;
  loading: boolean;
  onRefresh: () => void;
  onSaveLayout: (
    name: string,
    state: Pick<ErLayout, "positions" | "viewport" | "show_fields">,
    replaceId?: string,
  ) => Promise<void>;
  onDeleteLayout: (layout: ErLayout) => Promise<void>;
}

function ErDiagramContent({
  model,
  layouts,
  loadingLayouts,
  loading,
  onRefresh,
  onSaveLayout,
  onDeleteLayout,
  onOpenTable,
}: ErDiagramContentProps) {
  const initialGraph = useMemo(() => buildErGraph(model), [model]);
  const initialLayout = useMemo(() => calculateErLayout(model.tables, initialGraph.edges, true), [model, initialGraph]);
  const [nodes, setNodes, onNodesChange] = useNodesState<ErTableNode>(createErNodes(model, true, initialLayout));
  const [edges, setEdges, onEdgesChange] = useEdgesState<ErRelationshipEdge>(initialGraph.edges);
  const [showFields, setShowFields] = useState(true);
  const [query, setQuery] = useState("");
  const [objectFilter, setObjectFilter] = useState<ErObjectFilter>("all");
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarTab, setSidebarTab] = useState<"tables" | "relationships">("tables");
  const [filterOpen, setFilterOpen] = useState(false);
  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  const [layoutMenuOpen, setLayoutMenuOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState<"png" | "svg" | null>(null);
  const [layoutName, setLayoutName] = useState("");
  const [loadedLayoutId, setLoadedLayoutId] = useState<string | null>(null);
  const [isFitted, setIsFitted] = useState(false);
  const [canvasReady, setCanvasReady] = useState(false);
  const canvasRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const applyingViewportRef = useRef(false);
  const { fitView, setViewport, getViewport, setCenter, zoomIn, zoomOut } = useReactFlow<ErTableNode, ErRelationshipEdge>();

  const tableMap = useMemo(() => new Map(model.tables.map((table) => [erTableId(table), table])), [model]);
  const relationships = useMemo(
    () => [...initialGraph.edges].sort((left, right) =>
      erTableLabel(left.data.sourceTable).localeCompare(erTableLabel(right.data.sourceTable), undefined, { sensitivity: "base" }) ||
      left.data.relationship.name.localeCompare(right.data.relationship.name),
    ),
    [initialGraph],
  );

  const filteredTables = useMemo(() => {
    const search = query.trim().toLocaleLowerCase();
    return [...model.tables]
      .filter((table) => objectFilter === "all" || (objectFilter === "view" ? isErView(table) : !isErView(table)))
      .filter((table) => !search || erTableLabel(table).toLocaleLowerCase().includes(search) || table.columns.some((column) => column.name.toLocaleLowerCase().includes(search)))
      .sort((left, right) => erTableLabel(left).localeCompare(erTableLabel(right), undefined, { sensitivity: "base" }));
  }, [model, objectFilter, query]);

  const relatedNodeIds = useMemo(() => {
    if (!selectedEdgeId) return null;
    const edge = edges.find((candidate) => candidate.id === selectedEdgeId);
    if (!edge) return null;
    return new Set([edge.source, edge.target]);
  }, [edges, selectedEdgeId]);

  const selectNode = useCallback((nodeId: string | null, focus = false) => {
    setSelectedEdgeId(null);
    setSelectedNodeId(nodeId);
    if (focus && nodeId) {
      setSidebarTab("relationships");
    }
  }, []);

  const selectEdge = useCallback((edgeId: string | null) => {
    setSelectedNodeId(null);
    setSelectedEdgeId(edgeId);
  }, []);

  useEffect(() => {
    setNodes(createErNodes(model, true, initialLayout));
    setEdges(initialGraph.edges);
    setShowFields(true);
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    setIsFitted(false);
  }, [initialGraph, initialLayout, model, setEdges, setNodes]);

  const fitCurrentView = useCallback(async () => {
    setIsFitted(false);
    await fitView({ padding: 0.16, duration: 350, maxZoom: 1 });
    setIsFitted(true);
  }, [fitView]);

  const focusTable = useCallback(async (tableId: string) => {
    const node = nodes.find((candidate) => candidate.id === tableId);
    if (!node) return;
    selectNode(tableId);
    await setCenter(node.position.x + ER_NODE_WIDTH / 2, node.position.y + (node.measured?.height ?? 100) / 2, {
      zoom: Math.max(0.85, Math.min(1.1, 900 / ER_NODE_WIDTH)),
      duration: 300,
    });
  }, [nodes, selectNode, setCenter]);

  const runLayout = useCallback((fit = true) => {
    const positions = calculateErLayout(model.tables, initialGraph.edges, showFields);
    setNodes((current) => current.map((node) => ({ ...node, position: positions[node.id] ?? node.position })));
    setLoadedLayoutId(null);
    if (fit) window.setTimeout(fitCurrentView, 60);
  }, [model, initialGraph, showFields, fitCurrentView, setNodes]);

  const toggleFields = useCallback(() => {
    const next = !showFields;
    setShowFields(next);
    setNodes((items) => items.map((node) => ({
      ...node,
      data: { ...node.data, showFields: next },
    })));
    setLoadedLayoutId(null);
  }, [setNodes, showFields]);

  useEffect(() => {
    if (isFitted || !canvasReady || nodes.length === 0) return;
    const timeout = window.setTimeout(() => {
      void fitCurrentView();
    }, 80);
    return () => window.clearTimeout(timeout);
  }, [canvasReady, fitCurrentView, isFitted, nodes.length]);

  useEffect(() => {
    setSelectedNodeId((current) => (current && tableMap.has(current) ? current : null));
    setSelectedEdgeId((current) => (current && edges.some((edge) => edge.id === current) ? current : null));
  }, [edges, tableMap]);

  const decoratedNodes = useMemo(() => {
    const search = query.trim().toLocaleLowerCase();
    const tableMatches = new Set(filteredTables.map(erTableId));
    return nodes.map((node) => {
      const matchedColumns = search
        ? node.data.table.columns.filter((column) => matchesErColumn(column.name, search)).map((column) => column.name)
        : [];
      return {
        ...node,
        selected: node.id === selectedNodeId,
        data: {
          ...node.data,
          showFields,
          matchedColumns,
          dimmed: relatedNodeIds ? !relatedNodeIds.has(node.id) : search.length > 0 && !tableMatches.has(node.id),
        },
      };
    });
  }, [filteredTables, nodes, query, relatedNodeIds, selectedNodeId, showFields]);

  const decoratedEdges = useMemo(() => edges.map((edge) => ({
    ...edge,
    sourceHandle: showFields && edge.data.relationship.columns[0] ? `source:column:${edge.data.relationship.columns[0]}` : "table-source",
    targetHandle: showFields && edge.data.relationship.referenced_columns[0] ? `target:column:${edge.data.relationship.referenced_columns[0]}` : "table-target",
    animated: edge.id === selectedEdgeId,
    className: cn(
      "er-diagram__edge",
      edge.id === selectedEdgeId && "is-selected",
      relatedNodeIds && ![edge.source, edge.target].every((nodeId) => relatedNodeIds.has(nodeId)) && "is-muted",
    ),
    style: {
      ...edge.style,
      strokeWidth: edge.id === selectedEdgeId ? 2.5 : 1.4,
      opacity: relatedNodeIds && ![edge.source, edge.target].every((nodeId) => relatedNodeIds.has(nodeId)) ? 0.16 : 1,
    },
    markerEnd: { type: MarkerType.ArrowClosed, color: "var(--er-edge)", width: 16, height: 16 },
  })), [edges, relatedNodeIds, selectedEdgeId]);

  const selectedEdge = selectedEdgeId ? edges.find((edge) => edge.id === selectedEdgeId) : undefined;
  const selectedTable = selectedNodeId ? tableMap.get(selectedNodeId) : undefined;

  const handleNodesChange = useCallback((changes: NodeChange<ErTableNode>[]) => {
    onNodesChange(changes);
    if (changes.some((change) => change.type === "position")) setLoadedLayoutId(null);
  }, [onNodesChange]);

  const handleEdgesChange = useCallback((changes: Parameters<typeof onEdgesChange>[0]) => {
    onEdgesChange(changes);
  }, [onEdgesChange]);

  const loadLayout = useCallback(async (layout: ErLayout) => {
    const nextNodes = applyErLayout(nodes, layout);
    setNodes(nextNodes);
      setShowFields(layout.show_fields);
      setNodes((current) => current.map((node) => ({
        ...node,
        data: { ...node.data, showFields: layout.show_fields },
      })));
    setLoadedLayoutId(layout.id);
    setLayoutMenuOpen(false);
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    if (layout.viewport) {
      setIsFitted(true);
      applyingViewportRef.current = true;
      await setViewport(layout.viewport, { duration: 300 });
      applyingViewportRef.current = false;
    } else {
      setIsFitted(false);
    }
    toast.success(`已加载布局「${layout.name}」`);
  }, [nodes, setNodes, setViewport]);

  const saveCurrentLayout = useCallback(async () => {
    if (!layoutName.trim()) {
      toast.error("请输入布局名称");
      return;
    }
    setSaving(true);
    try {
      await onSaveLayout(layoutName.trim(), collectErPositions(nodes, getViewport()), loadedLayoutId ?? undefined);
      setSaveDialogOpen(false);
      setLayoutName("");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "保存布局失败");
    } finally {
      setSaving(false);
    }
  }, [getViewport, layoutName, loadedLayoutId, nodes, onSaveLayout]);

  const exportImage = useCallback(async (format: "png" | "svg") => {
    const element = canvasRef.current;
    if (!element || exporting) return;
    const viewport = getViewport();
    setExporting(format);
    setLayoutMenuOpen(false);
    try {
      const width = element.clientWidth;
      const height = element.clientHeight;
      await fitView({ padding: 0.1, duration: 1, maxZoom: 1.4 });
      await new Promise<void>((resolve) => window.setTimeout(resolve, 80));
      const options = {
        backgroundColor: getComputedStyle(element).getPropertyValue("--er-canvas-bg").trim() || "#f8fafc",
        quality: 1,
        pixelRatio: 2,
        width,
        height,
        style: { width: `${width}px`, height: `${height}px` },
      };

      let dataUrl: string;
      if (format === "png") {
        dataUrl = await toPng(element, options);
      } else {
        dataUrl = await toSvg(element, options);
      }

      const anchor = document.createElement("a");
      anchor.download = `${model.database}${model.schema ? `-${model.schema}` : ""}-er.${format}`;
      anchor.href = dataUrl;
      anchor.click();
      toast.success(`已导出 ${format.toUpperCase()}`);
    } catch (error) {
      console.error("ER export failed", error);
      toast.error("导出失败，请重试");
    } finally {
      await setViewport(viewport, { duration: 1 });
      setExporting(null);
    }
  }, [exporting, fitView, getViewport, model, setViewport]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      }
      if (event.key === "Escape") {
        setFilterOpen(false);
        setLayoutMenuOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const handleRefresh = useCallback(() => {
    setLoadedLayoutId(null);
    onRefresh();
  }, [onRefresh]);

  const relationshipFilter = selectedTable
    ? relationships.filter((edge) => edge.source === erTableId(selectedTable) || edge.target === erTableId(selectedTable))
    : relationships;
  const visibleRelationshipCount = relationshipFilter.length;

  return (
    <section className="er-diagram" aria-label="实体关系图">
      <header className="er-diagram__toolbar">
        <div className="er-diagram__toolbar-title">
          <span className="er-diagram__title-icon"><Share2 size={18} /></span>
          <div>
            <h2>ER 图</h2>
            <span>{model.schema ? `${model.database} / ${model.schema}` : model.database}</span>
          </div>
          <span className="er-diagram__summary">{erGraphSummary(model, edges.length)}</span>
        </div>

        <div className="er-diagram__toolbar-actions">
          <div className="er-search">
            <Search size={14} />
            <input
              ref={searchRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索表或字段…"
              aria-label="搜索表或字段"
            />
            {query ? (
              <button type="button" onClick={() => setQuery("")} aria-label="清空搜索"><X size={13} /></button>
            ) : <kbd>⌘K</kbd>}
          </div>

          <div className="er-popover-anchor">
            <button type="button" className={cn("er-button", filterOpen && "is-active")} onClick={() => setFilterOpen((open) => !open)} title="筛选">
              <Filter size={14} />
              <span className="er-button__wide-label">筛选</span>
              {objectFilter !== "all" && <span className="er-button__badge" />}
            </button>
            {filterOpen && (
              <div className="er-popover er-filter-popover">
                <div className="er-popover__label">对象类型</div>
                {([
                  ["all", "全部对象"],
                  ["table", "仅数据表"],
                  ["view", "仅视图"],
                ] as const).map(([value, label]) => (
                  <button type="button" key={value} className={cn("er-filter-option", objectFilter === value && "is-active")} onClick={() => { setObjectFilter(value); setFilterOpen(false); }}>
                    <span>{label}</span>
                    {objectFilter === value && <Check size={14} />}
                  </button>
                ))}
              </div>
            )}
          </div>

          <button type="button" className={cn("er-button", showFields && "is-active")} onClick={toggleFields} title={showFields ? "隐藏字段" : "显示字段"}>
            {showFields ? <Eye size={14} /> : <EyeOff size={14} />}
            <span className="er-button__wide-label">{showFields ? "隐藏字段" : "显示字段"}</span>
          </button>

          <span className="er-toolbar-divider" />

          <button type="button" className="er-button" onClick={() => runLayout()} disabled={loading} title="自动布局">
            <LayoutTemplate size={14} />
            <span className="er-button__wide-label">自动布局</span>
          </button>

            <button type="button" className="er-button" onClick={() => setSaveDialogOpen(true)} disabled={loading} title="保存布局" aria-label="保存布局">
            <Save size={14} />
            <span className="er-button__wide-label">保存</span>
          </button>

          <div className="er-popover-anchor">
            <button type="button" className="er-button" onClick={() => setLayoutMenuOpen((open) => !open)} disabled={loading} title="更多操作">
              <MoreHorizontal size={16} />
            </button>
            {layoutMenuOpen && (
              <div className="er-popover er-action-menu">
                <button type="button" onClick={() => void exportImage("png")} disabled={exporting !== null}>
                  {exporting === "png" ? <Loader2 className="er-spin" size={14} /> : <FileImage size={14} />} 导出 PNG
                </button>
                <button type="button" onClick={() => void exportImage("svg")} disabled={exporting !== null}>
                  {exporting === "svg" ? <Loader2 className="er-spin" size={14} /> : <Download size={14} />} 导出 SVG
                </button>
                <div className="er-menu-separator" />
                <button type="button" onClick={handleRefresh} disabled={loading}>
                  <RefreshCw size={14} className={cn(loading && "er-spin")} /> 重新读取结构
                </button>
                <button type="button" onClick={() => void fitCurrentView()}>
                  <Focus size={14} /> 适应画布
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      <div className="er-diagram__body">
        <aside className={cn("er-sidebar", !sidebarOpen && "is-collapsed")}>
          <div className="er-sidebar__header">
            <div className="er-sidebar__tabs" role="tablist" aria-label="关系图侧栏">
              <button type="button" role="tab" aria-selected={sidebarTab === "tables"} className={cn(sidebarTab === "tables" && "is-active")} onClick={() => setSidebarTab("tables")}>
                数据表 <span>{model.tables.length}</span>
              </button>
              <button type="button" role="tab" aria-selected={sidebarTab === "relationships"} className={cn(sidebarTab === "relationships" && "is-active")} onClick={() => setSidebarTab("relationships")}>
                关系 <span>{relationships.length}</span>
              </button>
            </div>
            <button type="button" className="er-icon-button" onClick={() => setSidebarOpen(false)} title="收起侧栏">
              <PanelLeftClose size={15} />
            </button>
          </div>

          {sidebarTab === "tables" ? (
            <div className="er-sidebar__scroll">
              {filteredTables.length === 0 ? (
                <div className="er-sidebar__empty">
                  <Search size={20} />
                  <span>没有匹配的数据表</span>
                </div>
              ) : filteredTables.map((table) => {
                const tableId = erTableId(table);
                const relationshipCount = relationships.filter((edge) => edge.source === tableId || edge.target === tableId).length;
                return (
                  <button
                    type="button"
                    key={tableId}
                    className={cn("er-table-list-item", selectedNodeId === tableId && "is-active")}
                    onClick={() => void focusTable(tableId)}
                    onDoubleClick={() => onOpenTable?.(table)}
                    title="单击定位，双击查看数据"
                  >
                    <span className={cn("er-table-list-item__icon", isErView(table) && "is-view")}><Table2 size={14} /></span>
                    <span className="er-table-list-item__content">
                      <span className="er-table-list-item__name">{table.name}</span>
                      <span className="er-table-list-item__meta">
                        {table.columns.length} 字段{relationshipCount > 0 ? ` · ${relationshipCount} 关系` : ""}
                      </span>
                    </span>
                    <ChevronRight size={13} />
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="er-sidebar__scroll">
              {selectedTable && (
                <div className="er-selection-chip">
                  <span>仅显示 {selectedTable.name} 的关系</span>
                  <button type="button" onClick={() => selectNode(null)} title="显示全部关系"><X size={12} /></button>
                </div>
              )}
              {visibleRelationshipCount === 0 ? (
                <div className="er-sidebar__empty"><Link2 size={20} /><span>暂无外键关系</span></div>
              ) : relationshipFilter.map((edge) => (
                <button
                  type="button"
                  key={edge.id}
                  className={cn("er-relationship-item", selectedEdgeId === edge.id && "is-active")}
                  onClick={() => selectEdge(selectedEdgeId === edge.id ? null : edge.id)}
                >
                  <div className="er-relationship-item__title">
                    <Link2 size={12} />
                    <span>{edge.data.relationship.name || "外键"}</span>
                  </div>
                  <div className="er-relationship-item__tables">
                    <span>{edge.data.sourceTable.name}</span>
                    <span className="er-relationship-item__arrow">→</span>
                    <span>{edge.data.targetTable.name}</span>
                  </div>
                  <div className="er-relationship-item__columns">
                    {edge.data.relationship.columns.join(", ")} → {edge.data.relationship.referenced_columns.join(", ")}
                  </div>
                </button>
              ))}
            </div>
          )}

          <div className="er-sidebar__layouts">
            <div className="er-sidebar__section-title">
              <span><LayoutDashboard size={13} /> 已保存布局</span>
              <button type="button" className="er-icon-button" onClick={() => setSaveDialogOpen(true)} title="保存当前布局"><Save size={13} /></button>
            </div>
            {loadingLayouts ? (
              <div className="er-layout-loading"><Loader2 className="er-spin" size={13} /> 读取中…</div>
            ) : layouts.length === 0 ? (
              <p className="er-layout-empty">保存当前视图，方便下次继续。</p>
            ) : (
              <div className="er-layout-list">
                {layouts.map((layout) => (
                  <div key={layout.id} className={cn("er-layout-item", loadedLayoutId === layout.id && "is-active")}>
                    <button type="button" onClick={() => void loadLayout(layout)} title={layout.name}>
                      <span>{layout.name}</span>
                      <small>{new Date(layout.updated_at).toLocaleDateString()}</small>
                    </button>
                    <button type="button" className="er-layout-item__delete" onClick={() => void onDeleteLayout(layout)} title={`删除布局 ${layout.name}`}>
                      <Trash2 size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>

        {!sidebarOpen && (
          <button type="button" className="er-sidebar-reopen" onClick={() => setSidebarOpen(true)} title="展开侧栏">
            <PanelLeftOpen size={15} />
          </button>
        )}

        <div className="er-canvas-wrap">
          <div className="er-canvas" ref={canvasRef} onDoubleClick={(event) => {
            if ((event.target as HTMLElement).closest(".er-table-node")) return;
            selectEdge(null);
          }}>
            <ReactFlow<ErTableNode, ErRelationshipEdge>
              nodes={decoratedNodes}
              edges={decoratedEdges}
              nodeTypes={nodeTypes}
              onNodesChange={handleNodesChange}
              onEdgesChange={handleEdgesChange}
              onNodeClick={(_, node) => selectNode(node.id)}
              onNodeDoubleClick={(_, node) => onOpenTable?.(node.data.table)}
              onEdgeClick={(_, edge) => selectEdge(edge.id)}
              onPaneClick={() => { selectNode(null); selectEdge(null); }}
              onInit={() => setCanvasReady(true)}
              onMoveEnd={(_, viewport) => {
                setIsFitted(true);
                if (!applyingViewportRef.current && (Math.abs(viewport.x - getViewport().x) > 0.5 || Math.abs(viewport.y - getViewport().y) > 0.5)) {
                  setLoadedLayoutId(null);
                }
              }}
              fitView
              fitViewOptions={{ padding: 0.16, maxZoom: 1 }}
              minZoom={0.12}
              maxZoom={2}
              nodesConnectable={false}
              edgesFocusable
              nodesFocusable
              deleteKeyCode={null}
              selectionKeyCode="Shift"
              multiSelectionKeyCode="Shift"
              panOnDrag
              zoomOnScroll
              zoomOnPinch
              zoomOnDoubleClick={false}
              proOptions={{ hideAttribution: true }}
              defaultEdgeOptions={{
                type: "smoothstep",
                style: { stroke: "var(--er-edge)", strokeWidth: 1.4 },
              }}
            >
              <Background gap={22} size={1} color="var(--er-canvas-dot)" />
              <MiniMap
                position="bottom-left"
                pannable
                zoomable
                nodeColor={(node: ErTableNode) => isErView(node.data.table) ? "var(--er-minimap-view)" : "var(--er-minimap-node)"}
                nodeStrokeColor="var(--er-border-strong)"
                maskColor="var(--er-minimap-mask)"
                bgColor="var(--er-panel)"
                className="er-minimap"
              />
              <Controls
                showInteractive={false}
                position="bottom-right"
                className="er-controls"
                onZoomIn={() => void zoomIn({ duration: 150 })}
                onZoomOut={() => void zoomOut({ duration: 150 })}
                onFitView={() => void fitCurrentView()}
              />
            </ReactFlow>
          </div>

          <div className="er-canvas-status">
            <span className="er-canvas-status__live"><span /> 只读结构</span>
            <span>{nodes.length} 个对象</span>
            <span>{showFields ? "显示字段" : "紧凑视图"}</span>
            {loadedLayoutId && <span className="er-canvas-status__saved"><Check size={11} /> 已加载布局</span>}
          </div>

          <div className="er-canvas-hint">
            <span><Maximize2 size={11} /> 拖动画布</span>
            <span><Search size={11} /> 滚轮缩放</span>
            <span><ArrowDownToLine size={11} /> 双击表头查看数据</span>
          </div>

          {loading && (
            <div className="er-canvas-overlay">
              <div className="er-canvas-loading"><Loader2 className="er-spin" size={22} /><span>正在读取数据库结构…</span></div>
            </div>
          )}

          {nodes.length === 0 && !loading && (
            <div className="er-empty-state">
              <span><Table2 size={28} /></span>
              <h3>此 schema 没有可显示的对象</h3>
              <p>创建数据表后，ER 图会自动展示表结构及外键关系。</p>
              <button type="button" className="er-button" onClick={handleRefresh}><RefreshCw size={14} /> 重新读取</button>
            </div>
          )}
        </div>
      </div>

      {selectedEdge && (
        <div className="er-inspector">
          <div className="er-inspector__heading">
            <span className="er-inspector__icon"><Link2 size={15} /></span>
            <div><strong>{selectedEdge.data.relationship.name || "外键关系"}</strong><span>FOREIGN KEY</span></div>
            <button type="button" className="er-icon-button" onClick={() => selectEdge(null)}><X size={15} /></button>
          </div>
          <div className="er-inspector__path">
            <button type="button" onClick={() => void focusTable(selectedEdge.source)}>{selectedEdge.data.sourceTable.name}</button>
            <ChevronRight size={13} />
            <button type="button" onClick={() => void focusTable(selectedEdge.target)}>{selectedEdge.data.targetTable.name}</button>
          </div>
          <div className="er-inspector__columns">
            {selectedEdge.data.relationship.columns.map((column, index) => (
              <div key={`${column}-${index}`}>
                <code>{column}</code>
                <span>→</span>
                <code>{selectedEdge.data.relationship.referenced_columns[index] ?? "—"}</code>
              </div>
            ))}
          </div>
          {(selectedEdge.data.relationship.on_delete || selectedEdge.data.relationship.on_update) && (
            <div className="er-inspector__actions">
              {selectedEdge.data.relationship.on_delete && <span>ON DELETE <b>{selectedEdge.data.relationship.on_delete}</b></span>}
              {selectedEdge.data.relationship.on_update && <span>ON UPDATE <b>{selectedEdge.data.relationship.on_update}</b></span>}
            </div>
          )}
        </div>
      )}

      {saveDialogOpen && (
        <div className="er-dialog-backdrop" role="presentation" onMouseDown={() => setSaveDialogOpen(false)}>
          <form
            className="er-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="er-save-title"
            onMouseDown={(event) => event.stopPropagation()}
            onSubmit={(event) => { event.preventDefault(); void saveCurrentLayout(); }}
          >
            <div className="er-dialog__icon"><Save size={20} /></div>
            <h3 id="er-save-title">保存当前布局</h3>
            <p>保存数据表位置、缩放级别和字段显示状态。</p>
            <label>
              <span>布局名称</span>
              <input autoFocus value={layoutName} onChange={(event) => setLayoutName(event.target.value)} placeholder="例如：核心业务关系" maxLength={80} />
            </label>
            <div className="er-dialog__footer">
              <button type="button" className="er-button" onClick={() => setSaveDialogOpen(false)}>取消</button>
                <button type="submit" className="er-button er-button--primary" disabled={saving || !layoutName.trim()} aria-label={loadedLayoutId ? "更新布局" : "保存布局"}>
                {saving ? <Loader2 size={14} className="er-spin" /> : <Save size={14} />}
                {loadedLayoutId ? "更新布局" : "保存布局"}
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}

export function ErDiagram(props: ErDiagramProps) {
  const [model, setModel] = useState<ErModel | null>(null);
  const [layouts, setLayouts] = useState<ErLayout[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingLayouts, setLoadingLayouts] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);

  const loadData = useCallback(async (showLoading = true) => {
    const requestId = ++requestRef.current;
    if (showLoading) setLoading(true);
    setError(null);
    try {
      const [nextModel, nextLayouts] = await Promise.all([
        import("../../services/tauri").then((service) => service.api.getErModel(props.connectionId, props.database, props.schema)),
        import("../../services/tauri").then((service) => service.api.listErLayouts(props.connectionId, props.database)),
      ]);
      if (requestId !== requestRef.current) return;
      setModel(nextModel);
      setLayouts(nextLayouts);
    } catch (caught) {
      if (requestId !== requestRef.current) return;
      setModel(null);
      setLayouts([]);
      setError(caught instanceof Error ? caught.message : "读取数据库结构失败");
    } finally {
      if (requestId === requestRef.current) {
        setLoading(false);
        setLoadingLayouts(false);
      }
    }
  }, [props.connectionId, props.database, props.schema]);

  useEffect(() => {
    setModel(null);
    setLayouts([]);
    setError(null);
    void loadData();
    return () => { requestRef.current += 1; };
  }, [loadData]);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ connectionId?: string; database?: string }>).detail;
      if (detail?.connectionId === props.connectionId && detail?.database === props.database) {
        void loadData(false);
      }
    };
    window.addEventListener("ybox:schema-refreshed", handler);
    return () => window.removeEventListener("ybox:schema-refreshed", handler);
  }, [loadData, props.connectionId, props.database]);

  const saveLayout = useCallback(async (
    name: string,
    state: Pick<ErLayout, "positions" | "viewport" | "show_fields">,
    replaceId?: string,
  ) => {
    const payload: ErLayout = {
      id: replaceId ?? crypto.randomUUID(),
      connection_id: props.connectionId,
      database: props.database,
      schema: props.schema,
      name,
      ...state,
      updated_at: new Date().toISOString(),
    };
    const service = await import("../../services/tauri");
    await service.api.saveErLayout(payload);
    const nextLayouts = await service.api.listErLayouts(props.connectionId, props.database);
    setLayouts(nextLayouts);
    toast.success(replaceId ? "布局已更新" : "布局已保存");
  }, [props.connectionId, props.database, props.schema]);

  const deleteLayout = useCallback(async (layout: ErLayout) => {
    try {
      const service = await import("../../services/tauri");
      await service.api.deleteErLayout(layout.id);
      setLayouts((current) => current.filter((candidate) => candidate.id !== layout.id));
      toast.success("布局已删除");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "删除布局失败");
    }
  }, []);

  if (error) {
    return (
      <section className="er-diagram er-diagram--error">
        <div className="er-empty-state">
          <span><CircleHelp size={28} /></span>
          <h3>无法读取 ER 图</h3>
          <p>{error}</p>
          <button type="button" className="er-button er-button--primary" onClick={() => void loadData()}><RefreshCw size={14} /> 重试</button>
        </div>
      </section>
    );
  }

  if (!model) {
    return (
      <section className="er-diagram">
        <div className="er-diagram__initial-loading"><Loader2 className="er-spin" size={24} /><span>正在读取数据库结构…</span></div>
      </section>
    );
  }

  return (
    <ReactFlowProvider key={`${props.connectionId}:${props.database}:${props.schema ?? ""}`}>
      <ErDiagramContent
        {...props}
        model={model}
        layouts={layouts
          .filter((layout) => (layout.schema ?? "") === (model.schema ?? ""))
          .sort((left, right) => new Date(right.updated_at).getTime() - new Date(left.updated_at).getTime())}
        loadingLayouts={loadingLayouts}
        loading={loading}
        onRefresh={() => void loadData(true)}
        onSaveLayout={saveLayout}
        onDeleteLayout={deleteLayout}
      />
    </ReactFlowProvider>
  );
}
