const IDENTIFIER_PATTERN = /[A-Za-z0-9_$]/;
const CLAUSE_STOP_WORDS = ["where", "group by", "having", "order by", "limit", "union", ")"];

export function markSqlBlocks(sql) {
  const source = String(sql ?? "");
  const start = skipIgnorable(source, 0);

  if (!startsWithKeyword(source, start, "WITH")) {
    return [createFinalBlock(source, start, source.length)];
  }

  const blocks = [];
  let cursor = start + 4;
  let order = 1;

  while (cursor < source.length) {
    cursor = skipIgnorable(source, cursor);
    const nameInfo = readIdentifier(source, cursor);

    if (!nameInfo) {
      break;
    }

    cursor = skipIgnorable(source, nameInfo.end);
    if (!startsWithKeyword(source, cursor, "AS")) {
      break;
    }

    cursor = skipIgnorable(source, cursor + 2);
    if (source[cursor] !== "(") {
      break;
    }

    const closeIndex = findMatchingParen(source, cursor);
    if (closeIndex === -1) {
      break;
    }

    blocks.push(
      createBlock({
        id: `cte_${String(order).padStart(2, "0")}_${sanitizeLabel(nameInfo.value)}`,
        kind: "cte",
        label: nameInfo.value,
        start: nameInfo.start,
        end: closeIndex + 1,
        text: source.slice(nameInfo.start, closeIndex + 1),
      }),
    );

    order += 1;
    cursor = skipIgnorable(source, closeIndex + 1);

    if (source[cursor] === ",") {
      cursor += 1;
      continue;
    }

    const finalStart = skipIgnorable(source, cursor);
    return [...blocks, createFinalBlock(source, finalStart, source.length)];
  }

  return [createFinalBlock(source, start, source.length)];
}

export function inferMockAnalysis(blocks) {
  const relationships = inferMockRelationships(blocks);
  const blockSemantics = inferMockBlockSemantics(blocks, relationships);
  const graphProjection = inferMockGraphProjection(blocks, relationships, blockSemantics);

  return buildNormalizedAnalysis({
    blocks,
    relationshipPass: relationships,
    semanticsPass: blockSemantics,
    graphPass: graphProjection,
  });
}

export function buildNormalizedAnalysis({ blocks, relationshipPass, semanticsPass, graphPass }) {
  const anchorsById = new Map(blocks.map((block) => [block.id, block]));
  const relationships = normalizeRelations(relationshipPass?.relations ?? [], anchorsById);
  const semantics = normalizeSemantics({
    blocks,
    semanticsBlocks: semanticsPass?.blocks ?? [],
    relationships,
  });
  const graph = normalizeGraph({
    blocks,
    relationships,
    semantics,
    graphPass,
  });

  const warnings = unique([
    ...(relationshipPass?.warnings ?? []),
    ...(semanticsPass?.warnings ?? []),
    ...(graphPass?.warnings ?? []),
  ]);

  return {
    title: graphPass?.title || "SQL2HIVE Map",
    summary: unique([relationshipPass?.summary, semanticsPass?.summary, graphPass?.summary].filter(Boolean)).join(" "),
    warnings,
    relations: relationships,
    blocks: semantics,
    graph,
  };
}

function inferMockRelationships(blocks) {
  return {
    summary: "Mock 模式只展示本地稳定切出的 SQL blocks，不推断跨 block 关系。",
    warnings: [
      "当前为 mock 模式：只展示 block，不展示 join / upstream / union 关系。",
    ],
    relations: [],
  };
}

