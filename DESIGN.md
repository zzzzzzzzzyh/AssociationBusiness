# 通用多层业务逻辑索引与 Agent 指导引擎设计书

> **项目定位**：一个领域无关（Domain-Agnostic）的工程化知识索引与规则引擎。支持用户自定义、挂载任意数量的**业务逻辑层（Logic Layers）**，剥离底层代码实现细节，仅维护纯业务规则、约束与业务标签体系，并通过标准协议（MCP / API）为**业务需求设计**与**研发代码审查**两类 Agent 提供精准上下文与逻辑校验能力。

---

## 一、 设计理念与核心抽象

### 1.1 为什么需要抽象化？
在实际软件工程中，不同团队面临的“非代码约束”各不相同（例如：有的团队需要“政策法规建议层 + 平台业务基线层”，有的需要“金融监管层 + 领域状态机层 + UI 交互风格层”）。本工程将“具体的业务内容”与“索引/检索/审查引擎”彻底解耦：

* **引擎层（通用工程）**：负责规范定义（Schema）、多层优先级调度、关系图谱索引、上下文画像过滤、特例裁决留痕以及 MCP 工具暴露。
* **规则包层（领域配置）**：由用户按业务需求插拔配置多层逻辑（如 `AssociationBusiness` 可作为其中的一个双层领域包接入）。

### 1.2 核心设计原则
1. **逻辑与实现彻底分离（Pure Tag Decoupling）**：知识库仅描述“业务应该如何运作、有哪些边界与风格约定”，不存储数据库 DDL、接口字段，**甚至不耦合任何代码目录路径**；知识库与代码仓库之间完全通过**统一业务标签（Tags）**间接桥接。
2. **多层可插拔与分级干预（Pluggable Layers & Modes）**：每一层可独立声明干预模式——仅做参考建议（`ADVISORY`）、风格/结构引导（`GUIDANCE`）或基线逻辑校验（`BASELINE`），不强行“一票否决”。
3. **单源双用（Single Source, Dual Consumers）**：同一套原子知识索引，通过不同的视角适配层，同时服务**业务侧（需求设计/合规评估）**与**研发侧（编码提示/PR 逻辑审查）**。
4. **以实际业务为准的豁免机制（Context & Override）**：支持按运行上下文（如租户/场景画像）过滤规则，并支持对偏离规则的决策进行“特例留痕”，防止下游审查误报。

---

## 二、 核心概念模型

| 抽象概念 | 定义与职责 | 典型配置示例 |
| :--- | :--- | :--- |
| **Logic Layer（逻辑层）** | 规则的逻辑分组单元，定义层级优先级、干预模式、默认受众与扩展 Schema | `L1: 政策/合规建议层 (ADVISORY)`<br>`L2: 业务基线与风格层 (BASELINE)` |
| **Logic Node（原子节点）** | 最小可检索、可引用的规则单元（`YAML Frontmatter + Markdown`） | 一条监管参考条款、一个实体状态机、一条通用交互风格契约 |
| **Business Tag（业务标签）** | 连接“纯业务知识库”与“多个异构代码仓库”的唯一解耦桥梁 | `billing`, `invoice`, `branch_org`, `global_style` |
| **Repo Tag Map（仓内标签映射）** | 存放在业务代码仓库内的轻量映射（如 `.logic-index/tag-map.yaml` 或注解），由研发认领标签 | `"src/modules/billing/**": ["billing", "invoice"]` |
| **Context Profile（上下文画像）** | 用于动态裁剪适用规则的环境/客户/场景标签集 | `region`, `org_type`, `edition`, `compliance_level` |
| **Relation Edge（关系边）** | 跨层或同层节点间的语义依赖关系，用于影响面推演 | `DEPENDS_ON`, `CONFLICTS_WITH`, `GOVERNED_BY` |
| **Override（特例裁决）** | 人工结合实际情况偏离某条规则后的结构化豁免记录 | 针对某租户/某需求单允许绕过某条建议或基线 |

