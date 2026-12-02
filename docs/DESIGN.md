# LogicIndexEngine 设计书

> **项目定位**：一个领域无关（Domain-Agnostic）的纯业务知识索引与检索引擎。支持用户自定义、挂载任意数量的**业务逻辑层（Logic Layers）**，剥离底层代码实现细节，仅维护纯业务规则与多维属性索引，并通过极简标准 **MCP / HTTP API** 向外部接入的任意 AI Agent（需求分析、代码审查、问答助手等）精准供给业务上下文；**推理、建议生成与代码核验等上层动作完全交由接入方 Agent 自行实现。**

---

## 一、 设计理念与核心抽象

### 1.1 为什么需要抽象化与纯知识化？
在实际软件工程中，不同团队面临的“非代码约束”各不相同（如政策合规参考、平台业务基线、交互风格规范等），而接入消费这些知识的 Agent 也多种多样（Cursor、Claude Code、Dify、自研产品/研发 Agent）。本工程将**“知识索引与精准供给”**与**“具体业务内容及上层 Agent 推理”**彻底解耦：

* **引擎层（通用工程）**：只负责多层配置定义、规则卡片管理、多维属性索引（`tags` / `code_paths` / `context_match` / `FTS5` / 可选向量）、关系图谱展开，以及通过 MCP 精准返回相关业务知识。
* **规则包层（领域配置）**：由用户按业务需要插拔配置多层逻辑（如 `examples/association-business` 可作为双层领域包接入）。
* **接入方 Agent（外部宿主）**：自行决定拿到规则知识后如何做需求评估、写沟通建议或审查 Code Diff，引擎不越俎代庖。

### 1.2 核心设计原则
1. **统一属性模型，不区分调用端**：不再割裂“研发侧”与“自然语言侧”。`tags`、`code_paths`、`context_match`、`layer` 均是规则节点的属性——通过代码逆向提取的规则天然带有 `code_paths` 与 `tags`，通过政策/文档提取或手工编写的规则带有 `tags` 与 `citation`。查询时传入什么条件，就按什么维度联合过滤与召回。
2. **MCP 纯知识供给（Pure Context Provider）**：MCP Server 仅提供“查层配置、看全局目录、按条件搜规则、按 ID 取全文”等原子工具，不绑定特定 Prompt、话术模板或审批流程。
3. **多层可插拔与冲突透明**：每层独立声明干预定位（`ADVISORY` / `GUIDANCE` / `BASELINE`）与优先级（`priority`）。遇到跨层或显式冲突时，引擎完整返回冲突双方、优先级与预设替代方案，由外部 Agent 或人自行裁决，不做静默覆盖。
4. **按场景精准过滤 + 零配置降级**：支持按上下文画像严格裁剪适用规则；未配置任何大模型 Key 时，仍可通过 `Manifest` + 属性倒排 + `SQLite FTS5`（BM25）+ 图谱 1 跳正常检索。

---

## 二、 核心概念模型

| 抽象概念 | 定义与职责 | 典型配置示例 |
| :--- | :--- | :--- |
| **Logic Layer（逻辑层）** | 规则的逻辑分组单元，定义层优先级、干预定位（`ADVISORY`/`GUIDANCE`/`BASELINE`）及扩展校验规则 | `L1: 政策规范参考层 (ADVISORY)`<br>`L2: 平台业务基线层 (BASELINE)` |
| **Logic Node（原子节点）** | 最小可检索、可引用的规则单元（`YAML Frontmatter + Markdown`） | 一条政策条款、一个状态机约束、一条通用交互风格契约 |
| **Rule Attributes（规则属性）** | 用于多维精准定位的元数据属性，统一挂载在节点上 | `tags`（业务标签）、`code_paths`（可选，代码提取规则自带的来源目录 Glob）、`context_match`（场景画像） |
| **Relation Edge（关系边）** | 节点间的语义依赖或互斥关系，用于 1 跳补全与冲突提示 | `DEPENDS_ON`, `CONFLICTS_WITH`, `GOVERNED_BY` |

---

## 三、 功能模块需求细分