function inferMockBlockSemantics(blocks, relationshipPass) {
  return {
    summary: "Mock 语义分析仅抽取本地可稳定识别的字段、过滤、聚合与 join 线索。",
    warnings: [],
    blocks: blocks.map((block) => {
      const outputColumns = extractSelectExpressions(block.text).map(compactWhitespace).slice(0, 10);
      const keyCalculations = outputColumns.filter(isCalculatedExpression).slice(0, 6);
      const filters = extractClauseItems(block.text, "where");
      const { partitionFilters, otherFilters } = splitFilters(filters);
      const having = extractClauseItems(block.text, "having");
      const groupBy = extractClauseItems(block.text, "group by");
      const joinConditions = extractJoinConditions(block.text);
      const joinPlan = buildMockJoinPlan(block.text, joinConditions);
      const windowLogic = outputColumns.filter((value) => /\bover\s*\(/i.test(value)).slice(0, 4);

      return {
        block_id: block.id,
        label: block.label,
        annotation: buildBlockAnnotation({
          block,
          keyCalculations,
          partitionFilters,
          otherFilters,
          having,
          groupBy,
          joinConditions,
          windowLogic,
        }),
        role: summarizeRole({
          block,
          keyCalculations,
          partitionFilters,
          otherFilters,
          having,
          groupBy,
          joinConditions,
          windowLogic,
        }),
        depends_on: [],
        source_tables: unique(extractSourceTables(block.text)),
        output_columns: outputColumns,
        key_calculations: keyCalculations,
        partition_filters: partitionFilters,
        other_filters: otherFilters,
        having,
        group_by: groupBy,
        join_plan: joinPlan,
        join_conditions: joinConditions,
        window_logic: windowLogic,
        confidence: block.kind === "final_query" ? "medium" : "low",
      };
    }),
  };
}

function inferMockGraphProjection(blocks, relationshipPass, semanticsPass) {
  const semanticsById = new Map(semanticsPass.blocks.map((block) => [block.block_id, block]));

  return {
    title: "Mock SQL2HIVE Map",
    summary: "Mock 图投影保持一块一节点，不生成跨 block 关系和连线。",
    warnings: [],
    nodes: blocks.map((block) => {
      const semantics = semanticsById.get(block.id);
      return {
        id: block.id,
        block_id: block.id,
        label: block.label,
        kind: toNodeKind(block.text, block.kind),
        core_logic:
          semantics?.key_calculations[0] ||
          semantics?.window_logic[0] ||
          semantics?.other_filters[0] ||
          semantics?.partition_filters[0] ||
          semantics?.role ||
          "等待真实模型补充更准确的逻辑解释。",
      };
    }),
    edges: [],
    layout_hints: {
      nodes: blocks.map((block, index) => ({
        block_id: block.id,
        preferred_rank: 0,
        parallel_group: "mock_blocks",
        parallel_order: index,
        is_terminal: block.kind === "final_query",
      })),
    },
  };
}

function normalizeRelations(relations, anchorsById) {
  const seen = new Set();
  const normalized = [];

  for (const relation of relations) {
    if (!anchorsById.has(relation.from_block_id) || !anchorsById.has(relation.to_block_id)) {
      continue;
    }

    const id = relation.id || `rel_${relation.from_block_id}_to_${relation.to_block_id}`;
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);

    normalized.push({
      id,
      from_block_id: relation.from_block_id,
      to_block_id: relation.to_block_id,
      kind: normalizeRelationKind(relation.kind),
      reason: String(relation.reason || "").trim(),
      join_keys: unique((relation.join_keys ?? []).map((value) => String(value).trim()).filter(Boolean)).slice(0, 6),
      union_group: String(relation.union_group || "").trim(),
      contains_parent_block_id: anchorsById.has(relation.contains_parent_block_id)
        ? relation.contains_parent_block_id
        : "",
      confidence: normalizeConfidence(relation.confidence),
    });
  }

  return normalized;
}

function normalizeSemantics({ blocks, semanticsBlocks, relationships }) {
  const semanticsById = new Map(semanticsBlocks.map((block) => [block.block_id, block]));
  const dependsOnByBlock = new Map();

  relationships.forEach((relation) => {
    if (!dependsOnByBlock.has(relation.to_block_id)) {
      dependsOnByBlock.set(relation.to_block_id, []);
    }
    dependsOnByBlock.get(relation.to_block_id).push(relation.from_block_id);
  });

  return blocks.map((anchor) => {
    const raw = semanticsById.get(anchor.id) ?? {};
    const fallbackFilters = splitFilters(stringArray(raw.filters));
    return {
      block_id: anchor.id,
      label: String(raw.label || anchor.label),
      annotation: String(raw.annotation || "").trim() || fallbackAnnotation(anchor),
      role: String(raw.role || fallbackRole(anchor)),
      depends_on: unique([
        ...((raw.depends_on ?? []).filter((item) => blocks.some((block) => block.id === item))),
        ...(dependsOnByBlock.get(anchor.id) ?? []),
      ]),
      source_tables: unique(stringArray(raw.source_tables)),
      output_columns: unique(stringArray(raw.output_columns)).slice(0, 12),
      key_calculations: unique(stringArray(raw.key_calculations)).slice(0, 8),
      partition_filters: unique([
        ...stringArray(raw.partition_filters),
        ...fallbackFilters.partitionFilters,
      ]).slice(0, 8),
      other_filters: unique([
        ...stringArray(raw.other_filters),
        ...fallbackFilters.otherFilters,
      ]).slice(0, 8),
      having: unique(stringArray(raw.having)).slice(0, 6),
      group_by: unique(stringArray(raw.group_by)).slice(0, 8),
      join_plan: normalizeJoinPlan(raw.join_plan, blocks),
      join_conditions: unique(stringArray(raw.join_conditions)).slice(0, 8),
      window_logic: unique(stringArray(raw.window_logic)).slice(0, 6),
      confidence: normalizeConfidence(raw.confidence),
    };
  });
}

