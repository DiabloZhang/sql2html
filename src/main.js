import ace from "ace-builds/src-noconflict/ace";
import "ace-builds/src-noconflict/mode-sql";
import "ace-builds/src-noconflict/theme-tomorrow_night_eighties";
import "./styles.css";
import { REFERENCE_SQL } from "./data/referenceSql.js";

const Range = ace.require("ace/range").Range;
const NODE_WIDTH = 344;
const NODE_HEIGHT = 258;
const NODE_HEADER_OFFSET_Y = 126;
const EDGE_END_GAP = 14;
const COLUMN_WIDTH = 428;
const ROW_HEIGHT = 292;
const VIEWPORT_PADDING_X = 48;
const VIEWPORT_PADDING_Y = 36;

const elements = {
  analyzeBtn: document.querySelector("#analyzeBtn"),
  canvasSummary: document.querySelector("#canvasSummary"),
  canvasTitle: document.querySelector("#canvasTitle"),
  capabilityBadge: document.querySelector("#capabilityBadge"),
  developerBtn: document.querySelector("#developerBtn"),
  developerCloseBtn: document.querySelector("#developerCloseBtn"),
  developerModeBadge: document.querySelector("#developerModeBadge"),
  developerPanel: document.querySelector("#developerPanel"),
  developerParsedBody: document.querySelector("#developerParsedBody"),
  developerPassList: document.querySelector("#developerPassList"),
  developerPassTitle: document.querySelector("#developerPassTitle"),
  developerRequestBody: document.querySelector("#developerRequestBody"),
  developerResponseBody: document.querySelector("#developerResponseBody"),
  graphEdges: document.querySelector("#graphEdges"),
  graphHtmlFrame: document.querySelector("#graphHtmlFrame"),
  graphNodes: document.querySelector("#graphNodes"),
  loadingMessage: document.querySelector("#loadingMessage"),
  loadingOverlay: document.querySelector("#loadingOverlay"),
  loadingPass: document.querySelector("#loadingPass"),
  loadingTraceMarquee: document.querySelector("#loadingTraceMarquee"),
  graphStage: document.querySelector("#graphStage"),
  graphSurface: document.querySelector("#graphSurface"),
  graphViewport: document.querySelector("#graphViewport"),
  modeSelect: document.querySelector("#modeSelect"),
  paneDivider: document.querySelector("#paneDivider"),
  renderModeSelect: document.querySelector("#renderModeSelect"),
  sampleBtn: document.querySelector("#sampleBtn"),
  sqlEditor: document.querySelector("#sqlEditor"),
  statusMessage: document.querySelector("#statusMessage"),
  zoomInBtn: document.querySelector("#zoomInBtn"),
  zoomOutBtn: document.querySelector("#zoomOutBtn"),
  zoomResetBtn: document.querySelector("#zoomResetBtn"),
  zoomValue: document.querySelector("#zoomValue"),
};

const state = {
  analysis: null,
  developerTrace: null,
  developerTraceIndex: 0,
  draggingCanvas: false,
  draggingDivider: false,
  editor: null,
  fitZoomPending: true,
  panStartScrollLeft: 0,
  panStartScrollTop: 0,
  panStartX: 0,
  panStartY: 0,
  selectedBlockId: null,
  service: null,
  loadingTicker: null,
  loadingTraceLines: [],
  loadingStep: 0,
  zoom: 1,
};

initialize();

async function initialize() {
  initializeEditor();
  renderEmptyState();
  bindEvents();
  await loadServiceHealth();
}

function initializeEditor() {
  state.editor = ace.edit(elements.sqlEditor);
  state.editor.session.setMode("ace/mode/sql");
  state.editor.setTheme("ace/theme/tomorrow_night_eighties");
  state.editor.setOptions({
    fontFamily: "'IBM Plex Mono', 'SFMono-Regular', monospace",
    fontSize: "10px",
    showPrintMargin: false,
    tabSize: 4,
    useSoftTabs: true,
    wrap: true,
    highlightActiveLine: true,
    enableBasicAutocompletion: false,
    enableLiveAutocompletion: false,
    useWorker: false,
  });
  state.editor.session.setUseWorker(false);
  state.editor.setValue(REFERENCE_SQL, -1);
}

function bindEvents() {
  elements.sampleBtn.addEventListener("click", () => {
    state.editor.setValue(REFERENCE_SQL, -1);
  });

  elements.analyzeBtn.addEventListener("click", runAnalysis);
  elements.developerBtn.addEventListener("click", openDeveloperPanel);
  elements.developerCloseBtn.addEventListener("click", closeDeveloperPanel);
  bindDividerResize();
  bindZoomControls();
  bindCanvasPan();

  state.editor.commands.addCommand({
    name: "generateMap",
    bindKey: { win: "Ctrl-Enter", mac: "Command-Enter" },
    exec: runAnalysis,
  });
}

async function loadServiceHealth() {
  try {
    const response = await fetch("/api/health");
    const payload = await response.json();
    state.service = payload;
    updateCapabilityBadge();
  } catch (error) {
    console.error(error);
    elements.capabilityBadge.textContent = "OFFLINE";
    elements.capabilityBadge.className = "capability-badge is-offline";
  }
}