### M1：可插拔多层配置引擎（Layer Registry）
* **M1.1 逻辑层注册（`layers.config.yaml`）**：支持用户声明 1~N 个逻辑层，配置层 ID、名称、权重顺序（`priority`）、定位模式（`ADVISORY` / `GUIDANCE` / `BASELINE`）及必填字段策略（如 `require_citation`）。
* **M1.2 Schema 校验器（Linter）**：校验所有原子节点文件的 YAML 元数据合法性、必选字段、ID 唯一性、标签词典规范及依赖边闭环检测。

### M2：统一多维索引与图谱构建（Unified Index & Graph）
* **M2.1 全局轻量清单（Manifest）**：自动编译精简的全局目录（`id`、`layer`、`title`、`tags`、`code_paths`、`summary`），供外部 Agent 第一步快速浏览路由。
* **M2.2 属性倒排与邻接图谱**：构建 `tag → node_ids`、`code_path_glob → node_ids` 倒排索引，以及节点间的 `depends_on` / `conflicts_with` 邻接表。
* **M2.3 统一混合检索引擎**：同一条查询管线支持任意组合传入 `query`（自然语言）、`tags`、`code_paths`、`layers`、`context`、`status`，并内置全量检索 + 1 跳图谱补全。

### M3：上下文过滤（Context Filtering）
* **M3.1 上下文画像严格匹配**：支持在查询时传入任意键值对画像（如 `{ "region": "local", "org_type": "行业协会" }`）。规则声明了画像维度但查询未传或不命中时剔除；规则 `context_match` 为空才视为全局适用。

### M4：纯知识供给与受控提议 MCP Server（`packages/mcp-server`）
对外暴露 **4 个只读检索工具 + 1 个受控草稿提议工具**，不做业务推理与建议生成：
* `list_layers`：返回当前工程启用的逻辑层配置、优先级及可用标签/画像词典。
* `get_manifest`：返回轻量全局索引清单，供接入方 Agent 自行浏览筛选目标规则 ID。
* `search_rules`：**统一检索入口**，接收 `{ query?, tags?, code_paths?, layers?, context?, limit? }`，执行画像过滤、多路召回、1 跳图谱展开，并返回完整规则卡片及冲突提示。
* `get_rules`：按 `node_ids[]` 精确拉取完整卡片全文及 1 跳关联节点。
* `propose_rule`：**受控写（默认受 `allow_draft_write` 开关控制）**，允许外部 Agent 在对话或编码现场提交新规则或修订建议；入口强制过 Schema 与技术词 Sanitizer 校验，且**强制锁定 `status: DRAFT`**（不覆写现有 `ACTIVE` 版本），统一进入 Web 管理台待人工审核发布。

### M5：冷启动提取器（`packages/miner`）
* **M5.1 代码逆向提取（`mine:code`）**：基于 AST 静态降噪提取高密度业务信号，按模块批处理蒸馏生成 `DRAFT` 卡片，并自动写入来源 `code_paths` 与提炼出的 `tags`。
* **M5.2 文档拆卡提取（`mine:doc`）**：对外部政策/规范文档（PDF/Word/MD）按条款结构切分，批量抽取约束并回溯截取引文 `citation`，生成 `DRAFT` 卡片。

### M6：Web 后台管理工作台（Admin Web UI）
* **M6.1 系统与层配置管理**：可视化调整 `layers.config.yaml`（增删逻辑层、权重优先级、模式与校验开关）、上下文画像字典及模型接入配置（OpenAI 兼容接口，支持零配置降级）。
* **M6.2 文档上传与 Miner 触发**：支持在 Web 端上传政策/规范文档（PDF、Word、Markdown 等）并触发 `mine:doc` 拆卡流水线，查看提取状态并直接审核生成的 `DRAFT` 卡片。
* **M6.3 规则卡全生命周期管理**：支持原子节点（`YAML + Markdown`）的在线新建、编辑、删除、`DRAFT → ACTIVE` 审核发布、状态上下线（`ACTIVE` / `DEPRECATED`）、关联关系维护；规则列表支持按状态、逻辑层、标签和关键字筛选，在侧边表单保存并发布或停用。
* **M6.4 索引维护**：支持在管理台触发全量索引重建并查看 Schema 校验结果，以及直接进行检索测试调试。

---

## 四、 系统架构设计

### 4.1 总体分层架构

