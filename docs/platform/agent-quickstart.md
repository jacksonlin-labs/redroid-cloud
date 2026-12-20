# AI Agent 接入速查（形态 A：裸 ADB）

> 状态：**当前即可用**，不依赖任何未交付的功能
> 方案背景：14-AI Agent 接入与 MCP 网关
> 日期：2026-08-29（Asia/Singapore），2026-09-19 改为以「Agent 提示词」为主线

## 0. 推荐做法：控制台开端点，复制「Agent 提示词」

局域网里另一台机器上的 Agent（Claude Code、Codex、Cursor……）**不需要装 redroid
CLI，也不需要平台账号**，本机有 `adb` 就行：

1. 在控制台打开设备，「调试」页点「打开调试端点」；或者在「ADB 连接」列表里点「开启 ADB」。
2. 点「Agent 提示词」，把复制出的内容粘贴给 Agent。提示词里写好了 ADB 地址、Android
   版本、屏幕分辨率与 dpi、**端点在什么时间失效**（带时区的绝对时间），以及常用命令和约束。
3. Agent 先直接 `adb connect` 并用 `shell echo ok` 试连——公钥已登记过的机器直接就能用。
   只有重试后仍是 `unauthorized`，提示词才会让 Agent 把那台机器的 `~/.android/adbkey.pub`
   交给你，你在「ADB 连接 → ADB 公钥」里添加（控制台开着时也会直接弹出确认框）。
   **每台机器只做一次。** 不再用的公钥可以在同一个列表里删除；删除不影响已连着的会话，
   之后该机器再连接会重新要求授权。

端点的有效期：

- 默认按「ADB 连接 → 设置」里的时长到期（默认 8 小时，最长 24 小时），由平台在到期时关闭。
- 在「ADB 连接」列表里点 **「永久」**：没有到期时间，关掉控制台也不会释放设备，直到
  撤销端点或释放设备。只有持有设备的人能设置；再点一次「取消永久」，从那一刻起重新计时。
- 端点开着期间，控制台关掉不会释放设备——Agent 那边不需要任何心跳。

下面第 1–8 节是不经过控制台、用 CLI 自己拿设备的方式，第 9 节是 MCP。
两者都需要 API token，属于**进阶用法**，一般调试用不到。

> 2026-08-31 更新：形态 B 的 stdio MCP 服务已经可用，见第 9 节。本文其余部分描述的
> 形态 A 仍然有效，而且是形态 B 内部使用的同一条数据面。

**云手机今天就能给 AI Agent 用**。`redroid connect`
之后，实例就是操作者本机 `adb devices` 里的一台普通网络设备，任何会说 ADB 的工具
——包括社区那些 Android MCP server、scrcpy、appium、Android Studio——都能直接用。

本文只讲这条路。

## 1. 前置：拿一个 API token

平台「其他 → API Token」（/account/api-tokens）创建，scope 至少包含：

```
control:session:open
control:remote-adb:create
```

token 只在创建时显示一次。**不要写进仓库、不要贴进 Agent 的提示词**——用环境变量或
本机配置文件传递。

## 2. 装 CLI

```bash
pnpm --filter @redroid/cli build
```

产物是 `apps/cli/dist/main.js`，`package.json` 已声明 `bin.redroid`。没有全局安装
时直接 `node apps/cli/dist/main.js <命令>` 也一样。

`adb` 不在 PATH 时用 `REDROID_ADB=/路径/adb` 指定；CLI 也会自动去
`~/Library/Android/sdk/platform-tools/adb` 一类常见位置找。

## 3. 三步接上设备

```bash
redroid login --url https://<服务器地址> --token "$REDROID_TOKEN" --insecure
```

```bash
redroid list
```

```bash
redroid connect <实例ID或显示名>
```

`connect` 做了三件事：取控制会话（已有就复用，不跟控制台抢设备）、开远程 ADB 端口、
执行 `adb connect`。输出里带端口的到期时间（默认 8 小时）。