function normalizeGraph({ blocks, relationships, semantics, graphPass }) {
  const anchorById = new Map(blocks.map((block) => [block.id, block]));
  const semanticsById = new Map(semantics.map((block) => [block.block_id, block]));
  const graphNodes = new Map();

  (graphPass?.nodes ?? []).forEach((node) => {
    if (!anchorById.has(node.block_id)) {
      return;
    }
    graphNodes.set(node.block_id, {
      id: node.block_id,
      block_id: node.block_id,
      label: String(node.label || anchorById.get(node.block_id).label),
      kind: normalizeNodeKind(node.kind, anchorById.get(node.block_id)),
      core_logic: String(node.core_logic || "").trim(),
    });
  });

  blocks.forEach((anchor) => {
    if (graphNodes.has(anchor.id)) {
      return;
    }
    const semanticsBlock = semanticsById.get(anchor.id);
    graphNodes.set(anchor.id, {
      id: anchor.id,
      block_id: anchor.id,
      label: anchor.label,
      kind: toNodeKind(anchor.text, anchor.kind),
      core_logic:
        semanticsBlock?.key_calculations[0] ||
        semanticsBlock?.window_logic[0] ||
        semanticsBlock?.other_filters[0] ||
        semanticsBlock?.partition_filters[0] ||
        semanticsBlock?.role ||
        "等待结构化解释。",
    });
  });

  const graphEdges = normalizeGraphEdges({
    graphEdges: graphPass?.edges ?? [],
    graphNodes,
    relationships,
  });

  return {
    nodes: Array.from(graphNodes.values()),
    edges: graphEdges,
    layout_hints: normalizeLayoutHints({
      blocks,
      relationships,
      graphLayoutHints: graphPass?.layout_hints?.nodes ?? [],
    }),
  };
}

function normalizeGraphEdges({ graphEdges, graphNodes, relationships }) {
  const seen = new Set();
  const normalized = [];

  graphEdges.forEach((edge) => {
    if (!graphNodes.has(edge.from) || !graphNodes.has(edge.to)) {
      return;
    }
    const id = edge.id || `edge_${edge.from}_to_${edge.to}`;
    if (seen.has(id)) {
      return;
    }
    seen.add(id);
    normalized.push({
      id,
      from: edge.from,
      to: edge.to,
      kind: normalizeRelationKind(edge.kind),
      label: String(edge.label || "").trim(),
    });
  });

  relationships.forEach((relation) => {
    if (!graphNodes.has(relation.from_block_id) || !graphNodes.has(relation.to_block_id)) {
      return;
    }
    const id = relation.id || `edge_${relation.from_block_id}_to_${relation.to_block_id}`;
    if (seen.has(id)) {
      return;
    }
    seen.add(id);
    normalized.push({
      id,
      from: relation.from_block_id,
      to: relation.to_block_id,
      kind: relation.kind,
      label: buildGraphEdgeLabel(relation),
    });
  });

  return normalized;
}

function normalizeLayoutHints({ blocks, relationships, graphLayoutHints }) {
  const hintByBlockId = new Map(graphLayoutHints.map((hint) => [hint.block_id, hint]));
  const rankByBlock = computePreferredRanks(blocks, relationships, hintByBlockId);
  const parallelHints = computeParallelHints(blocks, relationships, rankByBlock, hintByBlockId);

  return {
    nodes: blocks.map((block) => {
      const hint = hintByBlockId.get(block.id) ?? {};
      const parallel = parallelHints.get(block.id) ?? {
        parallel_group: `rank_${rankByBlock.get(block.id) ?? 0}`,
        parallel_order: 0,
      };

      return {
        block_id: block.id,
        preferred_rank: normalizeInteger(hint.preferred_rank, rankByBlock.get(block.id) ?? 0),
        parallel_group: String(hint.parallel_group || parallel.parallel_group),
        parallel_order: normalizeInteger(hint.parallel_order, parallel.parallel_order),
        is_terminal: typeof hint.is_terminal === "boolean" ? hint.is_terminal : block.kind === "final_query",
      };
    }),
  };
}

