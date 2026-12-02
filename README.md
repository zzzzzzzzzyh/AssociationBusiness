# LogicIndexEngine

维护可审核、可追溯的业务规则，通过 MCP 向需求分析、代码审查等外部 Agent 提供业务上下文。详见 [设计书](./docs/DESIGN.md)。

## 快速开始

需要 Node.js 22.12 或更新版本和 pnpm。

```bash
pnpm install
pnpm build
pnpm test
```

启动 Web 管理台并打开 http://127.0.0.1:3721。

```bash
node packages/web/dist/cli.js --root examples/LogicIndexEngine
```

将下列命令配置为 Agent 的 stdio MCP 服务。Agent 客户端从其他目录启动时，改用脚本和规则包的绝对路径。

```bash
node packages/mcp-server/dist/cli.js --root examples/LogicIndexEngine
```

Web 和 MCP 必须指向同一个规则包，默认共用规则包内的 `.logic-index/index.sqlite`。自定义 `--db` 时，两端使用同一个路径。Web 显示发布或停用成功后，运行中的 MCP 在下一次请求即可读到更新。直接编辑 YAML/Markdown 后，在 Web 管理台重建索引，或运行：

```bash
node packages/miner/dist/cli.js build --root examples/LogicIndexEngine
```

## 规则维护

- Web 文档提取和 CLI Miner 默认生成待审卡片。逻辑层配置 `require_review: false` 时，校验通过的 Miner 规则自动发布。
- 已生效规则的待审修订保存在 `drafts/<layer>/<id>.md`，当前发布版保留在 `nodes/`，直到修订审核发布。
- Agent 使用 `list_layers`、`get_manifest`、`search_rules`、`get_rules` 读取已生效规则。启用规则包顶层的 `allow_draft_write: true` 后，Agent 可用 `propose_rule` 提议待审草稿。

示例规则包位于 [examples/LogicIndexEngine](./examples/LogicIndexEngine)。CLI 提取参数见 [Miner 文档](./packages/miner/README.md)。