---

## 三、 功能模块需求细分

### M1：可插拔多层配置引擎（Layer Registry）
* **M1.1 逻辑层注册（`layers.config.yaml`）**：支持用户声明 1~N 个逻辑层，配置层 ID、权重顺序、干预模式（`ADVISORY` / `GUIDANCE` / `BASELINE`）、可见范围（`business` / `dev` / `all`）以及自定义校验字段。
* **M1.2 Schema 校验器（Linter）**：CI 阶段自动校验所有原子节点文件的 YAML 元数据合法性、必选字段（如 `ADVISORY` 层若开启强溯源则必须填写 `citation`）、ID 唯一性、标签词典规范及依赖边闭环检测。

### M2：原子知识索引与图谱构建（Index & Graph Builder）
* **M2.1 全局轻量清单生成（Manifest）**：自动编译生成精简的全局索引文件（仅包含 `id`、`layer`、`title`、`tags`、`summary`），体积可控，供 Agent 在推理第一步精确路由。
* **M2.2 标签倒排与图谱索引**：构建“业务标签 `tag` → 节点 ID 列表”的倒排索引（JSON / SQLite），以及节点间的 1~N 跳依赖邻接表。
* **M2.3 混合检索接口**：支持 **Manifest 路由 / 标签精确查找（主）+ 图谱展开（辅）+ 语义向量召回（兜底）** 三段式查询，避免纯 RAG 切片导致的规则上下文残缺。

### M3：上下文过滤与特例留痕（Context & Override）
* **M3.1 上下文画像匹配**：支持在查询时传入任意键值对画像（如 `{ "region": "local", "type": "A" }`），自动剔除不匹配的规则节点。
* **M3.2 例外裁决管理（Override Registry）**：提供标准化的特例登记能力（记录：`target_context`、`rule_id`、`ref_id`、`reason`、`approved_by`、`expires_at`），供上游确认后持久化，下游检验时自动识别豁免。

### M4：双视角 Agent 适配与工具层（MCP Server & Adapters）
* **M4.1 业务/需求侧工具集（Business Advisory Adapter）**：
  * 多层漏斗评估：按层优先级依次检视需求文本，区分“建议参考”与“基线冲突”。
  * 替代方案与依据输出：对命中 `ADVISORY` 层的风险点，附带原文出处与卡片预设的替代方案，支持一键登记特例。
  * 影响面分析：沿图谱边展开受波及的关联节点。
* **M4.2 研发/审查侧工具集（Dev Guard Adapter）**：
  * 标签两跳反查（`lookup_by_tags`）：代码仓先通过自身的 `tag-map.yaml` 或模块 `@logic-tags` 注解解析出改动文件的业务标签，再向知识库精确拉取对应 `BASELINE` 规则、全局风格契约及有效 `Override`，屏蔽无关建议层噪音。
  * Diff 逻辑核验：对照代码变更与节点中的 `invariants`（业务不变量），识别状态校验缺失、风格不一致或破坏契约的逻辑缺陷。
  * 验收断言生成：依据前置条件与边界规则生成测试用例骨架。

### M5：规范演进闭环（Steward & Lifecycle）
* **M5.1 时效性管理**：支持节点生命周期状态（`DRAFT` / `ACTIVE` / `DEPRECATED`），自动降权过期规则。
* **M5.2 变更草案提议**：支持 Agent 根据定稿需求或突破基线的代码提交规范更新草案（PR），经人工 Review 后合并生效。

