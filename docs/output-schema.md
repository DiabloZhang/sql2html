# Output Schema

模型通过三段 schema 返回 JSON。

另外支持一个实验性的 HTML pass，不替代主 schema。

## Relationship Pass

- `summary`
- `warnings`
- `relations`

`relations[]` 字段：

- `id`
- `from_block_id`
- `to_block_id`
- `kind`
- `reason`
- `join_keys[]`
- `union_group`
- `contains_parent_block_id`
- `confidence`

要求：

- `from_block_id` / `to_block_id` 只能引用服务端提供的 block id
- 方向表示上游到下游
- `kind` 目前约束为 `upstream | join | contains | union`
- 如果是 join，`join_keys` 尽量写关键 join key
- 如果是 union，`union_group` 应给同一组分支共享 id

## Block Semantics Pass

每个 block 对应一个本地锚点：

- `block_id`
- `label`
- `annotation`
- `role`
- `depends_on[]`
- `source_tables[]`
- `output_columns[]`
- `key_calculations[]`
- `partition_filters[]`
- `other_filters[]`
- `having[]`
- `group_by[]`
- `join_conditions[]`
- `join_plan[]`
- `window_logic[]`
- `confidence`

要求：

- `block_id` 只能引用服务端提供的 block id
- `annotation` 是显示在节点上的一句短注释，优先让人一眼看懂 block 在做什么
- `depends_on` 只能引用已有 block id
- `partition_filters` 只放时间/分区类条件
- `other_filters` 放非分区过滤条件
- `key_calculations` 重点写计算字段，不要把直接透传字段塞满
- `join_conditions` 只写当前 block 内真正关键的 join 条件
- `join_plan` 用于描述当前 block 内部 join 结构，至少应包含：
  - `join_type`
  - `source_block_ids`
  - `join_conditions`
  - `purpose`

## Graph Projection Pass

### nodes

- `id`
- `block_id`
- `label`
- `kind`
- `core_logic`

要求：

- `id` 必须等于 `block_id`
- 每个节点必须绑定一个 `block_id`
- 节点不能发明不存在的 block
- `core_logic` 是画板节点内展示的主体文案
- 节点内部框的渲染数据优先来自 block semantics，而不是 graph projection

### edges

- `id`
- `from`
- `to`
- `kind`
- `label`

`kind` 目前约束为：

- `upstream`
- `join`
- `contains`
- `union`

### layout_hints.nodes

- `block_id`
- `preferred_rank`
- `parallel_group`
- `parallel_order`
- `is_terminal`

布局约束：

- 左到右表示上下游
- 上到下表示并列 `UNION` / `UNION ALL`

要求：

- 边只连接已返回的节点
- 方向表示上游到下游
- `join` 边的 `label` 应尽量写出关键 join 条件
- 不返回绝对坐标，前端根据 `layout_hints` 做确定性排布

## HTML Experiment Pass

这个 pass 只在前端选择 `LLM HTML · Exp` 时触发。

返回：

- 一个原始 `HTML fragment`

约束：

- 只返回 HTML，不返回 markdown 包裹
- 允许 `<style>`
- 不允许 `<script>`、远程资源、`iframe`、`canvas`、`svg`
- 每个 block 根节点必须带 `data-block-id`
- 前端把 fragment 放进 sandbox iframe
- 如果返回为空或不可用，前端回退结构化渲染