function updateCapabilityBadge() {
  if (!state.service) {
    return;
  }

  if (state.service.apiConfigured) {
    elements.capabilityBadge.textContent = `LIVE · ${state.service.model}`;
    elements.capabilityBadge.className = "capability-badge is-live";
  } else {
    elements.capabilityBadge.textContent = "MOCK ONLY";
    elements.capabilityBadge.className = "capability-badge is-mock";
  }
}

async function runAnalysis() {
  const sql = state.editor.getValue().trim();
  if (!sql) {
    setStatus("请先粘贴 SQL。", "error");
    return;
  }

  elements.analyzeBtn.disabled = true;
  state.loadingTraceLines = buildLoadingTraceLines({
    mode: elements.modeSelect.value,
    renderMode: elements.renderModeSelect.value,
    model: state.service?.model || "unknown",
    sql,
  });
  setLoadingState(true);
  setStatus("正在执行关系、语义和图投影分析...", "loading");

  try {
    const response = await fetch("/api/analyze", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        sql,
        mode: elements.modeSelect.value,
        renderMode: elements.renderModeSelect.value,
      }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(payload.error || "Analyze failed");
    }

    state.analysis = payload;
    state.developerTrace = payload.developerTrace ?? null;
    state.developerTraceIndex = 0;
    state.fitZoomPending = true;
    state.selectedBlockId = payload.analysis.blocks[0]?.block_id ?? null;
    renderDeveloperPanel();
    renderCanvasMeta();
    renderGraph();

    const runtimeLabel = payload.runtime.modeUsed.toUpperCase();
    const renderLabel = payload.runtime.renderModeUsed === "llm-html" ? "LLM HTML" : "STRUCTURED";
    const relationCount = payload.analysis.relations?.length ?? 0;
    const warnings = payload.analysis.warnings.length
      ? ` 提示：${payload.analysis.warnings.join(" | ")}`
      : "";
    setStatus(
      `${runtimeLabel} · ${renderLabel} · ${payload.analysis.blocks.length} 个块 · ${relationCount} 条关系 · ${payload.analysis.graph.edges.length} 条边。${warnings}`,
      payload.analysis.warnings.length ? "warning" : "success",
    );
  } catch (error) {
    console.error(error);
    setStatus(error.message || "分析失败", "error");
  } finally {
    setLoadingState(false);
    elements.analyzeBtn.disabled = false;
  }
}

function renderCanvasMeta() {
  const { analysis, runtime } = state.analysis;
  elements.canvasTitle.textContent = analysis.title || "CTE Flowboard";
  const warningText = analysis.warnings.length ? ` · 提示：${analysis.warnings.join(" | ")}` : "";
  const renderText = runtime.renderModeUsed === "llm-html" ? "LLM HTML" : "STRUCTURED";
  elements.canvasSummary.textContent = `${runtime.modeUsed.toUpperCase()} · ${renderText} · ${analysis.summary}${warningText}`;
}

function renderGraph() {
  if (shouldRenderHtmlExperiment()) {
    renderHtmlExperiment();
    return;
  }

  elements.graphHtmlFrame.classList.add("is-hidden");
  elements.graphHtmlFrame.srcdoc = "";
  elements.graphStage.classList.remove("is-hidden");

  const graph = state.analysis.analysis.graph;
  const relations = state.analysis.analysis.relations ?? [];
  const layout = createGraphLayout(graph, relations);
  const lineage = getLineageSet(graph, state.selectedBlockId);
  const activeEdges = getLineageEdgeSet(graph, state.selectedBlockId);

  elements.graphNodes.innerHTML = "";
  elements.graphEdges.innerHTML = "";
  elements.graphNodes.style.width = `${layout.width}px`;
  elements.graphNodes.style.height = `${layout.height}px`;
  elements.graphStage.style.width = `${layout.width}px`;
  elements.graphStage.style.height = `${layout.height}px`;
  elements.graphEdges.setAttribute("viewBox", `0 0 ${layout.width} ${layout.height}`);
  elements.graphEdges.setAttribute("width", String(layout.width));
  elements.graphEdges.setAttribute("height", String(layout.height));
  appendEdgeMarkers(elements.graphEdges);

  layout.edges.forEach((edge) => {
    const route = layout.edgeRoutes.get(edge.id);
    if (!route) {
      return;
    }

    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", route.path);
    path.setAttribute(
      "class",
      `graph-edge kind-${edge.kind} ${activeEdges.has(edge.id) ? "is-active" : ""}`,
    );
    path.setAttribute("marker-end", `url(#edge-arrow-${edge.kind})`);
    elements.graphEdges.appendChild(path);

    if (route.label) {
      const labelGroup = document.createElementNS("http://www.w3.org/2000/svg", "g");
      labelGroup.setAttribute("class", "graph-edge-label-group");

      const labelBubble = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      labelBubble.setAttribute("x", String(route.labelBoxX));
      labelBubble.setAttribute("y", String(route.labelBoxY));
      labelBubble.setAttribute("width", String(route.labelBoxWidth));
      labelBubble.setAttribute("height", "22");
      labelBubble.setAttribute("rx", "4");
      labelBubble.setAttribute(
        "class",
        `graph-edge-label-bubble kind-${edge.kind} ${activeEdges.has(edge.id) ? "is-active" : ""}`,
      );
      labelGroup.appendChild(labelBubble);

      const label = document.createElementNS("http://www.w3.org/2000/svg", "text");
      label.textContent = route.label;
      label.setAttribute("x", String(route.labelX));
      label.setAttribute("y", String(route.labelY));
      label.setAttribute("text-anchor", route.labelAnchor);
      label.setAttribute(
        "class",
        `graph-edge-label kind-${edge.kind} ${activeEdges.has(edge.id) ? "is-active" : ""}`,
      );
      labelGroup.appendChild(label);
      elements.graphEdges.appendChild(labelGroup);
    }
  });

  layout.nodes.forEach((node) => {
    const selected = node.block_id === state.selectedBlockId;
    const related = !selected && lineage.has(node.block_id);
    const card = document.createElement("button");
    card.type = "button";
    card.className = [
      "graph-node",
      `kind-${node.kind}`,
      selected ? "is-selected" : "",
      related ? "is-related" : "",
    ]
      .filter(Boolean)
      .join(" ");
    card.style.left = `${node.x}px`;
    card.style.top = `${node.y}px`;
    card.dataset.blockId = node.block_id;
    const blockSemantics = state.analysis.analysis.blocks.find((item) => item.block_id === node.block_id);
    card.innerHTML = renderNodeCard(node, blockSemantics);
    card.addEventListener("click", () => selectBlock(node.block_id));
    elements.graphNodes.appendChild(card);
  });

  if (state.fitZoomPending) {
    fitGraphToViewport(layout);
  }

  applyGraphZoom();
}