### M6：Web 后台管理工作台（Admin Web UI）
* **M6.1 系统与层配置管理**：可视化调整 `layers.config.yaml`（增删逻辑层、权重优先级、干预模式、受众与校验开关）、上下文画像字典及模型接入配置（OpenAI 兼容接口，支持零配置降级）。
* **M6.2 文档上传与 Miner 触发**：支持在 Web 端上传政策/规范文档（PDF、Word、Markdown 等）并触发 `mine:doc` 拆卡流水线，实时查看提取进度与生成 `DRAFT` 卡片。
* **M6.3 规则卡全生命周期管理**：支持原子节点（`YAML + Markdown`）的在线新建、编辑、删除、`DRAFT → ACTIVE` 审核发布、状态上下线、关联关系维护及规则索引重建。
* **M6.4 特例裁决与目录运维**：支持在界面中查询/新增/撤销 `Override` 豁免记录，以及浏览器触发全量索引重建与 Schema 校验结果查看。

---

## 四、 系统架构设计

### 4.1 总体分层架构

```text
+-----------------------------------------------------------------------------+
|                        1. 外部宿主与接入层 (Host Clients)                     |
|  [管理后台：Web Admin UI] [业务侧：IM/Dify/Coze] [研发侧：IDE/Cursor、Git CI] |
+--------------------------------------+--------------------------------------+
                                       |  (MCP Protocol / REST API)
                                       v
+-----------------------------------------------------------------------------+
|                    2. 角色视角适配层 (Agent Role Adapters)                   |
|                                                                             |
|  +----------------------------------+  +----------------------------------+ |
|  |  Business Advisor Adapter        |  |  Dev Guard Adapter               | |
|  |  - 多层漏斗预审 Prompt & 工作流    |  |  - 标签两跳反查去噪工作流         | |
|  |  - 引用白名单防幻觉约束            |  |  - Diff vs Invariants 逻辑校验   | |
|  |  - 特例裁决交互闭环                |  |  - 结合 Override 过滤误报         | |
|  +----------------------------------+  +----------------------------------+ |
+--------------------------------------+--------------------------------------+
                                       |
                                       v
+-----------------------------------------------------------------------------+
|                 3. 核心检索与 MCP 服务层 (Core Engine & MCP)                 |
|                                                                             |
|  [MCP Tools]                                                                |
|   - list_layers()                  // 读取当前工程启用的逻辑层配置与策略       |
|   - get_index_manifest()           // 获取轻量全局索引清单（精确路由）          |
|   - query_nodes_with_context()     // 按画像+层策略拉取完整节点及1跳关联节点    |
|   - lookup_by_tags()               // 通过业务标签反查受约束基线与全局风格      |
|   - register_override()            // 写入/查询特例裁决留痕                   |
|                                                                             |
|  [Engine Pipeline]  Schema校验 -> Tag倒排 & Manifest构建 -> 图谱与混合检索器   |
+--------------------------------------+--------------------------------------+
                                       |
                                       v
+-----------------------------------------------------------------------------+
|                   4. 可插拔知识存储层 (Pluggable Knowledge Store)             |
|                                                                             |
|  +----------------------------------+  +----------------------------------+ |
|  | 静态真源仓库 (Git: YAML + MD)     |  | 运行态状态库 (SQLite / Postgres)  | |
|  | - layers.config.yaml (层定义)     |  | - overrides (特例裁决留痕)        | |
|  | - nodes/<layer_id>/*.md (原子卡)  |  | - context_profiles (画像配置)     | |
|  | - generated/manifest.json (索引)  |  | - review_logs (审查与反馈记录)    | |
|  +----------------------------------+  +----------------------------------+ |
+-----------------------------------------------------------------------------+
```

### 4.2 推荐 GitHub 工程目录结构

