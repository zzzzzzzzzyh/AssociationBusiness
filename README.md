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

Web 服务同时提供 Streamable HTTP MCP。管理台是 `/`，MCP 是同一地址下的 `/mcp`。在客户端添加：

```json
{
  "mcpServers": {
    "logic-index": {
      "type": "http",
      "url": "http://127.0.0.1:3721/mcp"
    }
  }
}
```

Web 默认只监听本机。可用 `--port` 调整端口。需要远程接入时，建议保持 Web 监听本机，通过 HTTPS 反向代理仅发布 `/mcp`，并设置 `LOGIC_INDEX_MCP_TOKEN`。客户端发送 `Authorization: Bearer <token>`。Web 监听非回环地址时，`/mcp` 需要配置令牌才能使用。

只支持 stdio 的客户端仍可使用下列命令。客户端从其他目录启动时，用脚本和规则包的绝对路径。

```bash
node packages/mcp-server/dist/cli.js --root examples/LogicIndexEngine
```

Web 上的 MCP 直接使用管理台的规则库。单独运行 MCP 时，`--root` 和可选的 `--db` 与 Web 保持一致。SQLite 保存规则、待审修订和层配置，同时提供索引。Web 返回发布或停用成功后，运行中的 MCP 下一次查询即可看到更新。需要重建索引时，从现有 SQLite 规则重建：

```bash
node packages/miner/dist/cli.js build --root examples/LogicIndexEngine
```

## 规则维护

- Web 文档提取和 CLI Miner 默认生成待审卡片。逻辑层配置 `require_review: false` 时，校验通过的 Miner 规则自动发布。
- 待审修订与当前发布版分别保存在数据库里，直到修订审核发布。
- Agent 使用 `list_layers`、`get_manifest`、`search_rules`、`get_rules` 读取已生效规则。Agent 可直接调用 `propose_rule` 提交规则，提交后进入 Web 待审队列。

## 导入与导出

在 Web 的「规则导入与导出」页面上传结构化 Markdown 或 ZIP、下载整个规则包。在规则详情中可以下载单条 Markdown。结构化导入保留规则 ID，并采用目标层的审核策略。命令行也支持相同格式：

```bash
node packages/miner/dist/cli.js rules:import --root examples/LogicIndexEngine --file examples/LogicIndexEngine/nodes/business-baseline/NODE-001.md
node packages/miner/dist/cli.js rules:export --root examples/LogicIndexEngine --out rules.zip
node packages/miner/dist/cli.js rules:export --root examples/LogicIndexEngine --id NODE-001 --out NODE-001.md
node packages/miner/dist/cli.js rules:import --root ./new-workspace --file rules.zip
```

新数据库只创建默认的 `business-baseline` 层，规则列表从空开始。示例 Markdown 可用上面的命令显式导入，导入其他逻辑层的 Markdown 前先在 Web 中配置对应层。导入 ZIP 可以同时添加缺失的层。需要保留当前审核状态和待审修订时，备份并恢复 SQLite；上传原件和模型配置另行备份。

示例规则包位于 [examples/LogicIndexEngine](./examples/LogicIndexEngine)。CLI 提取参数见 [Miner 文档](./packages/miner/README.md)。