function computePreferredRanks(blocks, relationships, hintByBlockId = new Map()) {
  const nodes = blocks.map((block) => block.id);
  const incoming = new Map(nodes.map((id) => [id, []]));
  const outgoing = new Map(nodes.map((id) => [id, []]));

  relationships
    .filter((relation) => relation.kind !== "contains")
    .forEach((relation) => {
      incoming.get(relation.to_block_id)?.push(relation.from_block_id);
      outgoing.get(relation.from_block_id)?.push(relation.to_block_id);
    });

  const indegree = new Map(nodes.map((id) => [id, incoming.get(id)?.length ?? 0]));
  const queue = nodes.filter((id) => (indegree.get(id) ?? 0) === 0);
  const ordered = [];

  while (queue.length) {
    const current = queue.shift();
    ordered.push(current);
    for (const next of outgoing.get(current) ?? []) {
      indegree.set(next, (indegree.get(next) ?? 0) - 1);
      if ((indegree.get(next) ?? 0) === 0) {
        queue.push(next);
      }
    }
  }

  nodes.forEach((id) => {
    if (!ordered.includes(id)) {
      ordered.push(id);
    }
  });

  const rankById = new Map();
  ordered.forEach((blockId) => {
    const hinted = hintByBlockId.get(blockId)?.preferred_rank;
    if (Number.isInteger(hinted) && hinted >= 0) {
      rankById.set(blockId, hinted);
      return;
    }
    const parentRanks = (incoming.get(blockId) ?? []).map((id) => rankById.get(id) ?? 0);
    rankById.set(blockId, parentRanks.length ? Math.max(...parentRanks) + 1 : 0);
  });

  return rankById;
}

function computeParallelHints(blocks, relationships, rankByBlock, hintByBlockId = new Map()) {
  const hints = new Map();
  const groupedByTarget = new Map();

  relationships.forEach((relation) => {
    if (relation.kind === "contains") {
      return;
    }
    if (!groupedByTarget.has(relation.to_block_id)) {
      groupedByTarget.set(relation.to_block_id, []);
    }
    groupedByTarget.get(relation.to_block_id).push(relation);
  });

  groupedByTarget.forEach((items) => {
    if (items.length < 2) {
      return;
    }

    const explicitUnionGroup = items.find((item) => item.union_group)?.union_group;
    const groupId = explicitUnionGroup || `parallel_${items[0].to_block_id}`;

    items
      .slice()
      .sort((left, right) => {
        const hintedLeft = hintByBlockId.get(left.from_block_id)?.parallel_order;
        const hintedRight = hintByBlockId.get(right.from_block_id)?.parallel_order;
        if (Number.isInteger(hintedLeft) && Number.isInteger(hintedRight) && hintedLeft !== hintedRight) {
          return hintedLeft - hintedRight;
        }
        return (rankByBlock.get(left.from_block_id) ?? 0) - (rankByBlock.get(right.from_block_id) ?? 0)
          || left.from_block_id.localeCompare(right.from_block_id);
      })
      .forEach((relation, index) => {
        hints.set(relation.from_block_id, {
          parallel_group: groupId,
          parallel_order: index,
        });
      });
  });

  blocks.forEach((block) => {
    if (!hints.has(block.id)) {
      hints.set(block.id, {
        parallel_group: String(hintByBlockId.get(block.id)?.parallel_group || `rank_${rankByBlock.get(block.id) ?? 0}`),
        parallel_order: normalizeInteger(hintByBlockId.get(block.id)?.parallel_order, 0),
      });
    }
  });

  return hints;
}

function createFinalBlock(source, start, end) {
  return createBlock({
    id: "final_query",
    kind: "final_query",
    label: "Final Query",
    start,
    end,
    text: source.slice(start, end),
  });
}

function createBlock({ id, kind, label, start, end, text }) {
  return { id, kind, label, start, end, text };
}