用完释放：

```bash
redroid release <实例ID或显示名>
```

`--insecure` 只用于自签证书的局域网环境。

## 4. 连上之后，Agent 能做什么

设备在 `adb devices` 里显示为 `<host>:<port>`。**本机可能同时连着多台，所有命令都
带 `-s`**：

```bash
adb devices
```

| 需求 | 命令 |
| ---- | ---- |
| 截图到本地 | `adb -s $DEV exec-out screencap -p > shot.png` |
| UI 层级 | `adb -s $DEV exec-out uiautomator dump /dev/tty` |
| 点击 / 滑动 | `adb -s $DEV shell input tap 540 1200` / `input swipe 540 1600 540 600 300` |
| 输入文本 | `adb -s $DEV shell input text 'hello'` |
| 按键 | `adb -s $DEV shell input keyevent KEYCODE_BACK` |
| 安装 APK | `adb -s $DEV install -r app.apk` |
| 启动应用 | `adb -s $DEV shell monkey -p <包名> -c android.intent.category.LAUNCHER 1` |
| 日志 | `adb -s $DEV logcat -d -t 200` |
| 崩溃日志 | `adb -s $DEV logcat -d -b crash` |
| 文件上传 / 下载 | `adb -s $DEV push a.txt /sdcard/` / `pull /sdcard/a.txt` |
| 录屏 | `adb -s $DEV shell screenrecord --time-limit 10 /sdcard/r.mp4` |
| 设备信息 | `adb -s $DEV shell getprop ro.product.model` |

## 5. 配社区 Android MCP server

调研过的几个（`minhalvp/android-mcp-server`、`CursorTouch/Android-MCP`、`adb-mcp`、
DroidRun）工具集高度一致：截图、UI 层级、tap/swipe/type、应用生命周期、logcat、shell。
它们的共同前提是**本机 `adb` 能看到一台设备**——`redroid connect` 之后这个前提就成立了。

配置照各自 README 走即可。多台设备时注意它们大多需要显式指定 serial，否则会挑到
本机的其它设备。

**这些工具没有租约概念**：它们不会帮你 `redroid release`。用完自己释放，或等
8 小时到期。

## 6. 只有 Bash 工具的 Agent

Claude Code、Codex 一类能跑命令的 Agent 不需要任何额外组件，把下面这段放进项目的
`CLAUDE.md` / `AGENTS.md` 即可：

```markdown
## 云手机

- 取设备：`redroid list`，然后 `redroid connect <名称>`，输出里的 `host:port` 就是 $DEV
- 截图：`adb -s $DEV exec-out screencap -p > /tmp/shot.png`，然后读这个文件
- 所有 adb 命令必须带 `-s $DEV`，本机可能连着多台
- 用完执行 `redroid release <名称>`
```

## 7. 注意事项

- **端口到期即断**。默认 8 小时（系统设置 `control.adb-lease`，由平台在到期时关闭；
  `STF_CONNECT_EXPIRY_MS` 只是远在其后的兜底），到期后 `adb` 侧表现为设备 offline，
  重新 `redroid connect` 即可。
- **端口生命周期挂在控制会话上**，不是挂在 TCP 连接上。关掉终端不会释放；反过来，
  控制会话被强制释放时端口必然关闭（STF 上游 `group.on('leave', plugin.stop)`）。
- **不要并发跑破坏性命令**。`adb install` / `uninstall` / `pm clear` 没有互斥保护。
- **一切都进审计**。`audit_events` 里能查到会话与端口的开关记录。
- **`7400-7499` 是远程 ADB 端口段**（Bridge 中继，`bridge.env` 的 `REDROID_BRIDGE_REMOTE_ADB_PORTS`，共 100 个端口），
  不要加进任何 netfilter 拦截列表；客户端所在网段要写进 Bridge 单元的 drop-in（`scripts/install/host-dropins.sh`）。

## 8. 这条路的边界