```text
logic-index-engine/                 # 通用开源工程根目录
├── packages/
│   ├── core/                       # 核心引擎：层配置解析、YAML+MD加载、Schema校验、图谱与Manifest构建
│   ├── miner/                      # 冷启动逆向提取器（CLI）：AST预筛、长文档拆卡、Sanitizer净化与DRAFT生成
│   ├── mcp-server/                 # 标准 MCP Server：对外暴露统一查询、反查与Override工具
│   ├── web/                        # Web 后台管理界面：配置调整、文档上传与Miner触发、规则编辑与DRAFT审核
│   └── adapters/                   # 面向业务侧 / 研发侧的 Prompt 模板、审查工作流与 GitHub Action
├── examples/                       # 开箱即用的多领域规则包示例
│   └── association-business/       # 【领域实例】把“政策规范 + 业务基线”作为两层逻辑层接入
│       ├── layers.config.yaml
│       ├── contexts/               # 协会画像样例
│       └── nodes/
│           ├── policy-advisory/    # L1：政策规范层（ADVISORY模式）
│           └── business-baseline/  # L2：业务基线与风格层（BASELINE模式）
├── overrides/                      # 本地或演示用特例裁决存储（生产可接数据库）
└── docs/
    └── DESIGN.md                   # 系统设计文档
```

### 4.3 索引存储选型与自然语言混合召回机制

#### A. 零部署嵌入式存储引擎（`IndexStore` 抽象）
引擎通过 `IndexStore` 接口解耦底层存储，**默认内置单文件 SQLite 方案（无需部署数据库服务）**，开源克隆即用；团队高并发多人服务端可平滑切换为 PostgreSQL（`pgvector`）：
* **标签倒排与图谱邻接表**：普通 SQL 表（`tag_mappings`、`node_relations`）实现毫秒级精确反查与 1~N 跳关联扩展；
* **全文检索（BM25）**：利用 SQLite 原生 **FTS5** 虚表实现关键词打分；中文通过“应用层预分词（如 jieba/segmentit）”或内置 `trigram` 分词器解决原生空格分词限制；
* **向量语义匹配**：5000 条以内规范体量默认将 `Float32Array` 向量以 `BLOB` 存表并在内存做精确余弦点积（1~3ms、零原生跨平台编译依赖），也可选配 `sqlite-vec` 扩展做 SQL KNN 查询。

#### B. 自然语言四步召回漏斗（业务侧）与模型降级策略
* **统一模型接口与零配置降级**：语义向量化与 `miner` 蒸馏统一对接 **OpenAI 兼容接口**（可配置 `BASE_URL` / `API_KEY` / `MODEL`）；未配置任何模型 Key 时自动零依赖降级，仍可通过 `Manifest` + `Tag` 倒排 + `SQLite FTS5`（BM25）+ 图谱 1 跳正常检索。
1. **硬过滤与必读保底**：按 `status=ACTIVE` 与 `context_match`（画像）**严格匹配**过滤（规则声明了画像维度但查询未传或不命中则剔除，规则 `context_match` 为空才全局适用），并强制注入 `global_style` 全局标签节点；
2. **规模自适应路由（标签宽松保召回）**：当业务侧检索未传或仅传部分 `tags` 时按通配放行，避免漏掉规则：
   * **< 500 条规则**：走 **Tag 词典 + 全局轻量 `Manifest` 目录直选**，由模型根据语义直接点选 `tags` 与 `node_ids`（避免跨表达词汇不重合导致的漏召回）；
   * **≥ 500 条规则**：先做 Query 业务词扩展与标签预测，再并发执行 **Tag 倒排 + FTS5 BM25 + 向量相似度** 三路粗排，经 **RRF（倒数排名融合）** 取 Top-30 摘要交模型精筛（向量索引重点编码卡片中的 `常见触发场景` 口语描述，提升命中率）；
3. **图谱 1 跳补全与冲突说明**：沿 `depends_on` / `conflicts_with` 邻接表自动带出关联业务域节点；若命中 `conflicts_with` 或跨层冲突，引擎完整返回冲突双方内容、所属层优先级及裁决建议（含替代方案与 `Override` 引导），不静默覆盖；
4. **整卡读取**：仅拉取最终命中的完整卡片全文，不做文本切块。

---

## 五、 核心配置与数据契约