```text
+-----------------------------------------------------------------------------+
|                        1. 外部宿主与接入层 (Host Clients)                     |
|   [管理后台：Web Admin UI]    [任意外部 Agent：Cursor / Claude / Dify / 自研]  |
+-------------------+----------------------------------+----------------------+
                    | (REST API)                       | (MCP Protocol / HTTP)
                    v                                  v
+-----------------------------------------------------------------------------+
|                    2. 纯知识供给服务层 (MCP Server & Web API)                |
|                                                                             |
|  [MCP Tools — 仅供给准确知识与受控接收 DRAFT，推理交由外部 Agent 完成]       |
|   - list_layers()     // 获取逻辑层定义与标签/画像词典                        |
|   - get_manifest()    // 获取轻量全局索引清单                                 |
|   - search_rules()    // 统一多维检索（query / tags / code_paths / context） |
|   - get_rules()       // 按 ID 精确拉取完整节点及 1 跳关联/冲突节点           |
|   - propose_rule()    // 受控写入：校验+防泄漏后仅落盘为 DRAFT，待后台人工审核 |
|                                                                             |
|  [Admin API]  层配置读写 | 文档上传触发 Miner | 规则CRUD与审核 | 重建索引     |
+--------------------------------------+--------------------------------------+
                                       |
                                       v
+-----------------------------------------------------------------------------+
|                    3. 核心索引与检索引擎 (Core Engine & Miner)               |
|                                                                             |
|  [Index Pipeline]   Schema校验 -> Manifest & 属性倒排构建 -> 图谱邻接表       |
|  [Unified Search]   画像严格过滤 -> 属性匹配/混合召回(RRF) -> 1跳展开与冲突标注 |
|  [Init Miner]       AST静态降噪 / 文档按条切分 -> OpenAI兼容蒸馏 -> Sanitizer |
+--------------------------------------+--------------------------------------+
                                       |
                                       v
+-----------------------------------------------------------------------------+
|                    4. 知识真源与嵌入式索引库 (Knowledge Store)                |
|                                                                             |
|  +----------------------------------+  +----------------------------------+ |
|  | 静态真源仓库 (Git: YAML + MD)     |  | 嵌入式索引库 (SQLite / Postgres)  | |
|  | - layers.config.yaml (层定义)     |  | - tag_mappings / path_globs      | |
|  | - nodes/<layer_id>/*.md (原子卡)  |  | - nodes_fts (FTS5 BM25)          | |
|  | - generated/manifest.json (清单)  |  | - vectors (Float32 BLOB / vec)   | |
|  +----------------------------------+  | - node_relations (图谱边表)       | |
|                                        +----------------------------------+ |
+-----------------------------------------------------------------------------+
```

### 4.2 推荐 GitHub 工程目录结构

```text
LogicIndexEngine/                   # 通用开源工程根目录
├── packages/
│   ├── core/                       # 核心引擎：层配置、YAML+MD解析、Schema校验、统一索引与检索器
│   ├── miner/                      # 冷启动逆向提取器（CLI）：AST预筛、长文档拆卡、Sanitizer净化
│   ├── mcp-server/                 # 标准 MCP Server：4 个只读检索工具 + 1 个受控 DRAFT 提议工具
│   └── web/                        # Web 后台管理工作台：配置、文档上传触发提取、规则CRUD与审核
├── examples/                       # 开箱即用的多领域规则包示例
│   └── association-business/       # 【领域实例】“政策规范 + 业务基线”双层规则包示例
│       ├── layers.config.yaml
│       ├── contexts/               # 上下文画像字典样例
│       └── nodes/
│           ├── policy-advisory/    # L1：政策规范层（ADVISORY模式）
│           └── business-baseline/  # L2：业务基线与风格层（BASELINE模式）
└── docs/
    └── DESIGN.md                   # 系统设计文档
```

### 4.3 索引存储选型与统一混合检索机制

#### A. 零部署嵌入式存储引擎（`IndexStore` 抽象）
引擎通过 `IndexStore` 接口解耦底层存储，**默认内置单文件 SQLite 方案（无需部署数据库服务）**，开源克隆即用；高并发团队服务端可平滑切换为 PostgreSQL（`pgvector`）：
* **多维属性倒排与图谱邻接表**：普通 SQL 表存储 `tag_mappings`、`code_path_globs` 与 `node_relations`，实现毫秒级精确匹配与 1 跳关联扩展；
* **全文检索（BM25）**：利用 SQLite 原生 **FTS5** 虚表实现关键词打分；中文通过应用层预分词（如 `segmentit` / `jieba`）或内置 `trigram` 分词器解决空格分词限制；
* **向量语义匹配**：5000 条以内规范体量默认将 `Float32Array` 向量以 `BLOB` 存表并在内存做精确余弦点积（1~3ms、零原生跨平台编译依赖），也可选配 `sqlite-vec` 扩展做 SQL KNN 查询。