function readIdentifier(source, start) {
  let cursor = start;
  while (cursor < source.length && IDENTIFIER_PATTERN.test(source[cursor])) {
    cursor += 1;
  }
  if (cursor === start) {
    return null;
  }
  return { start, end: cursor, value: source.slice(start, cursor) };
}

function findMatchingParen(source, openIndex) {
  let depth = 0;
  let state = "normal";

  for (let index = openIndex; index < source.length; index += 1) {
    const current = source[index];
    const next = source[index + 1];

    if (state === "line_comment") {
      if (current === "\n") state = "normal";
      continue;
    }
    if (state === "block_comment") {
      if (current === "*" && next === "/") {
        state = "normal";
        index += 1;
      }
      continue;
    }
    if (state === "single_quote") {
      if (current === "'" && source[index - 1] !== "\\") state = "normal";
      continue;
    }
    if (state === "double_quote") {
      if (current === "\"" && source[index - 1] !== "\\") state = "normal";
      continue;
    }

    if (current === "-" && next === "-") {
      state = "line_comment";
      index += 1;
      continue;
    }
    if (current === "/" && next === "*") {
      state = "block_comment";
      index += 1;
      continue;
    }
    if (current === "'") {
      state = "single_quote";
      continue;
    }
    if (current === "\"") {
      state = "double_quote";
      continue;
    }
    if (current === "(") {
      depth += 1;
      continue;
    }
    if (current === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }

  return -1;
}

function skipIgnorable(source, start) {
  let cursor = start;
  while (cursor < source.length) {
    if (/\s/.test(source[cursor])) {
      cursor += 1;
      continue;
    }
    if (source[cursor] === "-" && source[cursor + 1] === "-") {
      cursor += 2;
      while (cursor < source.length && source[cursor] !== "\n") cursor += 1;
      continue;
    }
    if (source[cursor] === "/" && source[cursor + 1] === "*") {
      cursor += 2;
      while (cursor < source.length && !(source[cursor] === "*" && source[cursor + 1] === "/")) {
        cursor += 1;
      }
      cursor += 2;
      continue;
    }
    break;
  }
  return cursor;
}

function startsWithKeyword(source, index, keyword) {
  const slice = source.slice(index, index + keyword.length);
  if (slice.toUpperCase() !== keyword.toUpperCase()) return false;
  const left = source[index - 1];
  const right = source[index + keyword.length];
  return !IDENTIFIER_PATTERN.test(left ?? "") && !IDENTIFIER_PATTERN.test(right ?? "");
}

function sanitizeLabel(label) {
  return label.toLowerCase().replaceAll(/[^a-z0-9]+/g, "_").replaceAll(/^_+|_+$/g, "") || "block";
}

function compactWhitespace(value) {
  return value.replaceAll(/\s+/g, " ").trim();
}

function cleanJoinKey(value) {
  return compactWhitespace(value).replaceAll(/[),]+$/g, "").trim();
}

function extractSourceTables(text) {
  return Array.from(
    text.matchAll(/\b(?:from|join)\s+([A-Za-z0-9_$.]+)/gi),
    (match) => compactWhitespace(match[1]),
  );
}

function extractSelectExpressions(text) {
  const match = text.match(/\bselect\b([\s\S]*?)\bfrom\b/i);
  if (!match) {
    return [];
  }

  return splitTopLevelCommaList(match[1])
    .map(compactWhitespace)
    .filter(Boolean);
}

function splitTopLevelCommaList(text) {
  const items = [];
  let current = "";
  let depth = 0;
  let quote = null;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const prev = text[index - 1];

    if (quote) {
      current += char;
      if (char === quote && prev !== "\\") {
        quote = null;
      }
      continue;
    }

    if (char === "'" || char === "\"") {
      quote = char;
      current += char;
      continue;
    }

    if (char === "(") {
      depth += 1;
      current += char;
      continue;
    }

    if (char === ")") {
      depth = Math.max(0, depth - 1);
      current += char;
      continue;
    }

    if (char === "," && depth === 0) {
      items.push(current);
      current = "";
      continue;
    }

    current += char;
  }

  if (current.trim()) {
    items.push(current);
  }

  return items;
}

function extractClauseItems(text, clause) {
  const section = extractClauseSection(text, clause);
  if (!section) {
    return [];
  }
  const splitter = clause === "where" || clause === "having" ? splitTopLevelAndList : splitTopLevelCommaList;
  return splitter(section)
    .map(compactWhitespace)
    .filter(Boolean)
    .slice(0, 8);
}

