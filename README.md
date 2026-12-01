# Logic Index Engine

> 通用多层业务逻辑索引与 Agent 指导引擎（Domain-Agnostic Multi-Layer Business Logic Index & Agent Guidance Engine）。

将纯业务规范（政策法规、平台基线、交互契约）与底层代码实现彻底解耦，通过统一业务标签（`tags`）、多层优先级调度、关系图谱、严格上下文画像过滤与特例留痕（`Override`），同时服务**业务需求设计**与**研发代码审查**两类 Agent。

详细架构与数据契约见 [docs/DESIGN.md](./docs/DESIGN.md)。

## 目录结构（Phase 1）

- `packages/core` (`@logic-index/core`): 层配置解析、YAML+MD 卡片加载、Schema Linter、SQLite 索引/图谱与混合检索引擎
- `packages/mcp-server` (`@logic-index/mcp-server`): 标准 MCP Server，暴露 `list_layers`、`get_index_manifest`、`query_nodes_with_context`、`lookup_by_tags`、`register_override`
- `packages/miner` (`@logic-index/miner`): 冷启动逆向提取 CLI（`mine:code` / `mine:doc` / `lint` / `build`）
- `packages/web` (`@logic-index/web`): Web 后台管理界面（层与模型配置、文档上传触发提取、规则卡编辑与 `DRAFT` 审核、`Override` 管理）
- `examples/association-business`: 双层规则包最小骨架示例
- `overrides`: Git 可审计的特例裁决存储目录

## 快速开始

```bash
pnpm install
pnpm build
pnpm test
```