### 5.1 逻辑层配置文件（`layers.config.yaml`）
通过配置文件即可扩展任意逻辑层，以下展示将**“政策规范 + 业务基线”**作为两层逻辑层接入的示例：

```yaml
version: "1.0"
project: "AssociationBusiness"

layers:
  - id: "policy-advisory"
    name: "政策规范参考层"
    priority: 100
    mode: "ADVISORY"                # 仅提供风险建议、原文溯源与替代方案，不强制阻断
    audience: ["business"]          # 默认主要面向业务/产品侧
    require_citation: true          # 启用防幻觉强制引用校验
    description: "外部监管政策、行业准入及组织合规参考条款"

  - id: "business-baseline"
    name: "平台业务基线层"
    priority: 200
    mode: "BASELINE"                # 用于维持功能风格统一与研发逻辑校验，支持特例豁免
    audience: ["business", "dev"]   # 业务设计与研发审查共同消费
    enable_tag_lookup: true         # 开启基于业务标签的精确反查
    description: "核心业务状态机、业务不变量、系统交互风格契约及标准业务标签"
```

### 5.2 统一原子节点 Schema（`YAML Frontmatter + Markdown`）

所有逻辑层的节点共用同一套顶层契约，**彻底不写入代码目录路径**，仅通过 `tags` 与外部工程解耦：

```yaml
id: "NODE-001"
layer: "business-baseline"          # 对应 layers.config.yaml 中的 layer.id
title: "资金订单与开票主体一致性基线"
level: "INVARIANT"                  # 层内分级，如 HIGH_ADVICE / GUIDANCE / INVARIANT / STYLE
status: "ACTIVE"                    # ACTIVE | DRAFT | DEPRECATED

tags: ["billing", "invoice"]        # 纯业务标签（多仓库通用解耦桥梁，global 表示全局必读）

context_match:                      # 通用上下文过滤标签（为空表示全局适用）
  scope: ["general"]

invariants:                         # 核心规则/不变量列表（Dev Agent 审查重点）
  - "订单收款账户主体必须与开票主体一致"
  - "已正式开票记录不可直接修改金额，须走红冲或退费流程"

alternatives: []                    # 建议替代方案（ADVISORY 层重点）

citation:                           # 依据溯源（require_citation=true 时必填）
  source: ""
  clause: ""
  effective_date: ""

relations:
  depends_on: []
  conflicts_with: []
```

### 5.3 业务代码仓侧标签映射契约（`.logic-index/tag-map.yaml`）
各业务代码仓库（前端/后端/微服务）自行维护一份轻量映射文件（或代码模块注解 `@logic-tags`），实现与知识库的零耦合双向奔赴：

```yaml
# 存放在业务代码仓库根目录，仓库重构改目录时无需改动知识库
mappings:
  - pattern: "src/modules/billing/**"
    tags: ["billing", "invoice"]
  - pattern: "src/workflows/refund/**"
    tags: ["billing", "refund"]
always_include_tags: ["global_style"]
```

---

## 六、 双 Agent 通用工作流

### 6.1 业务/需求指导流（Business Advisor）
1. **加载层策略与上下文**：读取 `layers.config.yaml` 获取 `audience` 包含 `business` 的所有层，并加载当前上下文画像。
2. **清单路由与检索**：调用 `get_index_manifest` 筛选候选节点，再调用 `query_nodes_with_context` 拉取完整卡片与 1 跳依赖节点。
3. **分级输出建议**：
   * 对 `ADVISORY` 层命中项：输出**风险等级 + 强制引用原文（`citation`）+ 折中替代方案**；
   * 对 `BASELINE` 层命中项：提示**功能风格差异、状态边界遗漏及依赖影响面**。
4. **人工裁决与特例留痕**：若业务方基于实际情况决定偏离某条规则，调用 `register_override` 登记豁免原因与范围，流程继续推进。