function extractClauseSection(text, clause) {
  const lower = text.toLowerCase();
  const start = lower.indexOf(clause);
  if (start === -1) {
    return "";
  }

  const fromIndex = start + clause.length;
  const candidates = CLAUSE_STOP_WORDS
    .filter((word) => word !== clause)
    .map((word) => {
      const idx = lower.indexOf(word, fromIndex);
      return idx === -1 ? Number.POSITIVE_INFINITY : idx;
    });

  const end = Math.min(...candidates, text.length);
  return text.slice(fromIndex, Number.isFinite(end) ? end : text.length).trim();
}

function extractJoinConditions(text) {
  return Array.from(
    text.matchAll(
      /\bjoin\s+[A-Za-z0-9_$.()]+(?:\s+(?:as\s+)?[A-Za-z0-9_$.]+)?\s+on\s+([\s\S]*?)(?=\b(?:left|right|full|inner|cross)?\s*join\b|\bwhere\b|\bgroup\s+by\b|\bhaving\b|\border\s+by\b|\bunion\b|$)/gi,
    ),
    (match) => compactWhitespace(match[1]).replaceAll(/[),]+$/g, "").trim(),
  ).slice(0, 6);
}

function extractJoinKeys(text) {
  return extractJoinConditions(text)
    .flatMap((condition) => condition.split(/\band\b/gi))
    .map(cleanJoinKey)
    .filter(Boolean);
}

