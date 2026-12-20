# AGENTS.md

Redroid Cloud：开源、可私有化部署的多用户云手机平台（Web 控制台 + Platform API + 设备通道 Bridge
+ Go Controller + 移动端 App + reDroid 部署基线）。本文件写给贡献者和 AI 编程助手：仓库地图、命令、
不能破坏的架构约束和最容易犯的错。

## 仓库地图

| 目录 | 内容 |
| --- | --- |
| `apps/web` | React + shadcn/ui 控制台（管理后台与远程工作台） |
| `apps/platform-api` | Node 22 / TypeScript：认证 RBAC、审计、Controller 代理、自动化、MCP HTTP（`/mcp`）、数据库迁移 |
| `apps/redroid-bridge` | Node 22，设备数据面：控制 WS（40+ 命令）、scrcpy 画面与输入、远程 ADB 中继、内容与上传通道，全部经 5038 adb server |
| `apps/cli` | `redroid` 命令行，含 `redroid mcp`（stdio MCP server） |
| `apps/vision-worker`、`apps/ocr-backend` | 图像匹配与 OCR（Python） |
| `packages/shared` | 权限码、zod 契约 |
| `packages/mcp-tools` | MCP 工具实现（两种传输共用） |
| `packages/device-port` | `DevicePort` 抽象与命令行参数校验（`inputTextCommand`、`shellQuote` 等），mcp-tools 与 bridge 共用 |
| `packages/redroid-contract` | bridge 内部接口与控制协议的 zod 契约 |
| `packages/ui-automation` | 选择器、UI 树解析等自动化原语 |
| `packages/controller-client` | 由 `api/openapi.yaml` 生成的 Controller 客户端 |
| `cmd/`、`internal/` | Go Controller：实例生命周期、XFS quota、镜像构建、代理路由 |
| `services/stream-gateway` | 移动端串流网关（Go，WebRTC，独立 go.mod） |
| `mobile/` | 手机 App（Flutter，Android / iOS） |
| `protocol/` | rc-input 输入协议与 scrcpy 协议夹具 |
| `sdk/python` | Python SDK |
| `third_party/` | 云手机身份镜像层（reDroid）、scrcpy-server |
| `deployment/`、`scripts/install`、`scripts/release` | systemd 单元、配置模板、首装脚本、打包发布与回滚 |

## 命令

```bash
pnpm install
pnpm run check:platform   # 边界 + lint/typecheck/test（Node 22）
pnpm run check:bridge     # bridge 与 redroid-contract（Node 22）
pnpm run test
pnpm run format           # prettier（docs/ 不在范围）
pnpm run openapi:controller   # 改了 api/openapi.yaml 之后必跑，生成物要提交
make test                 # Go Controller
(cd services/stream-gateway && go test ./...)
(cd mobile && ./tool/check.sh)
```

Node 22，pnpm 10，Go 1.26，Flutter 3.47 / Dart 3.13。

## 架构不变量

1. **设备只有一条数据面：ADB。** 经 `DevicePort`（`packages/device-port/src/ports.ts`）
   或既有 bridge 命令触达，全部走 5038 adb server（`redroid-cloud-adb.service`）。platform-api 不 spawn `adb`、
   不连 5038；设备侧不装 APK、不留常驻进程（scrcpy-server 随会话启停）。
2. **bridge 才拥有服务端 ADB**，且只认 Controller 发布的 `127.0.0.1:<port>`。
3. **`packages/` 不得依赖 `apps/`**，新包要登记进 `scripts/check-workspace-boundaries.mjs`。
4. **权限在工具 / 接口列表层过滤**，不是调用时才报错；破坏性操作单独权限码。
5. **每次设备操作都进审计**，actor 必须是真实发起人，`system` 只能出现在 executor。
6. **自动化让位于人**：控制权互斥复用同一把锁，人取得控制时自动化暂停。

## 最容易犯的错

1. **退出码 0 不等于成功。** reDroid 上 `cmd clipboard` 返回「No shell command
   implementation」且退出码 0；`uiautomator dump` 在 root 下静默返回空。验证必须走
   `adb -P 5038 -s <serial> exec-out`（uid 2000）而不是 `docker exec`（root），两者行为不同且都不报错。
2. **`adb shell input text` 的空格是终止符**，整句话会静默只输入第一个词。
   用 `packages/device-port/src/input.ts` 的 `inputTextCommand()`（mcp-tools 原样转出），不要自己拼。
3. **已发布的数据库迁移不能改**（就绪检查会比对迁移哈希）。新表写新迁移，并同时写 `rollback/`。
4. **新权限码要三处齐全**：`packages/shared/src/permissions.ts` 目录树、i18n 名称、迁移。
   漏 i18n 会在控制台显示裸权限码。
5. **不要吞异常**，不要 `@ts-ignore` / `as any` 绕类型，不要用引号兜底代替参数校验
   （包名、路径、按键名在拼进命令行**之前**校验并拒绝）。

## 历史名称

设备数据面早期基于 DeviceFarmer/STF，现已完全自研替换。为了兼容已有数据和已安装的 App，
以下对外名字**保留不改**：审计动作 `stf.*`、特性开关 `stf.*`、错误码 `STF_*`、实例池 DTO 的 `stf` 对象，
以及 TypeScript 里的 `Stf*` 标识符。新代码不得引入对 STF 的依赖。

## 手机 App

- `badCertificateCallback` 只能出现在 `mobile/lib/core/tls/bootstrap_pin.dart`，只做 host / port / SHA-256 比较；
  禁止 `http://` 与 `NSAllowsArbitraryLoads`。
- 字符串进 `app_zh.arb` + `app_en.arb`；颜色字面量只在 `core/theme/`；不引入第三方统计、崩溃或推送 SDK。
- 构建：`mobile/tool/build-apk.sh`（为某一套部署内置 CA）或 `--public`（通用版，扫码配对）；iOS 见 `mobile/tool/ios-release.sh`。

## 提交约定

- 从 `main` 切分支，一个 PR 只做一件事；PR 描述贴验收命令的真实输出。
- 涉及设备行为的改动要在真实 reDroid 云手机上验证，单元测试通过不代表设备上能用。
- 同一个错误连续 3 次没修好就停下来说明情况，不要删测试、skip、降版本或改松断言来绕。