#### B. 统一四步检索漏斗与零配置降级策略
* **统一模型接口与零配置降级**：语义向量化与 `miner` 蒸馏统一对接 **OpenAI 兼容接口**（可配置 `BASE_URL` / `API_KEY` / `MODEL`）。
  * **无模型 Key 降级**：在未配置任何模型 Key 时，引擎仍可通过 **`code_paths` / `tags` 属性精确匹配 + `SQLite FTS5`（BM25）+ 图谱 1 跳** 正常工作；若通过 MCP 接入外部 Agent，宿主 Agent 的大模型本身也可直接调用 `get_manifest` 浏览清单并点选 `node_ids`。
1. **硬过滤与必读保底**：按 `status=ACTIVE` 与 `context_match`（画像）**严格匹配**过滤（规则声明了画像维度但查询未传或不命中则剔除，规则 `context_match` 为空才全局适用），并强制注入 `global_style` 全局标签节点。
2. **多维统一召回（不区分调用端）**：
   * **结构化属性路（精确）**：若传入 `code_paths`，做 Glob/前缀匹配命中带有对应 `code_paths` 属性的节点；若传入 `tags`，做倒排匹配（业务侧未传或仅传部分 `tags` 时按宽松放行，避免漏掉规则）；
   * **自然语言路（当传入 `query` 时并发激活）**：
     * **< 500 条规则**：支持直接由接入 Agent 浏览轻量 `Manifest`（或通过 FTS5 + 标签词典）完成高准确率路由；
     * **≥ 500 条规则**：并发执行 **属性倒排 + `FTS5` BM25 + 向量相似度**（重点编码卡片中的 `常见触发场景` 口语描述），经 **RRF（倒数排名融合）** 取 Top-K 候选。
3. **图谱 1 跳补全与冲突透明返回**：沿 `depends_on` / `conflicts_with` 邻接表自动带出关联节点；若命中 `conflicts_with` 或跨层冲突，引擎完整返回冲突双方内容、所属层 `priority` 及预设替代方案，不静默覆盖。
4. **整卡读取**：仅返回完整规则卡片全文，不做文本切块。

### 4.4 项目内部的模型依赖边界（哪里需要接大模型？）
本项目内部采用 **OpenAI 兼容接口（可配 `BASE_URL` / `API_KEY` / `MODEL`）**，但大模型并非强绑定依赖，各模块分工如下：

| 模块/场景 | 是否需要项目内部接大模型 | 原因与降级说明 |
| :--- | :--- | :--- |
| **MCP 检索与 Web 规则管理** | **否（0 LLM 调用）** | 查层配置、Manifest、属性倒排、FTS5 全文、图谱 1 跳、CRUD 与审核全为确定性代码；日常推理完全由接入 MCP 的外部宿主 Agent 自带模型完成。 |
| **内置 `Miner`（`mine:doc` / `mine:code`）** | **推荐接入（轻量蒸馏模型）** | 文档按条拆卡、代码条件去技术化翻译、自动推荐 `tags` 与关联边依赖模型语义理解。若完全由外部 Agent（如 Cursor）读文档/代码后调 `propose_rule` 提议草稿，本引擎也可 **0 Key** 运行。 |
| **语义向量检索（≥500 条增强）** | **可选接入（Embedding 模型）** | 仅在规则超过 500 条且需要向量粗排时用于生成文本向量；未配 Key 时自动降级为 `Manifest` + 属性倒排 + `FTS5 (BM25)`。 |

---

## 五、 核心配置与数据契约

### 5.1 逻辑层配置文件（`layers.config.yaml`）
通过配置文件即可插拔扩展任意逻辑层，以下展示将**“政策规范 + 业务基线”**作为两层接入的示例：

