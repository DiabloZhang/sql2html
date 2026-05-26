export const RELATION_KIND_ENUM = ["upstream", "join", "contains", "union"];
export const NODE_KIND_ENUM = ["cte", "source", "transform", "join", "aggregate", "window", "result", "union"];
export const CONFIDENCE_ENUM = ["high", "medium", "low"];

export const RELATIONSHIP_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "warnings", "relations"],
  properties: {
    summary: {
      type: "string",
      description: "A concise description of the SQL dependency backbone.",
    },
    warnings: {
      type: "array",
      items: { type: "string" },
    },
    relations: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "id",
          "from_block_id",
          "to_block_id",
          "kind",
          "reason",
          "join_keys",
          "union_group",
          "contains_parent_block_id",
          "confidence",
        ],
        properties: {
          id: { type: "string" },
          from_block_id: { type: "string" },
          to_block_id: { type: "string" },
          kind: {
            type: "string",
            enum: RELATION_KIND_ENUM,
          },
          reason: { type: "string" },
          join_keys: {
            type: "array",
            items: { type: "string" },
          },
          union_group: {
            type: "string",
            description: "Shared id when multiple upstream blocks belong to the same UNION branch group.",
          },
          contains_parent_block_id: {
            type: "string",
            description: "Only used for contains relations when a block is nested inside another block's logic.",
          },
          confidence: {
            type: "string",
            enum: CONFIDENCE_ENUM,
          },
        },
      },
    },
  },
};

export const BLOCK_SEMANTICS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "warnings", "blocks"],
  properties: {
    summary: {
      type: "string",
      description: "A concise business summary of the SQL blocks.",
    },
    warnings: {
      type: "array",
      items: { type: "string" },
    },
    blocks: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "block_id",
          "label",
          "annotation",
          "role",
          "depends_on",
          "source_tables",
          "output_columns",
          "key_calculations",
          "partition_filters",
          "other_filters",
          "having",
          "group_by",
          "join_plan",
          "join_conditions",
          "window_logic",
          "confidence",
        ],
        properties: {
          block_id: { type: "string" },
          label: { type: "string" },
          annotation: {
            type: "string",
            description: "A short one-line note shown directly on the node so readers immediately know what this block does.",
          },
          role: { type: "string" },
          depends_on: {
            type: "array",
            items: { type: "string" },
          },
          source_tables: {
            type: "array",
            items: { type: "string" },
          },
          output_columns: {
            type: "array",
            items: { type: "string" },
          },
          key_calculations: {
            type: "array",
            items: { type: "string" },
          },
          partition_filters: {
            type: "array",
            items: { type: "string" },
          },
          other_filters: {
            type: "array",
            items: { type: "string" },
          },
          having: {
            type: "array",
            items: { type: "string" },
          },
          group_by: {
            type: "array",
            items: { type: "string" },
          },
          join_plan: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["join_type", "source_block_ids", "join_conditions", "purpose"],
              properties: {
                join_type: {
                  type: "string",
                  enum: ["left", "inner", "right", "full", "cross", "unknown"],
                },
                source_block_ids: {
                  type: "array",
                  items: { type: "string" },
                },
                join_conditions: {
                  type: "array",
                  items: { type: "string" },
                },
                purpose: { type: "string" },
              },
            },
          },
          join_conditions: {
            type: "array",
            items: { type: "string" },
          },
          window_logic: {
            type: "array",
            items: { type: "string" },
          },
          confidence: {
            type: "string",
            enum: CONFIDENCE_ENUM,
          },
        },
      },
    },
  },
};

export const GRAPH_PROJECTION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["title", "summary", "warnings", "nodes", "edges", "layout_hints"],
  properties: {
    title: { type: "string" },
    summary: { type: "string" },
    warnings: {
      type: "array",
      items: { type: "string" },
    },
    nodes: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "block_id", "label", "kind", "core_logic"],
        properties: {
          id: { type: "string" },
          block_id: { type: "string" },
          label: { type: "string" },
          kind: {
            type: "string",
            enum: NODE_KIND_ENUM,
          },
          core_logic: { type: "string" },
        },
      },
    },
    edges: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "from", "to", "kind", "label"],
        properties: {
          id: { type: "string" },
          from: { type: "string" },
          to: { type: "string" },
          kind: {
            type: "string",
            enum: RELATION_KIND_ENUM,
          },
          label: { type: "string" },
        },
      },
    },
    layout_hints: {
      type: "object",
      additionalProperties: false,
      required: ["nodes"],
      properties: {
        nodes: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: [
              "block_id",
              "preferred_rank",
              "parallel_group",
              "parallel_order",
              "is_terminal",
            ],
            properties: {
              block_id: { type: "string" },
              preferred_rank: {
                type: "integer",
                minimum: 0,
              },
              parallel_group: { type: "string" },
              parallel_order: { type: "integer" },
              is_terminal: { type: "boolean" },
            },
          },
        },
      },
    },
  },
};
