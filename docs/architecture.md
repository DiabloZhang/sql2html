# Architecture

## 设计原则

这不是一个 SQL parser 项目。

本地代码只负责两类确定性工作：

1. 找出顶层 CTE 和最终查询的文本边界
2. 把模型返回的结构化结果渲染成页面

SQL 的逻辑理解交给模型完成。

## 流程

### 1. Block 标记

服务端扫描 SQL 顶层 `WITH ... AS (...)` 结构，生成：

- `cte_01_payment_receive`
- `cte_02_orders`
- `final_query`

同时记录每个 block 的：

- `label`
- `start`
- `end`
- `text`

### 2. Skill 调用

服务端把以下内容发给模型：

- 原始 SQL
- 本地 block anchors
- 三段固定 skill prompt
- 三段固定 JSON schema

本地不做关系骨架判断。

- 不在本地决定 upstream / join / union
- 不在本地决定业务职责和 join 解释
- 这些统一交给 LLM 返回结构化 JSON

Skill 采用三段：

1. `relationship pass`
2. `block semantics pass`
3. `graph projection pass`

统一约束：

- 只能引用已给定的 `block_id`
- 不得发明新的 block
- graph projection 只返回节点、边和 layout hints，不返回绝对坐标
- block semantics 必须返回一个可直接显示在节点上的短注释 `annotation`
- block semantics 需要把 filter 拆成 `partition_filters` 和 `other_filters`
- block semantics 需要返回 `join_plan`，用于描述当前 block 内部如何把多个上游 join 到一起
- 必须给每个 block 一个职责描述
- 必须写清关键计算、where、having、group by、join 条件和表列信息
- 不确定的地方写进 `warnings`

### 3. HTML 渲染

默认链路仍是前端接收结构化 JSON，渲染：

- 左侧 SQL 高亮输入框
- 右侧关系图

联动规则：

- 点击右侧节点，左侧选中对应 SQL block 文本范围
- 点击右侧节点，弹出该 block 的业务详情
- 节点正文直接显示 block 注释，帮助一眼读懂当前 block
- 详情包含核心业务逻辑、计算字段、where、having、group by、join 条件、上下游关系、表列名
- 前端根据 relations + layout hints 做确定性布局
- 前端支持画布缩放，但不修改真实布局坐标
- 开发者按钮可查看每一轮发给 LLM 的 request 和返回的 response

同时保留一个实验分支：

- `Render = LLM HTML · Exp`
- 服务端在三段结构化 pass 之后，额外请求一个 `html_experiment_pass`
- 这一步只返回可嵌入的 HTML fragment，不替代主分析 JSON
- 前端把 fragment 放进 sandbox iframe
- 如果该 pass 失败，自动回退到结构化画布

节点内部改成“目字型”结构：

- 顶部显示标题和简介
- 下方按信息类型渲染多个框
- `Filter` 框拆成 `时间/分区条件` 与 `其他条件`
- `Join` 框显示 join 图标、join 类型和 join 条件
- `Group` 框显示 group by 字段

关系展示规则：

- block 间箭头负责表达主链路上下游方向
- join 类型主要由下游节点内部的 `Join` 框表达，不只靠边颜色
- 同一个上游可以既是主链路上游，又是 join 输入来源

## Mock 模式

没有 API Key 时，服务端返回 mock 结果：

- block 锚点是真实的
- 不推断任何跨 block 关系
- graph projection 只把 block 平铺出来
- 用于验证 SQL 锚点、画板布局、节点弹层和联动
- 不代表最终模型效果

## 边界

本地 block 标记仍然是启发式的，不是完整 SQL 语法器。

它只保证：

- 顶层 CTE 能被稳定切出来
- 最终查询能被稳定标出来

它不保证：

- 所有方言都 100% 正确
- 内层子查询、窗口函数、join 条件被本地理解

这些都交给模型。