```yaml
version: "1.0"
project: "LogicIndexEngine"

layers:
  - id: "policy-advisory"
    name: "政策规范参考层"
    priority: 100
    mode: "ADVISORY"                # 建议参考层（提供风险依据与替代方案参考）
    require_citation: true          # 启用防幻觉强制引用校验
    description: "外部监管政策、行业准入及组织合规参考条款"

  - id: "business-baseline"
    name: "平台业务基线层"
    priority: 200
    mode: "BASELINE"                # 业务基线层（状态流转、业务不变量与交互风格契约）
    require_citation: false
    description: "核心业务状态机、业务不变量及系统统一功能风格契约"
```

### 5.2 统一原子节点 Schema（`YAML Frontmatter + Markdown`）

所有逻辑层共用同一套顶层契约。`code_paths` 作为规则的可选属性，仅在规则由代码提取或强关联特定模块目录时存在：

```yaml
id: "NODE-001"
layer: "business-baseline"          # 对应 layers.config.yaml 中的 layer.id
title: "资金订单与开票主体一致性基线"
level: "INVARIANT"                  # 层内分级：HIGH_ADVICE | GUIDANCE | INVARIANT | STYLE
status: "ACTIVE"                    # ACTIVE | DRAFT | DEPRECATED

tags: ["billing", "invoice"]        # 业务标签（global_style 表示全局必读）
code_paths:                         # 可选属性：从代码提取的规则自动携带，纯业务/政策规则可留空
  - "src/modules/billing/**"

context_match:                      # 上下文画像过滤条件（为空表示全局适用）
  scope: ["general"]

invariants:                         # 核心业务不变量与边界约束
  - "订单收款账户主体必须与开票主体一致"
  - "已正式开票记录不可直接修改金额，须走红冲或退费流程"

alternatives: []                    # 预设替代方案（供调用方 Agent 参考）

citation:                           # 依据溯源（require_citation=true 时必填）
  source: ""
  clause: ""
  effective_date: ""

relations:
  depends_on: []
  conflicts_with: []
```

---

## 六、 MCP 工具契约与外部 Agent 接入范式

`LogicIndexEngine` **本身不内置业务 Agent 推理逻辑**，而是通过极简 MCP 接口向外部 Agent 供给高纯度知识上下文，具体用法由接入方自主编排：

### 6.1 MCP 工具定义
| Tool 名称 | 权限 | 输入参数 | 返回内容与职责 |
| :--- | :--- | :--- | :--- |
| `list_layers` | 只读 | 无 | 返回 `layers.config.yaml` 层配置（含 `priority`、`mode`）、可用 `tags` 词典及 `context` 画像字段定义 |
| `get_manifest` | 只读 | `layers?`, `status?` | 返回轻量目录清单（`id`、`layer`、`title`、`tags`、`code_paths`、`summary`），供接入方大模型自行点选 |
| `search_rules` | 只读 | `query?`, `tags?`, `code_paths?`, `layers?`, `context?`, `limit?` | 统一多维检索入口，返回按相关性/层级排序的完整规则节点、1 跳关联节点与冲突说明 |
| `get_rules` | 只读 | `ids[]`, `include_neighbors?` | 按节点 ID 精确读取完整卡片内容及关联图谱节点 |
| `propose_rule` | 受控写 | `layer`, `title`, `tags`, `code_paths?`, `context_match?`, `invariants`, `alternatives?`, `citation?`, `relations?`, `body`, `target_rule_id?` | 经 Schema 与技术词 Sanitizer 校验后，**强制写入 `status: DRAFT`**（修订已有规则时生成待审草案不覆写现网），供 Web 后台人工审核发布 |

### 6.2 外部 Agent 典型消费与沉淀方式（由接入方自行实现）
* **接入需求设计 / 产品 Agent**：产品 Agent 在评估新需求时，将需求文本与客户画像传给 `search_rules({ query, context })`（或先读 `get_manifest`），拿到 `ADVISORY` 条款原文、`alternatives` 与 `BASELINE` 风格契约后，**由产品 Agent 自己生成合规评估意见、客户沟通话术与 PRD 草案**；定稿新规则后可直接调用 `propose_rule` 沉淀为 `DRAFT`。
* **接入研发 / 代码审查 Agent（如 Cursor / CI Review Bot）**：研发 Agent 在改代码或审 PR 时，把正在修改的文件路径和变更意图传给 `search_rules({ code_paths, query })`，拿到相关 `invariants` 与 `global_style` 后，**由研发 Agent 自己比对 Code Diff 找出逻辑缺陷或生成单元测试**；亦可直接提炼任意语言代码中的业务规则并通过 `propose_rule` 推入 `DRAFT` 待审队列。

