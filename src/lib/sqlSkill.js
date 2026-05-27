import {
  BLOCK_SEMANTICS_SCHEMA,
  GRAPH_PROJECTION_SCHEMA,
  RELATIONSHIP_SCHEMA,
} from "./analysisSchema.js";

const BASE_STYLE_RULES = `
Keep the output concise, concrete, and grounded in the provided SQL.
Only use the provided local block ids. Never invent a new block id.
If something is uncertain, leave it out and add a warning instead of guessing.
Default to simplified Chinese for annotation, role, summary, and purpose fields.
`.trim();

const RELATIONSHIP_SYSTEM_PROMPT = `
You are the relationship pass for a SQL visualization skill.

Your job is to identify the dependency backbone between provided SQL blocks.

Hard rules:
1. Only use the provided local block ids.
2. Return block-to-block relations only.
3. Relation direction must point from upstream block to downstream block.
4. kind must be one of: upstream, join, contains, union.
5. Use join when the downstream block materially joins multiple upstream blocks.
6. Use union when multiple upstream branches are combined with UNION / UNION ALL in the downstream block.
7. Use contains only when a block is logically nested inside another provided block and that relationship matters for reading order.
8. If a block dependency is unclear, omit the relation and explain the uncertainty in warnings.

${BASE_STYLE_RULES}
`.trim();

const BLOCK_SEMANTICS_SYSTEM_PROMPT = `
You are the block semantics pass for a SQL visualization skill.

Your job is to explain each provided SQL block so a reader can understand what it does.

Hard rules:
1. Only use the provided local block ids.
2. Return one semantics object for every provided block.
3. depends_on should reference only known upstream block ids.
4. role should explain the business purpose of the block in Chinese.
5. annotation should be a short one-line Chinese note that reads like an inline comment for the block.
6. key_calculations should focus on calculated columns, aggregations, or business derivations.
7. Split WHERE-like conditions into partition_filters and other_filters.
8. partition_filters should capture time partitions or date partition predicates such as dt/ds/date/pt/month partitions when present.
9. other_filters should capture non-partition filters only.
10. having should stay separate from partition_filters and other_filters.
11. join_plan should describe each important join structure inside the block.
12. join_plan.source_block_ids may repeat upstream blocks that are also shown in lineage relations.
13. join_conditions should keep only the key join logic that helps explain the block.
14. window_logic should capture important OVER(...) or ranking logic when present.

${BASE_STYLE_RULES}
`.trim();

const GRAPH_PROJECTION_SYSTEM_PROMPT = `
You are the graph projection pass for a SQL visualization skill.

Your job is to turn SQL analysis into graph-ready data for a deterministic frontend layout engine.

Hard rules:
1. Return exactly one node for every provided block.
2. Node id must equal block_id so the frontend can bind graph nodes back to SQL anchors.
3. Do not invent virtual join nodes or virtual union nodes.
4. Return edges only between returned nodes.
5. Edge direction must point from upstream to downstream.
6. layout_hints are semantic hints only. Never return x/y coordinates.
7. preferred_rank should increase from left to right along the main lineage.
8. Use parallel_group and parallel_order to group UNION branches or same-level sibling upstream blocks.
9. Mark the final output block as is_terminal true.

${BASE_STYLE_RULES}
`.trim();

const HTML_EXPERIMENT_SYSTEM_PROMPT = `
You are the experimental HTML rendering pass for a SQL visualization skill.

Your job is to return one self-contained HTML fragment that visually renders the SQL map.

Hard rules:
1. Return HTML only. No markdown fences. No commentary before or after the fragment.
2. The fragment must be safe to embed inside a sandboxed iframe body.
3. Do not use script, iframe, canvas, svg, img, video, audio, or remote assets.
4. Inline CSS inside a <style> tag is allowed and expected.
5. Render all provided blocks. Never invent a new block id.
6. Each rendered block root must include data-block-id="<block_id>".
7. Prefer Chinese text for node descriptions.
8. Use the provided relations, join_plan, calculations, and graph hints as the source of truth for semantics.
9. Keep the layout readable on a wide desktop canvas and avoid overlapping text.
10. If some relationship is uncertain, omit it rather than guessing.

${BASE_STYLE_RULES}
`.trim();