function selectBlock(blockId) {
  state.selectedBlockId = blockId;
  renderGraph();
  focusEditorRange(blockId);
}

function focusEditorRange(blockId) {
  const block = state.analysis?.blocks.find((item) => item.id === blockId);
  if (!block) {
    return;
  }

  const start = state.editor.session.doc.indexToPosition(block.start, 0);
  const end = state.editor.session.doc.indexToPosition(block.end, 0);
  state.editor.focus();
  state.editor.selection.setSelectionRange(new Range(start.row, start.column, end.row, end.column));
  state.editor.scrollToLine(Math.max(0, start.row - 2), true, true);
}

function renderEmptyState() {
  elements.graphHtmlFrame.classList.add("is-hidden");
  elements.graphHtmlFrame.srcdoc = "";
  elements.graphStage.classList.remove("is-hidden");
  elements.graphNodes.innerHTML = `<div class="empty-graph">点击 Generate Map 后，这里会展示 SQL 结构图。</div>`;
  elements.graphEdges.innerHTML = "";
  elements.graphStage.style.width = "";
  elements.graphStage.style.height = "";
  elements.graphSurface.style.width = "";
  elements.graphSurface.style.height = "";
  applyGraphZoom();
  renderDeveloperPanel();
}

function openDeveloperPanel() {
  renderDeveloperPanel();
  elements.developerPanel.classList.remove("is-hidden");
}

function closeDeveloperPanel() {
  elements.developerPanel.classList.add("is-hidden");
}

function renderDeveloperPanel() {
  const trace = state.developerTrace;
  const passes = trace?.passes ?? [];

  elements.developerModeBadge.textContent = trace?.mode?.toUpperCase() || "IDLE";
  elements.developerModeBadge.className = `developer-mode-badge ${trace?.mode ? `is-${trace.mode}` : ""}`;
  elements.developerPassList.innerHTML = "";

  if (!passes.length) {
    elements.developerPassTitle.textContent = "暂无 Trace";
    elements.developerRequestBody.textContent = "先执行一次分析，再查看上传给 LLM 的 request。";
    elements.developerResponseBody.textContent = "先执行一次分析，再查看 LLM 返回内容。";
    elements.developerParsedBody.textContent = "结构化解析结果会显示在这里。";
    return;
  }

  const safeIndex = clamp(state.developerTraceIndex, 0, passes.length - 1);
  state.developerTraceIndex = safeIndex;

  passes.forEach((pass, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `developer-pass-btn ${index === safeIndex ? "is-active" : ""}`;
    button.textContent = formatDeveloperPassName(pass.pass);
    button.addEventListener("click", () => {
      state.developerTraceIndex = index;
      renderDeveloperPanel();
    });
    elements.developerPassList.appendChild(button);
  });

  const activePass = passes[safeIndex];
  elements.developerPassTitle.textContent = formatDeveloperPassName(activePass.pass);
  elements.developerRequestBody.textContent = JSON.stringify(activePass.request ?? {}, null, 2);
  elements.developerResponseBody.textContent = JSON.stringify(activePass.response ?? {}, null, 2);
  elements.developerParsedBody.textContent = JSON.stringify(activePass.parsed ?? {}, null, 2);
}