---

## 七、 初始构建与变动维护机制（Init Miner & Living Sync）

工程采用 **“确定性静态程序做 90% 降噪 + 轻量大模型只做 10% 语义翻译 + Web 后台人工审核转正”** 的低成本闭环。

### 7.1 冷启动初始文档构建（`packages/miner`）

遵循 **“骨架先行 → 核心 20% 逆向批处理生成 DRAFT → 用到哪补哪”** 原则。

#### A. 代码库逆向提取流水线（Code-to-Baseline Miner）
4 个步骤中仅第 2 步调用大模型，其余全部由本地确定性脚本执行（0 Token）：

| 阶段 | 核心技术栈 | 处理逻辑与降本机制 | 是否调用 LLM |
| :--- | :--- | :--- | :--- |
| **Step 1：信号提取与降噪** | **Tree-sitter**（多语言 AST）或 TS/Java 编译器 API | 按模块目录聚类，丢弃 CRUD/DTO/ORM 样板代码，仅抽取 4 类高密度信号：① 状态枚举与流转字典；② 前置守卫 `if(...) throw` 及错误提示文案；③ 权限注解；④ 单测 `describe/it` 业务标题。可将 100KB 源码压至 ~3KB 摘要（压缩率 >90%）。 | **否（0 Token）** |
| **Step 2：业务语义蒸馏** | **OpenAI 兼容轻量模型** + **JSON Schema 输出** | **按业务域批处理**（1 个模块 = 1 次请求，非逐文件调用），把代码条件翻译为纯业务描述；结合 Signal Hash 缓存，未变更模块跳过不重跑。 | **是（唯一调用点）** |
| **Step 3：去重与风格抽提** | 本地相似度 / BM25 + 出现频次统计 | 合并同域冗余规则；跨多模块反复出现的共性模式自动抽提为候选 `global_style` 契约。 | **否** |
| **Step 4：净化校验与落盘** | 正则 + AST 动态技术词黑名单 + `gray-matter` | 用 Step 1 收集的类名、方法名、表名过滤残留技术词；自动把扫描目录写入规则属性 `code_paths` 并生成 `tags`，落盘为 `status: DRAFT`，在 Web 后台审核转正。 | **否（0 Token）** |

#### B. 外部长文档拆卡流水线（Doc-to-Advisory Miner）
1. **结构化切条与预筛（0 Token）**：在 Web 后台上传或通过 CLI 读取 PDF/Word/MD，使用解析器按“章/节/第 X 条”切分并过滤无约束总则/附则条款（削减约 40% 文本）。
2. **Batch 批量提取与原文零复述**：每 10~15 条打包发送一次轻量模型，仅返回命中条款号、标签及替代方案；`citation.quote` 由本地代码直接按编号从原条款截取，省去 Output Token 并杜绝法条幻觉。

#### C. 增量 CLI 命令设计
```bash
# 从指定代码目录逆向生成基线草稿（自动携带 code_paths 属性）
npx logic-index mine:code --dir ./src/modules/billing --tags billing,invoice --layer business-baseline --out ./nodes

# 从外部政策/规范文档拆解生成建议层草稿
npx logic-index mine:doc --file ./policies/regulation.pdf --layer policy-advisory --out ./nodes
```

### 7.2 规范日常维护与静态巡检（Living Sync）
1. **Web 工作台在线维护**：日常规则的新增、修订、`DRAFT → ACTIVE` 发布及过期下线（`DEPRECATED`）均可在 Web 后台直接完成并一键重建索引。
2. **属性与目录有效性 Linter**：CI 或管理台重建索引时执行 0 成本静态校验：① 校验 `tags` 词典与关系边合法性；② 对携带了 `code_paths` 属性的规则，检查对应路径是否在目标仓库中仍有效，防止重构后残留失效路径。
3. **外部文档版本对比（Phase 2）**：记录源文件和版本标识，对比条款变化。按第 7.3 节定位既有规则，形成同 ID 的待审修订或提示审核人确认删除。

---

### 7.3 规则粒度与文档聚合

#### A. 拆分与合并标准