形态 A 给的是"一台设备"，不是"一个平台"。它**没有**：多租户下的自动租约回收、
按 scope 收窄的工具集、单次工具调用粒度的审计、截图与日志的体积控制。

前三件里的两件已由第 9 节的 MCP 服务补上（租约回收、scope 收窄、体积控制）；
单次工具调用粒度的审计仍未实现，见 14 章。

## 9. 形态 B：`redroid mcp`（stdio）

```bash
pnpm --filter @redroid/cli build
```

登录一次之后（同第 1–3 节），把它注册给支持 MCP 的客户端。Claude Code：

```bash
claude mcp add redroid -- redroid mcp
```

通用 JSON 形式（Codex / Cursor / Antigravity 等，配置文件位置以各自文档为准）：

```json
{
  "mcpServers": {
    "redroid": { "command": "redroid", "args": ["mcp"] }
  }
}
```

配置里**不放凭据**——它读 `redroid login` 写下的 0600 本地会话。

它比形态 A 多给的东西：

- **工具集按凭据收窄**。只读 token 换出的会话在 `tools/list` 里根本看不到
  `shell`、`read_logcat` 这些写/读工具，而不是调用时才被拒。
- **租约会自己回收**。进程退出（含 Ctrl-C）释放它开过的每一个租约；Agent 崩了也
  不会把设备占住。
- **截图不会撑爆上下文**。默认缩到长边 1024，并同时返回设备真实像素尺寸——
  **点击坐标必须按真实尺寸算**。
- **`ui_dump` 比截图省得多**，只回可交互节点和带文字的节点，直接给出中心坐标。
  游戏和自绘 UI 解析不出节点时它会明说，让 Agent 改用截图。
- **日志和命令输出有上限**，超出时保留尾部并标注省略了多少行，不静默截断。

当前 22 个工具，按凭据显示：

- 租约：`list_devices`、`lease_device`、`release_device`、`adb_endpoint`
- 观察：`screenshot`、`ui_dump`、`shell`、`read_logcat`、`list_apps`、`device_info`
- 操作：`tap`、`swipe`、`input_text`、`press_key`、`launch_app`、`stop_app`、
  `install_app`、`push_file`、`pull_file`
- 破坏性：`uninstall_app`、`reboot_device`——各自需要独立权限，缺少时根本不出现

两个使用要点：

- **点击坐标按设备真实尺寸算**，不是 `screenshot` 返回的图片尺寸。拿不准就先
  `ui_dump`，它直接给出可用的中心坐标（真机实测：25 个节点剪到 9 个可用的）。
- **输入前先确认焦点在目标输入框上**。`input_text` 的转义是正确的（空格和百分号
  都验过），但焦点不对就会输到别处。

### 远程 HTTP 入口

不想在本机装东西时，平台自己也提供 MCP：

```bash
claude mcp add --transport http redroid https://<平台地址>/mcp --header "Authorization: Bearer <会话 token>"
```

会话 token 来自 `redroid login` 写下的配置，或
`POST /api/v1/auth/api-token-session`。**它有绝对过期时间，到期要换。**

这个入口经 STF bridge 驱动设备，20 个工具里有 19 个可用。**做不到的是截图和文件
传输**（`screenshot`、`push_file`、`pull_file`、`install_app`）——它们要搬的字节超过
控制通道的单条消息上限。这四个在列表里根本不出现；需要时用 `adb_endpoint` 拿
`host:port` 按第 4 节自己跑 adb，或改用本地 stdio 形态。

两个只有它有的好处：

- **每次工具调用都进平台审计**（`agent.tool.<名字>`），stdio 形态做不到；
- **有剪贴板**（`get_clipboard` / `set_clipboard`）。stdio 形态没有——reDroid 上
  `cmd clipboard` 返回「No shell command implementation」且退出码为 0，做成工具就会
  报告成功却什么都没写。桥有可用实现，所以只有这条传输提供它们。

关于剪贴板：本地 stdio 形态没有这两个工具，原因见上——不是遗漏，是那条路上做不到。