### 6.2 研发与代码审查流（Dev Guard）
1. **仓内标签提取（第一跳）**：当开发者修改文件或提交 PR 时，读取所在代码仓的 `.logic-index/tag-map.yaml`（或文件内 `@logic-tags` 标记），将变更文件映射为纯业务 `tags`（并附带 `global_style`）。
2. **知识库精准召回（第二跳）**：调用 `lookup_by_tags(tags)`，仅返回开启 `enable_tag_lookup=true` 的逻辑层节点，并自动关联本次需求/上下文对应的有效 `Override` 记录。
3. **逻辑一致性核验**：
   * 逐条比对 `Code Diff` 与节点 `invariants` / 风格契约；
   * 若偏离行为命中有效 `Override`，自动标记为 **`PASS (Overridden)`**；否则输出具体的逻辑缺陷位置与建议补充的测试断言。

### 6.3 异构双模型协同与多设备无状态工作流
支持“**长上下文主脑（如 Gemini）规划审查 + 窄上下文子代理（如 GPT）编码执行**”的跨模型分工，并通过**记忆外置化**支持多电脑无缝切换：
* **结构化任务契约交接（Task Spec）**：主脑完成需求分析与基线检索后，不传长篇散文，而是生成落盘文件（如 `.logic-index/tasks/REQ-xxx.json`），仅包含目标标签/模块范围、必须遵守的不变量列表、有效 `Override` 与验收断言；
* **多设备接力与职责锁定**：所有规范卡片、任务契约与特例记录均随 Git 仓库或远端共享库同步，不依赖单台电脑的本地聊天历史；子代理遇到未定义的规则歧义禁止自行脑补，必须返回 `NEED_CLARIFICATION` 交回主脑结合知识库裁决；代码改动完成后再由主脑对照基线做异构交叉验收。

---

## 七、 初始构建与变动维护机制（Init Miner & Living Sync）

解决知识库“冷启动难”和“随时间腐化”两个核心问题，工程上采用 **“确定性静态程序做 90% 降噪 + 轻量大模型只做 10% 语义翻译 + CI 自动驱动更新”** 的低成本闭环，避免高昂 Token 消耗与人工维护负担。

### 7.1 冷启动初始文档构建（`packages/miner`）

遵循 **“骨架先行（30分钟）→ 核心 20% 逆向批处理生成 DRAFT → 业务域用到哪补哪”** 原则。

#### A. 代码库逆向提取流水线（Code-to-Baseline Miner）
4 个步骤中仅第 2 步调用大模型，其余全部由本地确定性脚本执行（0 Token）：

| 阶段 | 核心技术栈 | 处理逻辑与降本机制 | 是否调用 LLM |
| :--- | :--- | :--- | :--- |
| **Step 1：信号提取与降噪** | **Tree-sitter**（多语言 AST）或 TS/Java 编译器 API | 按模块目录聚类，丢弃 CRUD/DTO/ORM 样板代码，仅抽取 4 类高密度信号：① 状态枚举与流转字典；② 方法开头前置守卫 `if(...) throw` 及错误提示文案；③ 权限装饰器/注解；④ 单测 `describe/it` 业务标题。可将 100KB 源码压至 ~3KB 摘要（压缩率 >90%）。 | **否（0 Token）** |
| **Step 2：业务语义蒸馏** | **轻量大模型**（Flash 级 / 本地模型）+ **JSON Schema 输出** | **按业务域批处理**（1 个模块 = 1 次请求，非逐文件调用），把条件表达式翻译为纯业务描述；结合模块 Signal Hash 缓存，未变更模块跳过不重跑。 | **是（唯一调用点）** |
| **Step 3：去重与风格抽提** | 本地向量相似度 / BM25 + 出现频次统计 | 合并同域冗余规则；当某模式跨 3 个以上模块反复出现时，自动抽提归类为候选全局 `STYLE` 契约。 | **否** |
| **Step 4：净化校验与落盘** | 正则表达式 + AST 动态技术词黑名单 + `gray-matter` | 利用 Step 1 收集的类名、方法名、表名构建黑名单扫描输出文本，拦截残留技术词；为知识卡片打上纯业务 `tags` 并序列化为 `status: DRAFT`，同时可选在目标代码仓生成对应的 `.logic-index/tag-map.yaml` 映射草稿。 | **否（0 Token）** |

