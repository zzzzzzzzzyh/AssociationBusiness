# LogicIndexEngine

集中维护可审核、可追溯的业务规则。团队在 Web 管理台导入、编辑和发布规则，Agent 通过 MCP 查询已发布规则，也能提交待审建议。

![LogicIndexEngine 架构图](docs/assets/architecture.svg)

## 快速开始

需要 Node.js 22.12 或更新版本和 pnpm。在项目根目录执行：

```bash
pnpm install
pnpm build
node packages/web/dist/cli.js --root examples/LogicIndexEngine
```

打开 [Web 管理台](http://127.0.0.1:3721/)。可以先上传一份文档，在「文档提取」查看任务，完成后打开规则审核。新规则库默认从空库开始。

Agent 可连接同一服务的 Streamable HTTP MCP 端点 `http://127.0.0.1:3721/mcp`。连接后调用 `list_layers` 确认规则库已接通。管理台「模型配置」页也提供可复制的接入示例。

模块设计、审核规则、检索与部署说明见 [设计书](docs/DESIGN.md)。命令行用法见 [Miner 文档](packages/miner/README.md)。