function isCalculatedExpression(value) {
  const lowered = value.toLowerCase();
  return /(\bcase\b|\bover\s*\(|\bif\s*\(|\bsum\s*\(|\bmax\s*\(|\bmin\s*\(|\bcount\s*\(|\bleast\s*\(|\bgreatest\s*\(|[+\-/*])/.test(
    lowered,
  );
}

function summarizeRole({
  block,
  keyCalculations,
  partitionFilters,
  otherFilters,
  having,
  groupBy,
  joinConditions,
  windowLogic,
}) {
  if (block.kind === "final_query") {
    return "输出最终结果";
  }

  const parts = [];
  if (joinConditions.length) parts.push("整合上游数据");
  if (groupBy.length || having.length) parts.push("做聚合口径整理");
  if (windowLogic.length) parts.push("做窗口计算");
  if (partitionFilters.length || otherFilters.length) parts.push("做筛选");
  if (!parts.length && keyCalculations.length) parts.push("构造关键计算字段");
  if (!parts.length) parts.push("构造中间结果");
  return parts.join("，");
}

function fallbackRole(block) {
  if (block.kind === "final_query") {
    return "输出最终结果";
  }
  return "构造中间结果";
}

function fallbackAnnotation(block) {
  if (block.kind === "final_query") {
    return "// 汇总最终输出字段";
  }
  return `// ${block.label} 的中间处理结果`;
}

function buildBlockAnnotation({
  block,
  keyCalculations,
  partitionFilters,
  otherFilters,
  having,
  groupBy,
  joinConditions,
  windowLogic,
}) {
  if (block.kind === "final_query") {
    return "// 输出最终结果";
  }
  if (groupBy.length || having.length) {
    return `// 按 ${groupBy[0] || "业务键"} 聚合口径`;
  }
  if (joinConditions.length) {
    return "// 关联并整合多个上游来源";
  }
  if (windowLogic.length) {
    return "// 做窗口排序或分层计算";
  }
  if (keyCalculations.length) {
    return `// 计算 ${shortenExpression(keyCalculations[0])}`;
  }
  if (partitionFilters.length || otherFilters.length) {
    return `// 先筛选 ${shortenExpression(partitionFilters[0] || otherFilters[0])}`;
  }
  return `// 处理 ${block.label}`;
}

function toNodeKind(text = "", kind = "cte") {
  if (kind === "final_query") return "result";
  if (/\bunion(\s+all)?\b/i.test(text)) return "union";
  if (/\bover\s*\(/i.test(text)) return "window";
  if (/\bgroup\s+by\b/i.test(text)) return "aggregate";
  if (/\bjoin\b/i.test(text)) return "join";
  if (/\bfrom\b/i.test(text)) return "source";
  return "transform";
}

function normalizeRelationKind(kind) {
  return ["upstream", "join", "contains", "union"].includes(kind) ? kind : "upstream";
}

function normalizeNodeKind(kind, anchor) {
  return ["cte", "source", "transform", "join", "aggregate", "window", "result", "union"].includes(kind)
    ? kind
    : toNodeKind(anchor.text, anchor.kind);
}

function normalizeConfidence(confidence) {
  return ["high", "medium", "low"].includes(confidence) ? confidence : "low";
}

function normalizeInteger(value, fallback) {
  return Number.isInteger(value) ? value : fallback;
}

function buildGraphEdgeLabel(relation) {
  if (relation.kind === "join" && relation.join_keys.length) {
    return relation.join_keys.join(" AND ");
  }
  if (relation.kind === "union") {
    return relation.union_group || "UNION";
  }
  return relation.reason || relation.kind;
}

function stringArray(values) {
  return (values ?? []).map((value) => String(value).trim()).filter(Boolean);
}

function splitFilters(filters) {
  const partitionFilters = [];
  const otherFilters = [];

  filters.forEach((item) => {
    if (isPartitionFilter(item)) {
      partitionFilters.push(item);
      return;
    }
    otherFilters.push(item);
  });

  return {
    partitionFilters: unique(partitionFilters),
    otherFilters: unique(otherFilters),
  };
}

function splitTopLevelAndList(text) {
  const items = [];
  let current = "";
  let depth = 0;
  let quote = null;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const prev = text[index - 1];

    if (quote) {
      current += char;
      if (char === quote && prev !== "\\") {
        quote = null;
      }
      continue;
    }

    if (char === "'" || char === "\"") {
      quote = char;
      current += char;
      continue;
    }

    if (char === "(") {
      depth += 1;
      current += char;
      continue;
    }

    if (char === ")") {
      depth = Math.max(0, depth - 1);
      current += char;
      continue;
    }

    const nextChunk = text.slice(index, index + 5).toLowerCase();
    if (depth === 0 && /\band\b/i.test(nextChunk) && isWordBoundary(text[index - 1]) && isWordBoundary(text[index + 3])) {
      items.push(current);
      current = "";
      index += 2;
      continue;
    }

    current += char;
  }

  if (current.trim()) {
    items.push(current);
  }

  return items;
}

function isWordBoundary(char) {
  return !char || /\s|\(|\)|,/.test(char);
}

function isPartitionFilter(value) {
  const lowered = String(value || "").toLowerCase();
  return /\b(dt|ds|pt|date|day|month|partition)\b/.test(lowered);
}

function buildMockJoinPlan(text, joinConditions) {
  if (!joinConditions.length) {
    return [];
  }

  const joinType = detectJoinType(text);
  return [
    {
      join_type: joinType,
      source_block_ids: [],
      join_conditions: joinConditions.slice(0, 6),
      purpose: "Mock 模式仅保留 join 线索，具体来源交给 Live 模型分析。",
    },
  ];
}

function detectJoinType(text) {
  const lowered = String(text || "").toLowerCase();
  if (/\bleft(\s+outer)?\s+join\b/.test(lowered)) return "left";
  if (/\bright(\s+outer)?\s+join\b/.test(lowered)) return "right";
  if (/\bfull(\s+outer)?\s+join\b/.test(lowered)) return "full";
  if (/\bcross\s+join\b/.test(lowered)) return "cross";
  if (/\binner\s+join\b/.test(lowered)) return "inner";
  if (/\bjoin\b/.test(lowered)) return "unknown";
  return "unknown";
}

function normalizeJoinPlan(joinPlan, blocks) {
  const knownIds = new Set(blocks.map((block) => block.id));

  return (joinPlan ?? [])
    .filter(Boolean)
    .map((item) => ({
      join_type: normalizeJoinType(item?.join_type),
      source_block_ids: unique(stringArray(item?.source_block_ids)).filter((blockId) => knownIds.has(blockId)).slice(0, 6),
      join_conditions: unique(stringArray(item?.join_conditions)).slice(0, 6),
      purpose: String(item?.purpose || "").trim(),
    }))
    .filter((item) => item.join_conditions.length || item.source_block_ids.length || item.purpose);
}

function normalizeJoinType(joinType) {
  return ["left", "inner", "right", "full", "cross", "unknown"].includes(joinType) ? joinType : "unknown";
}

function shortenExpression(value, maxLength = 42) {
  const compact = compactWhitespace(value);
  return compact.length <= maxLength ? compact : `${compact.slice(0, maxLength - 1)}...`;
}

function unique(values) {
  return Array.from(new Set(values));
}