export function buildRelationshipPassRequest({ sql, blocks, model }) {
  return buildOpenAiRequest({
    model,
    schemaName: "sql_relationship_pass",
    schema: RELATIONSHIP_SCHEMA,
    systemPrompt: RELATIONSHIP_SYSTEM_PROMPT,
    userPrompt: buildRelationshipPassPrompt({ sql, blocks }),
    maxOutputTokens: 2200,
  });
}

export function buildBlockSemanticsPassRequest({ sql, blocks, relationships, model }) {
  return buildOpenAiRequest({
    model,
    schemaName: "sql_block_semantics_pass",
    schema: BLOCK_SEMANTICS_SCHEMA,
    systemPrompt: BLOCK_SEMANTICS_SYSTEM_PROMPT,
    userPrompt: buildBlockSemanticsPrompt({ sql, blocks, relationships }),
    maxOutputTokens: 3600,
  });
}

export function buildGraphProjectionPassRequest({ sql, blocks, relationships, semantics, model }) {
  return buildOpenAiRequest({
    model,
    schemaName: "sql_graph_projection_pass",
    schema: GRAPH_PROJECTION_SCHEMA,
    systemPrompt: GRAPH_PROJECTION_SYSTEM_PROMPT,
    userPrompt: buildGraphProjectionPrompt({ sql, blocks, relationships, semantics }),
    maxOutputTokens: 3200,
  });
}

export function buildHtmlExperimentPassRequest({
  sql,
  blocks,
  relationships,
  semantics,
  graph,
  model,
}) {
  return {
    model,
    reasoning: {
      effort: "medium",
    },
    store: false,
    max_output_tokens: 5200,
    text: {
      verbosity: "low",
    },
    input: [
      {
        role: "system",
        content: [
          {
            type: "input_text",
            text: HTML_EXPERIMENT_SYSTEM_PROMPT,
          },
        ],
      },
      {
        role: "user",
        content: [
          {
            type: "input_text",
            text: buildHtmlExperimentPrompt({
              sql,
              blocks,
              relationships,
              semantics,
              graph,
            }),
          },
        ],
      },
    ],
  };
}

function buildRelationshipPassPrompt({ sql, blocks }) {
  return `
Analyze the SQL backbone and identify only stable block relationships.

Available blocks:
${JSON.stringify(toPromptBlocks(blocks), null, 2)}

Raw SQL:
${sql}

Return JSON that matches the provided schema exactly.
`.trim();
}

function buildBlockSemanticsPrompt({ sql, blocks, relationships }) {
  return `
Explain each SQL block using the provided dependency backbone.

Available blocks:
${JSON.stringify(toPromptBlocks(blocks), null, 2)}

Relationship pass result:
${JSON.stringify(relationships, null, 2)}

Raw SQL:
${sql}

Return JSON that matches the provided schema exactly.
`.trim();
}

function buildGraphProjectionPrompt({ sql, blocks, relationships, semantics }) {
  return `
Turn the SQL analysis into graph-ready data for a deterministic frontend layout engine.

Available blocks:
${JSON.stringify(toPromptBlocks(blocks), null, 2)}

Relationship pass result:
${JSON.stringify(relationships, null, 2)}

Block semantics result:
${JSON.stringify(semantics, null, 2)}

Raw SQL:
${sql}

Return JSON that matches the provided schema exactly.
`.trim();
}

function buildHtmlExperimentPrompt({ sql, blocks, relationships, semantics, graph }) {
  return `
Render the SQL analysis as one HTML fragment for an embedded sandboxed iframe.

Available blocks:
${JSON.stringify(toPromptBlocks(blocks), null, 2)}

Relationship pass result:
${JSON.stringify(relationships, null, 2)}

Block semantics result:
${JSON.stringify(semantics, null, 2)}

Graph projection result:
${JSON.stringify(graph, null, 2)}

Raw SQL:
${sql}

Return HTML only.
`.trim();
}

