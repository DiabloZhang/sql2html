# SQL2HIVE Product Requirements

## Product One-Liner

SQL2HIVE 是一个 SQL 可视化阅读工具。

输入一段 SQL，系统通过 Skill 让大模型产出 CTE 关系结构图；左边保留高亮 SQL，右边展示结构图和节点详情，帮助用户快速读懂 SQL 的业务逻辑。

## Product Mainline

产品只做两件核心事情：

1. 把 SQL 组织成一张清楚的 CTE 结构图
2. 让 SQL 原文和结构图高效联动

不做：

- SQL AST 产品化解析器
- 数据执行器
- schema 平台
- 元数据平台

## Core Architecture Decisions

### LLM-first

- SQL 的逻辑理解交给 Skill / 大模型
- 本地不做完整 SQL 语义解析

### Local-only deterministic work

本地只负责：

- 顶层 CTE 和最终查询的 block 锚点提炼
- SQL 高亮编辑器
- Skill 请求发起
- 画板渲染与交互

本地不负责：

- block 之间的关系判断
- join / union / contains 语义归因
- block 的业务职责解释

### Stable block anchors

本地为每个顶层 block 生成稳定 id：

- `cte_01_xxx`
- `cte_02_xxx`
- `final_query`

模型返回的节点和说明都必须引用这些 id。

## UI Requirements

### Layout

- 左边是 SQL 输入区
- 右边只保留画板
- 页面整体要高效阅读，不要低信息密度卡片堆叠
- 风格偏赛博朋克 / 极客风 / 像素风均可，但优先高效阅读
- 字体可以更小、更像工作台
- 左右宽度支持拖动调整
- 画布支持缩放，至少提供放大、缩小、重置到 100%

### Header

- 左上角标题固定为 `SQL2HIVE`
- 显示作者：`guozeliang.marshall@bytedance.com`
- 提供 `Developer` 按钮，用于查看发给 LLM 的内容和返回结果
- 默认展示中文文案；节点、详情、状态文案、模型解释默认输出中文

### SQL Editor

- 左侧输入框必须支持 SQL 高亮
- 优先使用现成脚本，不自己造 SQL 高亮
- 用户应能直接对照高亮 SQL 和右侧图

### Removed Panels

以下区域不再保留为常驻模块：

- Blocks
- Selected Block
- Walkthrough
- 旧的 summary 大卡片

### Node Detail Interaction

- 点击节点时，不要把其他位置整体半透明遮罩
- 详情应在右边弹出 / 滑出，不影响左侧 SQL 对照
- 点击节点时左边 SQL 同步高亮对应 block

### Generate Interaction

- 点击 `Generate Map` 后，画布区域显示一个像素风卡皮吧啦加载卡片
- 卡皮吧啦需要表现出持续打字动作，直到模型结果返回
- 加载文案应体现当前正在生成 SQL 关系图，而不是通用 spinner

## Graph Requirements

### Layout semantics

- 左到右表示上下游
- 上到下表示并列 `UNION` / `UNION ALL`

### Relationship types

需要支持表达：

- 上下游
- 包含
- join
- 并列 union / union all

### Node content

每个 block 节点需要展示：

- 名称
- 一行注释，直接说明“这个 block 在做什么”
- 核心业务逻辑

节点主体优先写：

- 关键计算字段

不需要堆太多直接透传字段。

节点结构改成“目字型”：

- 顶部：`kind`、标题、简介
- 中部：独立信息框
- 底部：按需展示 join / group 等结构信息框

### Node Internal Boxes

- `Filter` 框：拆成 `时间/分区条件` 和 `其他过滤条件`
- `Join` 框：用 join 图标表达 `left / inner / right / full`，图标下方展示 join 条件
- `Group` 框：有聚合时必须展示 `group by` 的字段
- 没有对应信息时不展示该框

### Detail content

点击节点后的详情要尽量包含：

- 核心业务逻辑
- 关键计算字段
- where / having
- group by
- join 条件
- 表列名称
- 上下游 block

### Join explanation

当前 join 阐释不够好，后续要重点加强。

原则：

- join 的解释不能只放在 block 层
- join 关系的说明应更多落在 edge 层
- 要回答“为什么 join”“按什么字段 join”“这个 join 对业务口径起什么作用”

补充规则：

- block 之间仍然保留明确上下游箭头
- join 语义不能只靠边颜色表达，必须在下游 block 内部显式展示 join 类型和 join 条件
- 一个上游 block 既可以是 `lineage` 上游，也可以是当前 block 的 `join input`
- 例如 `order_base -> order_bill_detail` 需要同时体现：
  - 它是 `order_bill_detail` 的上游
  - 它参与了当前 block 的 join 结构

## Mock Requirements

### Current rule

如果 mock 不能可靠搞清楚上下游关系和 join 关系，就不要伪造它。

mock 只展示本地真正能稳定做到的事情：

- 提炼顶层 block / CTE
- 高亮对应 SQL 文本
- 展示节点基础信息
- 不展示任何跨 block 关系和连线

### Do not fake certainty

- 不要在 mock 模式里强行猜复杂 join / CTE 依赖
- 不要让 mock 看起来像真的懂了 SQL

## Skill Requirements

Skill 输出要体现：

- CTE 关系结构
- block 核心业务职责
- block 注释 annotation
- 关键计算字段
- where / having / group by
- source tables
- output columns
- join 条件
- relationship kind
- layout hints

Skill 还需要补充输出：

- `partition_filters`
- `other_filters`
- `join_plan`
- `join_type`
- `join_source_blocks`

后续重点增强：

- edge 层 join 说明
- union / contains / join 的清晰布局
- `LLM HTML · Exp` 实验渲染模式，用于直接对比模型生成 HTML 与结构化画布

## Next Steps

当前按这个顺序推进：

1. 配置与安全收口：确保真实 key 只放 `.env`，示例文件只保留占位符。
2. Live 质量验证：用真实 SQL 集中验证 annotation、join 解释、union 排布、生成交互。
3. Feedback 按钮：支持填写 email 和问题原因，并连同 SQL / HTML 一起保存。
4. Export to Lark Doc：把当前结果导出到飞书文档，并补用户首次 CLI 登录引导。

## Backlog

### Feedback 按钮

- 页面提供反馈按钮
- 用户填写 `email` 和问题原因
- 提交时同时保存原始 SQL 和当前生成的 HTML
- 后端需要补存储方式和提交通道

### Export to Lark Doc

- 支持把当前结果导出到飞书文档
- 借助飞书 CLI 创建或更新文档
- 需要评估用户首次 `lark-cli auth login` 的引导和失败兜底

## Config Requirements

- 提供 `.env` 模板
- 用户自行填写模型 API Key 和模型名

## Documentation Rule

这个文档本身就是产品的一部分。

要求：

- 后续所有产品主线决策，记录在这里
- 后续所有重要细节要求，记录在这里
- 每次方向变化，都更新这份文档