function formatDeveloperPassName(passName) {
  return String(passName || "")
    .replaceAll(/_/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function setLoadingState(isLoading) {
  if (isLoading) {
    elements.loadingOverlay.classList.remove("is-hidden");
    elements.graphSurface.classList.add("is-loading");
    startLoadingTicker();
    return;
  }

  elements.loadingOverlay.classList.add("is-hidden");
  elements.graphSurface.classList.remove("is-loading");
  stopLoadingTicker();
}

function startLoadingTicker() {
  stopLoadingTicker();
  state.loadingStep = 0;
  updateLoadingCopy();
  state.loadingTicker = window.setInterval(() => {
    state.loadingStep = (state.loadingStep + 1) % LOADING_STEPS.length;
    updateLoadingCopy();
  }, 900);
}

function stopLoadingTicker() {
  if (state.loadingTicker) {
    window.clearInterval(state.loadingTicker);
    state.loadingTicker = null;
  }
}

function updateLoadingCopy() {
  const step = LOADING_STEPS[state.loadingStep] ?? LOADING_STEPS[0];
  elements.loadingPass.textContent = step.pass;
  const cursor = document.createElement("span");
  cursor.className = "typing-cursor";
  elements.loadingPass.appendChild(cursor);
  elements.loadingMessage.textContent = step.message;
  renderLoadingTrace(step);
}

function renderLoadingTrace(step) {
  const baseLines = state.loadingTraceLines.length ? state.loadingTraceLines : ["developer_trace :: waiting for request metadata"];
  const lines = [
    `${step.tracePrefix} :: ${step.pass}`,
    ...baseLines,
    `status :: ${step.message}`,
  ].slice(0, 5);

  elements.loadingTraceMarquee.innerHTML = lines
    .concat(lines)
    .map((line) => `<span class="loading-trace-line">${escapeHtml(line)}</span>`)
    .join("");
}

function shouldRenderHtmlExperiment() {
  return Boolean(state.analysis?.runtime?.renderModeUsed === "llm-html" && state.analysis?.analysis?.html_experiment?.html_fragment);
}

function renderHtmlExperiment() {
  const htmlFragment = String(state.analysis?.analysis?.html_experiment?.html_fragment || "").trim();
  if (!htmlFragment) {
    elements.graphHtmlFrame.classList.add("is-hidden");
    elements.graphStage.classList.remove("is-hidden");
    return;
  }

  elements.graphNodes.innerHTML = "";
  elements.graphEdges.innerHTML = "";
  elements.graphStage.style.width = "";
  elements.graphStage.style.height = "";
  elements.graphSurface.style.width = "";
  elements.graphSurface.style.height = "";
  elements.graphStage.classList.add("is-hidden");
  elements.graphHtmlFrame.classList.remove("is-hidden");
  elements.graphHtmlFrame.srcdoc = buildHtmlExperimentDocument({
    title: state.analysis?.analysis?.title || "SQL2HIVE HTML Experiment",
    fragment: htmlFragment,
  });
  elements.zoomValue.textContent = "HTML";
  elements.graphViewport.scrollLeft = 0;
  elements.graphViewport.scrollTop = 0;
}

function buildHtmlExperimentDocument({ title, fragment }) {
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(title)}</title>
    <style>
      html, body {
        margin: 0;
        min-height: 100%;
        background:
          radial-gradient(circle at top left, rgba(73, 215, 255, 0.1), transparent 30%),
          linear-gradient(180deg, #060912, #090f19 52%, #050810);
        color: #dcf7ff;
        font-family: "IBM Plex Mono", "SFMono-Regular", monospace;
      }
      body {
        padding: 18px;
        overflow: auto;
      }
      * {
        box-sizing: border-box;
      }
      a {
        color: inherit;
      }
    </style>
  </head>
  <body>
    ${fragment}
  </body>
</html>`;
}

function createGraphLayout(graph, relations) {
  const nodesById = new Map(graph.nodes.map((node) => [node.id, { ...node }]));
  const edgeRoutes = new Map();
  const hintsByBlockId = new Map((graph.layout_hints?.nodes ?? []).map((hint) => [hint.block_id, hint]));
  const columns = new Map();

  graph.nodes.forEach((node) => {
    const hint = hintsByBlockId.get(node.block_id) ?? {};
    const rank = Number.isInteger(hint.preferred_rank) ? hint.preferred_rank : 0;
    if (!columns.has(rank)) {
      columns.set(rank, []);
    }
    columns.get(rank).push(node.id);
  });

  const layoutNodes = [];
  let maxRows = 1;

  Array.from(columns.entries())
    .sort((left, right) => left[0] - right[0])
    .forEach(([rank, columnNodeIds]) => {
      columnNodeIds
        .slice()
        .sort((leftId, rightId) => compareNodesForLayout({
          left: nodesById.get(leftId),
          right: nodesById.get(rightId),
          hintsByBlockId,
        }))
        .forEach((nodeId, rowIndex) => {
          const node = nodesById.get(nodeId);
          if (!node) {
            return;
          }
          node.x = VIEWPORT_PADDING_X + rank * COLUMN_WIDTH;
          node.y = VIEWPORT_PADDING_Y + rowIndex * ROW_HEIGHT;
          layoutNodes.push(node);
        });
      maxRows = Math.max(maxRows, columnNodeIds.length);
    });

  const relationIndex = new Map(relations.map((relation) => [relation.id, relation]));
  const laneCache = new Map();
  const incomingPlacements = computeIncomingPlacements(graph.edges, nodesById);
  graph.edges.forEach((edge) => {
    const fromNode = nodesById.get(edge.from);
    const toNode = nodesById.get(edge.to);
    if (!fromNode || !toNode) {
      return;
    }

    const relation = relationIndex.get(edge.id);
    const route = buildEdgeRoute({
      edge,
      fromNode,
      toNode,
      laneIndex: getEdgeLaneIndex(laneCache, fromNode, toNode),
      incomingPlacement: incomingPlacements.get(edge.id) ?? { index: 0, total: 1 },
      relation,
    });
    edgeRoutes.set(edge.id, route);
  });

  return {
    width: Math.max(920, columns.size * COLUMN_WIDTH + 120),
    height: Math.max(560, maxRows * ROW_HEIGHT + 100),
    nodes: layoutNodes,
    nodesById,
    edges: graph.edges,
    edgeRoutes,
  };
}

function compareNodesForLayout({ left, right, hintsByBlockId }) {
  const leftHint = hintsByBlockId.get(left?.block_id) ?? {};
  const rightHint = hintsByBlockId.get(right?.block_id) ?? {};

  if (String(leftHint.parallel_group || "") !== String(rightHint.parallel_group || "")) {
    return String(leftHint.parallel_group || "").localeCompare(String(rightHint.parallel_group || ""));
  }

  if ((leftHint.parallel_order ?? 0) !== (rightHint.parallel_order ?? 0)) {
    return (leftHint.parallel_order ?? 0) - (rightHint.parallel_order ?? 0);
  }

  const leftWeight = layoutWeight(left?.kind);
  const rightWeight = layoutWeight(right?.kind);
  if (leftWeight !== rightWeight) {
    return leftWeight - rightWeight;
  }
  return String(left?.label || "").localeCompare(String(right?.label || ""));
}

function getEdgeLaneIndex(laneCache, fromNode, toNode) {
  const key = `${fromNode.x}->${toNode.x}`;
  const next = (laneCache.get(key) ?? 0) + 1;
  laneCache.set(key, next);
  return next - 1;
}

function computeIncomingPlacements(edges, nodesById) {
  const grouped = new Map();

  edges.forEach((edge) => {
    if (!grouped.has(edge.to)) {
      grouped.set(edge.to, []);
    }
    grouped.get(edge.to).push(edge);
  });

  const placements = new Map();
  grouped.forEach((incomingEdges) => {
    const ordered = incomingEdges
      .slice()
      .sort((left, right) => {
        const leftNode = nodesById.get(left.from);
        const rightNode = nodesById.get(right.from);
        return (leftNode?.x ?? 0) - (rightNode?.x ?? 0) || (leftNode?.y ?? 0) - (rightNode?.y ?? 0);
      });

    ordered.forEach((edge, index) => {
      placements.set(edge.id, {
        index,
        total: ordered.length,
      });
    });
  });

  return placements;
}

function buildEdgeRoute({ edge, fromNode, toNode, laneIndex, incomingPlacement, relation }) {
  const startX = fromNode.x + NODE_WIDTH;
  const startY = fromNode.y + NODE_HEADER_OFFSET_Y;
  const endX = toNode.x - EDGE_END_GAP;
  const endBaseY = toNode.y + NODE_HEADER_OFFSET_Y;
  const endYOffset = incomingPlacement.total > 1
    ? (incomingPlacement.index - (incomingPlacement.total - 1) / 2) * 26
    : 0;
  const endY = endBaseY + endYOffset;
  const laneOffset = laneIndex * 12;
  const labelYOffset = laneIndex % 2 === 0 ? -10 : 16;
  const labelText = pickEdgeLabel(edge.label, endX - startX);
  const spanWidth = endX - startX;
  const isLongSpan = spanWidth > COLUMN_WIDTH + 40;

  if (endX > startX + 48) {
    const curve = Math.min(84, Math.max(34, spanWidth * 0.28)) + laneOffset;
    const labelX = (startX + endX) / 2;

    if (isLongSpan || incomingPlacement.total > 1) {
      const liftY = Math.min(startY, endY) - (32 + laneOffset + Math.max(0, incomingPlacement.total - 1) * 8);
      const approachX = endX - Math.max(34, Math.min(58, spanWidth * 0.12));
      return {
        path: [
          `M ${startX} ${startY}`,
          `C ${startX + curve} ${startY}, ${startX + curve} ${liftY}, ${approachX} ${liftY}`,
          `S ${endX - 12} ${endY}, ${endX} ${endY}`,
        ].join(" "),
        label: labelText,
        labelX,
        labelY: liftY + labelYOffset - 8,
        labelBoxX: labelX - estimateLabelWidth(labelText) / 2,
        labelBoxY: liftY + labelYOffset - 22,
        labelBoxWidth: estimateLabelWidth(labelText),
        labelAnchor: "middle",
        relation,
        edge,
      };
    }

    return {
      path: `M ${startX} ${startY} C ${startX + curve} ${startY}, ${endX - curve} ${endY}, ${endX} ${endY}`,
      label: labelText,
      labelX,
      labelY: (startY + endY) / 2 + labelYOffset,
      labelBoxX: labelX - estimateLabelWidth(labelText) / 2,
      labelBoxY: (startY + endY) / 2 + labelYOffset - 14,
      labelBoxWidth: estimateLabelWidth(labelText),
      labelAnchor: "middle",
      relation,
      edge,
    };
  }

  const detourX = Math.max(startX, endX) + 56 + laneOffset;
  const labelX = detourX - 10;
  const labelY = Math.min(startY, endY) + labelYOffset;
  const width = estimateLabelWidth(labelText);
  return {
    path: `M ${startX} ${startY} L ${detourX} ${startY} L ${detourX} ${endY} L ${endX} ${endY}`,
    label: labelText,
    labelX,
    labelY,
    labelBoxX: labelX - width,
    labelBoxY: labelY - 14,
    labelBoxWidth: width,
    labelAnchor: "end",
    relation,
    edge,
  };
}

function appendEdgeMarkers(svg) {
  const defs = document.createElementNS("http://www.w3.org/2000/svg", "defs");
  defs.appendChild(createEdgeMarker("upstream", "rgba(73, 215, 255, 0.84)"));
  defs.appendChild(createEdgeMarker("join", "rgba(255, 79, 216, 0.84)"));
  defs.appendChild(createEdgeMarker("union", "rgba(200, 255, 99, 0.84)"));
  defs.appendChild(createEdgeMarker("contains", "rgba(255, 202, 87, 0.84)"));
  svg.appendChild(defs);
}

function createEdgeMarker(kind, fill) {
  const marker = document.createElementNS("http://www.w3.org/2000/svg", "marker");
  marker.setAttribute("id", `edge-arrow-${kind}`);
  marker.setAttribute("markerWidth", "7");
  marker.setAttribute("markerHeight", "7");
  marker.setAttribute("refX", "5.8");
  marker.setAttribute("refY", "2.5");
  marker.setAttribute("orient", "auto");
  marker.setAttribute("markerUnits", "strokeWidth");

  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M 0 0 L 6 2.5 L 0 5 z");
  path.setAttribute("fill", fill);
  marker.appendChild(path);
  return marker;
}

function pickEdgeLabel(label, horizontalGap) {
  const safeLabel = String(label || "").trim();
  if (!safeLabel) {
    return "";
  }
  if (horizontalGap < 112) {
    return "";
  }

  return truncateText(safeLabel, horizontalGap < 180 ? 16 : 24);
}

function estimateLabelWidth(label) {
  return Math.max(48, String(label || "").length * 7 + 18);
}

function layoutWeight(kind) {
  switch (kind) {
    case "union":
      return 0;
    case "source":
      return 1;
    case "join":
      return 2;
    case "aggregate":
      return 3;
    case "window":
      return 4;
    case "result":
      return 5;
    default:
      return 6;
  }
}

function getLineageSet(graph, blockId) {
  const result = new Set();
  if (!blockId) {
    return result;
  }

  const incoming = new Map();
  const outgoing = new Map();
  graph.nodes.forEach((node) => {
    incoming.set(node.id, []);
    outgoing.set(node.id, []);
  });
  graph.edges.forEach((edge) => {
    incoming.get(edge.to)?.push(edge.from);
    outgoing.get(edge.from)?.push(edge.to);
  });

  const visit = (nodeId, direction) => {
    const neighbors = direction === "up" ? incoming.get(nodeId) : outgoing.get(nodeId);
    for (const next of neighbors ?? []) {
      if (result.has(next)) {
        continue;
      }
      result.add(next);
      visit(next, direction);
    }
  };

  result.add(blockId);
  visit(blockId, "up");
  visit(blockId, "down");
  return result;
}

function getLineageEdgeSet(graph, blockId) {
  if (!blockId) {
    return new Set();
  }
  const lineage = getLineageSet(graph, blockId);
  return new Set(
    graph.edges
      .filter((edge) => lineage.has(edge.from) && lineage.has(edge.to))
      .map((edge) => edge.id),
  );
}

function setStatus(message, tone) {
  elements.statusMessage.textContent = message;
  elements.statusMessage.className = `status-line ${tone}`;
}

function bindZoomControls() {
  elements.zoomInBtn.addEventListener("click", () => setZoom(state.zoom + 0.1));
  elements.zoomOutBtn.addEventListener("click", () => setZoom(state.zoom - 0.1));
  elements.zoomResetBtn.addEventListener("click", () => fitGraphToViewport());

  elements.graphViewport.addEventListener(
    "wheel",
    (event) => {
      if (!event.ctrlKey && !event.metaKey) {
        return;
      }
      event.preventDefault();
      const delta = event.deltaY < 0 ? 0.1 : -0.1;
      setZoom(state.zoom + delta);
    },
    { passive: false },
  );

  applyGraphZoom();
}

function setZoom(nextZoom) {
  if (shouldRenderHtmlExperiment()) {
    elements.zoomValue.textContent = "HTML";
    return;
  }
  state.fitZoomPending = false;
  state.zoom = clamp(Math.round(nextZoom * 100) / 100, 0.5, 1.8);
  applyGraphZoom();
}

function applyGraphZoom() {
  if (shouldRenderHtmlExperiment()) {
    elements.zoomValue.textContent = "HTML";
    elements.graphSurface.style.width = "";
    elements.graphSurface.style.height = "";
    return;
  }
  elements.zoomValue.textContent = `${Math.round(state.zoom * 100)}%`;
  elements.graphStage.style.transform = `scale(${state.zoom})`;

  const width = parseFloat(elements.graphStage.style.width || "0");
  const height = parseFloat(elements.graphStage.style.height || "0");
  if (width && height) {
    elements.graphSurface.style.width = `${width * state.zoom}px`;
    elements.graphSurface.style.height = `${height * state.zoom}px`;
  }
}

function fitGraphToViewport(layout = null) {
  state.fitZoomPending = false;
  if (shouldRenderHtmlExperiment()) {
    state.zoom = 1;
    applyGraphZoom();
    elements.graphViewport.scrollLeft = 0;
    elements.graphViewport.scrollTop = 0;
    return;
  }
  state.zoom = calculateFitZoom(layout);
  applyGraphZoom();
  centerGraphInViewport(layout);
}

function calculateFitZoom(layout = null) {
  const layoutWidth = layout?.width ?? parseFloat(elements.graphStage.style.width || "0");
  const layoutHeight = layout?.height ?? parseFloat(elements.graphStage.style.height || "0");
  if (!layoutWidth || !layoutHeight) {
    return 1;
  }

  const availableWidth = Math.max(320, elements.graphViewport.clientWidth - 32);
  const availableHeight = Math.max(240, elements.graphViewport.clientHeight - 32);
  const zoomByWidth = availableWidth / layoutWidth;
  const zoomByHeight = availableHeight / layoutHeight;
  return clamp(Math.round(Math.min(zoomByWidth, zoomByHeight, 1) * 100) / 100, 0.35, 1);
}

function bindDividerResize() {
  const root = document.documentElement;

  elements.paneDivider.addEventListener("pointerdown", (event) => {
    state.draggingDivider = true;
    elements.paneDivider.setPointerCapture(event.pointerId);
    document.body.classList.add("is-resizing");
  });

  window.addEventListener("pointermove", (event) => {
    if (!state.draggingDivider) {
      return;
    }

    const nextWidth = clamp(event.clientX, 320, Math.min(window.innerWidth - 420, 920));
    root.style.setProperty("--left-pane-width", `${nextWidth}px`);
    state.editor.resize();
  });

  const stopDragging = () => {
    if (!state.draggingDivider) {
      return;
    }
    state.draggingDivider = false;
    document.body.classList.remove("is-resizing");
  };

  window.addEventListener("pointerup", stopDragging);
  window.addEventListener("pointercancel", stopDragging);
}

function bindCanvasPan() {
  elements.graphViewport.style.touchAction = "none";
  elements.graphViewport.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) {
      return;
    }
    if (shouldRenderHtmlExperiment()) {
      return;
    }
    if (event.target.closest(".graph-node")) {
      return;
    }

    state.draggingCanvas = true;
    state.panStartX = event.clientX;
    state.panStartY = event.clientY;
    state.panStartScrollLeft = elements.graphViewport.scrollLeft;
    state.panStartScrollTop = elements.graphViewport.scrollTop;
    elements.graphViewport.classList.add("is-dragging");
    elements.graphViewport.setPointerCapture(event.pointerId);
  });

  elements.graphViewport.addEventListener("pointermove", (event) => {
    if (!state.draggingCanvas) {
      return;
    }

    const deltaX = event.clientX - state.panStartX;
    const deltaY = event.clientY - state.panStartY;
    elements.graphViewport.scrollLeft = state.panStartScrollLeft - deltaX;
    elements.graphViewport.scrollTop = state.panStartScrollTop - deltaY;
  });

  const stopCanvasPan = (event) => {
    if (!state.draggingCanvas) {
      return;
    }

    state.draggingCanvas = false;
    elements.graphViewport.classList.remove("is-dragging");
    if (event?.pointerId != null && elements.graphViewport.hasPointerCapture?.(event.pointerId)) {
      elements.graphViewport.releasePointerCapture(event.pointerId);
    }
  };

  elements.graphViewport.addEventListener("pointerup", stopCanvasPan);
  elements.graphViewport.addEventListener("pointercancel", stopCanvasPan);
  window.addEventListener("resize", () => {
    if (state.analysis) {
      fitGraphToViewport();
    }
  });
}

function centerGraphInViewport(layout = null) {
  const layoutWidth = layout?.width ?? parseFloat(elements.graphStage.style.width || "0");
  const layoutHeight = layout?.height ?? parseFloat(elements.graphStage.style.height || "0");
  if (!layoutWidth || !layoutHeight) {
    return;
  }

  const scaledWidth = layoutWidth * state.zoom;
  const scaledHeight = layoutHeight * state.zoom;
  const maxLeft = Math.max(0, scaledWidth - elements.graphViewport.clientWidth);
  const maxTop = Math.max(0, scaledHeight - elements.graphViewport.clientHeight);

  elements.graphViewport.scrollLeft = Math.max(0, Math.min(maxLeft, (scaledWidth - elements.graphViewport.clientWidth) / 2));
  elements.graphViewport.scrollTop = Math.max(0, Math.min(maxTop, (scaledHeight - elements.graphViewport.clientHeight) / 2));
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function truncateText(value, maxLength) {
  const compact = String(value || "").trim();
  return compact.length <= maxLength ? compact : `${compact.slice(0, maxLength - 3)}...`;
}

function buildLoadingTraceLines({ mode, renderMode, model, sql }) {
  const compactSql = String(sql || "").replaceAll(/\s+/g, " ").trim();
  const preview = truncateText(compactSql, 88);
  return [
    `request.mode :: ${String(mode || "auto").toUpperCase()}`,
    `request.render :: ${String(renderMode || "structured").toUpperCase()}`,
    `request.model :: ${model}`,
    `request.sql_chars :: ${compactSql.length}`,
    `request.preview :: ${preview || "empty sql"}`,
  ];
}

const LOADING_STEPS = [
  {
    pass: "Anchoring top-level blocks",
    message: "Slicing top-level CTE blocks before the model reads them.",
    tracePrefix: "local",
  },
  {
    pass: "Tracing lineage",
    message: "Mapping joins, unions, and main lineage direction.",
    tracePrefix: "pass_a",
  },
  {
    pass: "Writing block notes",
    message: "Writing notes and structural summaries for each block.",
    tracePrefix: "pass_b",
  },
  {
    pass: "Projecting canvas layout",
    message: "Arranging ranks, parallel branches, and render hints.",
    tracePrefix: "pass_c",
  },
];

function renderNodeCard(node, blockSemantics = {}) {
  const summary = blockSemantics?.role || node.core_logic;
  return `
    <div class="node-header">
      <span class="node-kind">${escapeHtml(formatNodeKindLabel(node.kind))}</span>
      <strong>${escapeHtml(node.label)}</strong>
      ${blockSemantics?.annotation ? `<span class="node-annotation">${escapeHtml(blockSemantics.annotation)}</span>` : ""}
      <p class="node-summary">${escapeHtml(summary)}</p>
    </div>
    <div class="node-boxes">
      ${renderFilterBox(blockSemantics)}
      ${renderJoinBox(blockSemantics)}
      ${renderGroupBox(blockSemantics)}
    </div>
  `;
}

function renderFilterBox(blockSemantics = {}) {
  const hasPartition = blockSemantics.partition_filters?.length;
  const hasOther = blockSemantics.other_filters?.length;
  if (!hasPartition && !hasOther) {
    return "";
  }

  return `
    <section class="node-box">
      <span class="node-box-title">Where</span>
      ${hasPartition ? renderNodeList("时间/分区", blockSemantics.partition_filters) : ""}
      ${hasOther ? renderNodeList("其他条件", blockSemantics.other_filters) : ""}
    </section>
  `;
}

function renderJoinBox(blockSemantics = {}) {
  const joinPlan = blockSemantics.join_plan ?? [];
  if (!joinPlan.length) {
    return "";
  }

  return `
    <section class="node-box is-join">
      <span class="node-box-title">Join</span>
      <div class="node-join-plan">
        ${joinPlan
          .slice(0, 2)
          .map(
            (item) => `
              <div class="node-join-row">
                <div class="node-join-head">
                  ${renderJoinGlyph(item.join_type)}
                  <span class="node-join-type">${escapeHtml(formatJoinTypeLabel(item.join_type))}</span>
                </div>
                ${item.join_conditions?.length ? `<div class="node-join-text">${escapeHtml(item.join_conditions.join(" AND "))}</div>` : ""}
                ${item.purpose ? `<div class="node-join-note">${escapeHtml(item.purpose)}</div>` : ""}
              </div>
            `,
          )
          .join("")}
      </div>
    </section>
  `;
}

function renderGroupBox(blockSemantics = {}) {
  const groupBy = blockSemantics.group_by ?? [];
  if (!groupBy.length) {
    return "";
  }

  return `
    <section class="node-box">
      <span class="node-box-title">Group</span>
      ${renderNodeList("Group By", groupBy)}
    </section>
  `;
}

function renderNodeList(label, items = []) {
  const safeItems = (items ?? []).filter(Boolean).slice(0, 3);
  if (!safeItems.length) {
    return "";
  }

  return `
    <div class="node-list-block">
      <span class="node-list-label">${escapeHtml(label)}</span>
      <ul class="node-box-list">${safeItems.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>
    </div>
  `;
}

function renderJoinGlyph(joinType = "unknown") {
  return `
    <span class="join-glyph type-${escapeHtml(joinType)}" aria-hidden="true">
      <span class="join-circle join-left"></span>
      <span class="join-circle join-right"></span>
      <span class="join-overlap"></span>
    </span>
  `;
}

function formatNodeKindLabel(kind) {
  const map = {
    source: "SOURCE",
    transform: "TRANSFORM",
    join: "JOIN",
    aggregate: "AGGREGATE",
    window: "WINDOW",
    result: "RESULT",
    union: "UNION",
    cte: "CTE",
  };
  return map[kind] || String(kind || "NODE").toUpperCase();
}

function formatJoinTypeLabel(joinType) {
  const map = {
    left: "LEFT JOIN",
    inner: "INNER JOIN",
    right: "RIGHT JOIN",
    full: "FULL JOIN",
    cross: "CROSS JOIN",
    unknown: "JOIN",
  };
  return map[joinType] || "JOIN";
}