#### B. 外部长文档拆卡流水线（Doc-to-Advisory Miner）
1. **结构化切条与预筛（0 Token）**：使用 `PyMuPDF` / `python-docx` + 正则按“章/节/第 X 条”切分，过滤无约束性的总则/附则条款（削减约 40% 文本）。
2. **Batch 批量提取与原文零复述**：每 10~15 条打包发送一次轻量模型，模型仅返回命中条款号、适用标签及折中替代方案；`citation.quote` 由本地代码直接按编号从原条款截取，既省去大量 Output Token 又杜绝法条幻觉。

#### C. 增量 CLI 命令设计
```bash
# 按业务目录逆向生成基线草稿（知识库仅存业务tags，同步在代码仓生成tag-map草稿）
npx logic-index mine:code --dir ./src/modules/billing --tags billing,invoice --layer business-baseline --out ./nodes

# 从外部政策/规范文档拆解生成建议层草稿
npx logic-index mine:doc --file ./policies/regulation.pdf --layer policy-advisory --out ./nodes
```

### 7.2 日常文档变动维护闭环（Living Sync）

不依赖研发或产品“自觉改文档”，而是通过 3 道工程防线将变更融入必经工作流：

1. **PR 漂移检测（Drift Detection）**：在 CI 中监听代码 PR。通过代码仓 `tag-map.yaml` 解析变更文件所属业务 `tags`，仅取本次 **PR Diff 中改动的几行~几十行函数** 与对应 `tags` 命中的基线比对（单次仅消耗数千 Token）。若发现业务规则发生合理演进（而非写错代码），自动在 PR 下附带一条同步更新基线卡片的 Commit/PR 草案，人只需点击确认。
2. **标签一致性静态巡检（Tag Integrity Linter）**：CI 构建时执行 0 成本静态校验：① 检查代码仓 `tag-map.yaml` 中的目录与引用的 `tags` 是否真实存在（既检测重构失效目录，也防止引用未定义的幽灵标签）；② 知识库即使不改，代码仓重构也可独立维护映射。
3. **上游需求与外部文档联动**：
   * 产品通过 Business Advisor Agent 定稿新需求或登记 `Override` 时，同步输出基线变更草案；
   * 外部规范文件记录来源 Hash 与复核周期，版本变更时由 Miner 对新旧文本做 Diff 并标红受影响的卡片。

---

## 八、 开源工程演进路线图

| 阶段 | 核心目标 | 交付物 |
| :--- | :--- | :--- |
| **Phase 1：通用底座、冷启动与 Web 管理台 MVP** | 实现多层配置解析、Tag 倒排与 Manifest/图谱构建、基础 MCP Server、`mine:code` / `mine:doc` 冷启动 CLI，以及 Web 后台管理界面（调整配置、上传文档提取、规则增删改与 `DRAFT` 审核、`Override` 管理） | `@logic-index/core`、`@logic-index/miner`、`@logic-index/mcp-server`、`@logic-index/web` 及 `examples/association-business` 骨架包 |
| **Phase 2：双端工具链与 CI 同步** | 完善 `Override` 持久化管理，提供需求预审 Adapter、PR 逻辑审查与漂移检测 GitHub Action | `adapters/business-advisor`、`adapters/dev-guard`、PR Review & Drift Sync Action |
| **Phase 3：生态与可视化增强** | 提供多层关系图谱交互式可视化、向量存储扩展插件（如 `sqlite-vec` / `pgvector`）及多行业规则包 | 图谱可视化增强、Vector Plugin、多行业 Example Packs |