function toPromptBlocks(blocks) {
  return blocks.map((block) => ({
    block_id: block.id,
    kind: block.kind,
    label: block.label,
    text: block.text,
  }));
}

function buildOpenAiRequest({ model, schemaName, schema, systemPrompt, userPrompt, maxOutputTokens }) {
  return {
    model,
    reasoning: {
      effort: "medium",
    },
    store: false,
    max_output_tokens: maxOutputTokens,
    text: {
      verbosity: "low",
      format: {
        type: "json_schema",
        name: schemaName,
        strict: true,
        schema,
      },
    },
    input: [
      {
        role: "system",
        content: [
          {
            type: "input_text",
            text: systemPrompt,
          },
        ],
      },
      {
        role: "user",
        content: [
          {
            type: "input_text",
            text: userPrompt,
          },
        ],
      },
    ],
  };
}

export function extractStructuredJson(responsePayload) {
  const contentItems = responsePayload?.output
    ?.filter((item) => item?.type === "message")
    ?.flatMap((item) => item.content ?? []) ?? [];

  const refusal = contentItems.find((item) => item.type === "refusal");

  if (refusal) {
    const error = new Error(refusal.refusal || "模型拒绝返回结构化结果");
    error.statusCode = 502;
    throw error;
  }

  const parsedItem = contentItems.find((item) => item?.parsed && typeof item.parsed === "object");
  if (parsedItem?.parsed) {
    return parsedItem.parsed;
  }

  const outputText = contentItems
    .filter((item) => item.type === "output_text")
    .map((item) => item.text)
    ?.join("\n")
    ?.trim();

  if (!outputText) {
    const incompleteReason = responsePayload?.incomplete_details?.reason;
    const status = responsePayload?.status;
    const details = [
      status ? `status=${status}` : "",
      incompleteReason ? `reason=${incompleteReason}` : "",
    ].filter(Boolean).join(", ");

    const error = new Error(details ? `模型没有返回可解析的结构化结果（${details}）` : "模型没有返回可解析的结构化结果");
    error.statusCode = 502;
    throw error;
  }

  try {
    return JSON.parse(outputText);
  } catch {
    const fenced = outputText.match(/```(?:json)?\s*([\s\S]*?)\s*```/i)?.[1]?.trim();
    if (fenced) {
      try {
        return JSON.parse(fenced);
      } catch {
        // fall through to final error
      }
    }

    const firstBrace = outputText.indexOf("{");
    const lastBrace = outputText.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      const candidate = outputText.slice(firstBrace, lastBrace + 1);
      try {
        return JSON.parse(candidate);
      } catch {
        // fall through to final error
      }
    }

    const error = new Error("模型返回了无法解析的 JSON");
    error.statusCode = 502;
    error.rawOutputText = truncateDebugText(outputText);
    throw error;
  }
}

export function extractPlainTextOutput(responsePayload) {
  const contentItems = responsePayload?.output
    ?.filter((item) => item?.type === "message")
    ?.flatMap((item) => item.content ?? []) ?? [];

  const refusal = contentItems.find((item) => item.type === "refusal");
  if (refusal) {
    const error = new Error(refusal.refusal || "模型拒绝返回文本结果");
    error.statusCode = 502;
    throw error;
  }

  const outputText = contentItems
    .filter((item) => item.type === "output_text")
    .map((item) => item.text)
    .join("\n")
    .trim();

  if (outputText) {
    const fenced = outputText.match(/```(?:html)?\s*([\s\S]*?)\s*```/i)?.[1]?.trim();
    return fenced || outputText;
  }

  const error = new Error("模型没有返回文本结果");
  error.statusCode = 502;
  throw error;
}

function truncateDebugText(value, maxLength = 12000) {
  const text = String(value || "");
  return text.length <= maxLength ? text : `${text.slice(0, maxLength)}\n...[truncated]`;
}
