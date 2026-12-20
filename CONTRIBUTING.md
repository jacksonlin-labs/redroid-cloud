# 参与贡献

感谢你愿意改进 Redroid Cloud！Issue、文档修正、Bug 修复和新功能都欢迎。

## 开始之前

- **提问与讨论**：先搜一下已有 Issue；部署问题请附上 `INSTALL.md` 对应步骤的「检查」命令输出。
- **较大的改动**（新功能、接口变更、新依赖）请先开 Issue 讨论方案，避免白做。
- **安全问题**不要公开提 Issue，见 [SECURITY.md](SECURITY.md)。

## 开发环境

Node.js 22、pnpm 10、Go 1.26、Flutter 3.47（Dart 3.13）、Python 3。

```bash
pnpm install
pnpm run check:platform   # Web、平台服务与公共包：边界 / lint / 类型检查 / 测试
pnpm run check:bridge     # 设备通道
make test                 # 实例管理（Go Controller）
(cd services/stream-gateway && go test ./...)
(cd mobile && ./tool/check.sh)   # 手机 App：flutter analyze + flutter test
```

改了 `api/openapi.yaml` 之后必须运行 `pnpm run openapi:controller`，并提交生成物。
提交前运行 `pnpm run format`（`docs/` 不在格式化范围内）。

架构约束、容易踩的坑和代码约定见 [AGENTS.md](AGENTS.md)，它同样适用于人和 AI 编程助手。

## 提交 Pull Request

1. Fork 仓库，从 `main` 切出分支，一个 PR 只做一件事。
2. 补上测试；涉及设备行为的改动，请在真实的 reDroid 云手机上验证，并在 PR 描述里贴出验证命令和真实输出
   （单元测试通过不代表设备上能用，见 AGENTS.md「最容易犯的错」）。
3. 确认 CI 通过。
4. 改动用户可见的行为时，同步更新 `README.md`、`INSTALL.md` 或 `docs/` 中对应的文档。

提交的代码以 [Apache License 2.0](LICENSE) 授权。

## 仓库是怎么维护的

本仓库的 `main` 会收到维护者从内部开发仓库定期同步的提交（提交信息以 `Redroid Cloud <版本>` 或
`Sync from development` 开头）。社区 PR 照常在这里评审、合并；合并后的改动会先回流到内部仓库，
再随下一次同步一起发布，不会被覆盖。