**一张规则卡回答一个明确的业务问题。** 判断粒度时，先写出它要回答的问题，再判断其中的内容是否需要一起检索和审核。文档标题和条款编号用于定位来源，业务问题决定卡片范围。

| 情形 | 处理 |
| --- | --- |
| 同一业务对象、同一决策问题、同一制度口径下的可选分支 | 合并成一张卡，正文按分支列出各自的条件、结果和必要例外。分支条件可以不同 |
| 同一主题下可以独立回答、执行或验收的不同问题 | 拆成不同卡。用共同标签组织，存在依赖或冲突时记录关联规则 ID |
| 某个分支内包含较复杂、可独立维护的公式或流程 | 总卡保留分支的选择条件，通过关联规则指向独立的计算或流程卡 |
| 相似问题属于不同逻辑层，或分别受不同的制度口径管辖 | 分开维护和审核。适用范围写在正文里 |

以「会员缴费模式」为例。若自然日、动态和固定是同一个配置项的三个选项，就放在同一张卡，标题可以是「会员缴费模式」。如果自然日描述的是周期，而动态和固定描述的是金额口径，就分别维护「缴费周期」和「缴费金额计算」两张卡。

#### B. 文档后续导入与审核（Phase 2）

在目标逻辑层内，用**业务对象、决策问题与制度口径**识别同一规则。标题、标签和语义相似度用来召回候选，已有来源的条款定位和版本信息用于核对。确认匹配后，以原规则 ID 提交修订。文件改名、条款编号变化或文案调整都可以沿用该 ID。命中多个候选、无法判定是否替换原文，或资料结论冲突时，由审核人确认目标及处理方式。

| 文档导入情形 | 处理结果 |
| --- | --- |
| 首次导入「缴费模式—自然日缴费」 | 生成「会员缴费模式」候选卡，正文先记录自然日缴费，保留来源依据 |
| 再次导入相同内容和依据 | 跳过，沿用原规则 ID |
| 补充相同分支的不同依据，且业务内容一致 | 视为来源补充，对原 ID 生成待审修订 |
| 已确认是自然日缴费条款的新版本，且要求发生变化 | 对原 ID 生成待审修订，只修改对应分支。其他分支保留 |
| 导入同一选择问题的新分支，例如动态缴费 | 对原 ID 生成待审修订，在同一张卡追加该分支及其来源 |
| 导入缴费计算或审批等独立要求 | 新建规则卡，需要时关联「会员缴费模式」 |
| 上传的材料只覆盖部分分支，或来源间有冲突 | 保留其他分支。缺失和冲突交给审核人核对，确认废止后才能移除分支 |

待审视图逐项显示新增、修改或拟移除的分支，标出变更前后内容和对应来源。合并多个条款时，每个分支都应能回溯到原文件版本、条款和原文。重复提交同一份待审变更时跳过。若已有不同的待审修订，先显示差异供审核人合并。修订通过前 MCP 继续提供当前生效版。

## 八、 开源工程演进路线图

| 阶段 | 核心目标 | 交付物 |
| :--- | :--- | :--- |
| **Phase 1：通用底座、冷启动与 Web 管理台 MVP** | 实现多层配置解析、统一属性倒排（`tags` / `code_paths`）与 `FTS5` 检索、极简 MCP Server（4 读 + 1 受控 `propose_rule`）、`mine:code` / `mine:doc` CLI，以及 Web 后台管理工作台（层与模型配置、文档上传提取、规则 CRUD 与 `DRAFT` 审核） | `@logic-index/core`、`@logic-index/miner`、`@logic-index/mcp-server`、`@logic-index/web` 及 `examples/association-business` 示例包 |
| **Phase 2：向量增强与多端生态** | 补全向量相似度粗排与 RRF 融合（`BLOB` / `sqlite-vec` / `pgvector`）、原始文档按业务问题聚合与后续导入（第 7.3 节）、多仓库增量同步脚本及标准化外部 Agent 接入示例（Cursor / Dify / CI Review 示例配置） | 向量检索插件、外部 Agent 接入范例集、文档版本 Diff 工具 |
| **Phase 3：图谱可视化与高级治理** | 提供多层关系图谱交互式可视化、跨层冲突模拟沙盒及更多行业示例规则包 | 图谱可视化面板、多行业 Example Packs |
