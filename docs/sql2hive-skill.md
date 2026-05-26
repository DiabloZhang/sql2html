# SQL2HIVE Skill

## Purpose

把 SQL 转成一张可交互的 CTE 结构图。

## Responsibilities

Skill 负责：

- 识别每个本地 block 在整条 SQL 链路中的角色
- 先输出 block 之间的上下游 / join / contains / union 关系
- 再输出每个 block 的结构化语义说明
- 每个 block 还要输出一行短注释 annotation
- 最后输出图节点、图边和 layout hints
- 为每个 block 提供可读的业务逻辑说明
- 为节点详情提供计算字段、`partition_filters`、`other_filters`、`group by`、`join 条件`、表列名等内容
- 把 filter 拆成 `partition_filters` 和 `other_filters`
- 输出 `join_plan`，明确当前 block 内部的 join 类型、join 输入来源和 join 条件

## Hard Constraints

1. 只能使用本地提供的 `block_id`
2. 不得发明不存在的 block
3. 图边方向必须是上游指向下游
4. 左到右是上下游，上到下是并列 union
5. graph projection 不返回绝对坐标，只返回 rank / parallel hints
6. 关键计算字段优先，直接透传字段可弱化
7. join 解释要尽量写清 join 条件和业务目的
8. 如果不确定，写进 warnings，不要假装确定
9. 同一个上游 block 可以既是当前 block 的 lineage 上游，也是在 `join_plan` 里的 join 输入来源

## Desired Output Quality

### Node

节点要回答：

- 这个 CTE / final query 在做什么
- 它真正重要的计算逻辑是什么
- 它的 where / join / group 结构分别是什么

### Edge

边要回答：

- 为什么会依赖这个上游
- 是什么关系：upstream / join / contains / union
- 如果是 join，关键条件是什么

## UI-oriented Hints

Skill 返回的内容要适配以下节点结构：

- 标题区：名称 + annotation
- Filter 框：`partition_filters`、`other_filters`
- Join 框：`join_plan`
- Group 框：`group_by`
- 主链路边：前端会画方向箭头和更平滑的连线
- join 图标：前端根据 `join_plan.join_type` 渲染 left / inner / right / full 的交集图标

## Current Product Notes

- 左边是高亮 SQL 输入
- 右边是结构图
- 点击节点后在右边弹出详情，不要遮罩整页
- mock 模式不应伪造复杂关系
