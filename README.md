# Redroid Cloud

**开源、可私有化部署的云手机平台。** 在一台 Linux 服务器上批量运行 Android 云手机，
团队成员用浏览器或手机 App 就能远程使用；还能用脚本、API 和 AI Agent 自动操作它们。

[产品主页与演示视频](https://jacksonlin-labs.github.io/redroid-cloud/) ·
[下载 Android App](https://github.com/jacksonlin-labs/redroid-cloud/releases/latest) ·
[安装部署](INSTALL.md) · [参与贡献](CONTRIBUTING.md)

![云手机远程工作台：左侧是实时画面，右侧是设备控制、应用管理和截图等工具](docs/assets/screenshots/web-remote-workspace.png)

<p align="center"><sub>云手机远程工作台：在浏览器里实时操作 Android，旁边就是控制、应用、文件、Shell、调试等工具</sub></p>

---

## 它解决什么问题

- **设备不够用**：测试、运营、研发都要用 Android 设备，实体机贵、难管理、没法多人共享。
  Redroid Cloud 让一台服务器同时运行多台 Android 12–16 云手机，谁需要谁打开。
- **多人抢设备**：内置账号、角色权限、分组和预约，同一台设备同时只有一个人在控制，用完释放给别人。
- **云手机"不像真机"**：每台云手机可以设定真实机型、指纹和设备标识，可选装 Google Play，
  可选 GPU 硬件渲染；每台设备还能走独立的网络出口。
- **重复操作靠人点**：录制或编写脚本、批量下发到多台设备、定时执行；或者直接用一句话告诉内置 AI Agent 要做什么。
- **外部工具要接设备**：通过远程 ADB、REST API、命令行、Python SDK 和 MCP（让 Claude 等 AI 直接操作手机）接入，权限和审计统一。
- **数据要留在自己手里**：全部部署在自己的服务器和内网里，不依赖任何外部云服务。

## 功能一览

### 在浏览器里用云手机

打开网页、点一下「连接」，就进入**远程工作台**（见页首截图），这是使用云手机的主界面：

- **左侧：实时画面**。鼠标触控、物理键盘输入、Ctrl+V 粘贴到设备，可旋转、全屏、切换布局。
- **右侧：工具台**。设备控制（返回、主页、多任务、电源、音量、媒体键等）、应用管理（上传 APK、批量安装、启动、停止、卸载）、
  截图、打开网址、剪贴板同步，以及 Shell 终端、文件浏览、调试、账号与设置等标签页。
- **底部：事件与日志**。操作事件与错误、Logcat 实时日志、设备信息。
- **顶部**：一键录制操作并存为自动化脚本；用完点「结束使用」释放设备，给其他人用。

### 在手机 App 里用云手机

Android 和 iOS 原生 App。在网页后台点「在手机上使用」，用 App 扫码即可连接。
App 里能看画面、听声音、用手指和本机输入法操作，画质自动调节；还能装应用、传文件、
运行脚本和 Agent 任务，管理员可以查看授权用量、服务器容量与活跃会话。

| 设备列表 | 控制云手机 | 工具面板 | 设备详情 | 管理概览 |
| --- | --- | --- | --- | --- |
| ![设备列表](docs/assets/screenshots/app-devices.png) | ![控制云手机](docs/assets/screenshots/app-control.png) | ![工具面板](docs/assets/screenshots/app-tools.png) | ![设备详情](docs/assets/screenshots/app-device-detail.png) | ![管理概览](docs/assets/screenshots/app-admin.png) |

### 统一管理所有云手机

- **云手机管理**：一张表看清每台设备的状态、谁在用、分组与预约，一键连接或结束使用。
- **创建与调整**：选择 Android 版本、机型和硬件规格即可创建云手机；创建后还能在线调整 CPU、内存、存储、分辨率和 GPU。
- **镜像管理**：在后台下载 Android 镜像，一键构建带机型指纹或带 Google Play 的镜像。
- **分组与预约**：按项目分组、排期和预约，冲突自动提示。
- **ADB 连接**：给任意云手机开一个远程 ADB 端口，在自己电脑上 `adb connect` 就能用 Android Studio、scrcpy 等工具调试。

| 云手机管理 | Android 设备 |
| --- | --- |
| ![云手机管理](docs/assets/screenshots/web-device-pool.png) | ![Android 设备](docs/assets/screenshots/web-instances.png) |
| **镜像管理** | **设备参数（机型）** |
| ![镜像管理](docs/assets/screenshots/web-images.png) | ![设备参数](docs/assets/screenshots/web-device-profiles.png) |

### 自动化与 AI Agent

- **脚本**：在远程工作台里边操作边录制，或用声明式脚本编写；支持按文字、控件 ID 定位元素，也支持图像匹配和 OCR 文字识别。
- **批量与定时**：一个脚本同时跑在多台设备上，逐台给出结果，只重跑失败的；支持定时执行和「新设备就绪后自动执行」。
- **内置 AI Agent**：用自然语言描述任务（比如「打开设置，把语言改成英文」），Agent 自己操作手机完成；
  成功的过程可以一键保存为脚本，以后重放不再消耗模型额度。需要人介入时随时接管。
- **接入外部 AI**：通过 MCP 让 Claude、Cursor 等 AI 工具直接租用并操作云手机。

### 安全与管理

- 账号、角色和权限精确到每个菜单和按钮，危险操作需要单独授权。
- 每一次设备操作都记录是谁做的；登录日志、变更记录可查。
- App 支持应用锁、水印、防截屏和录屏遮挡；App 更新包由你自己的服务器分发。

---

## 架构

```mermaid
flowchart LR
    subgraph 使用方
        B["浏览器"]
        A["手机 App<br/>Android / iOS"]
        D["开发者工具<br/>adb · API · SDK · MCP"]
    end
    subgraph 服务器["你的 Linux 服务器"]
        G["HTTPS 网关"]
        P["平台服务<br/>账号权限 · 设备占用 · 自动化 · AI Agent"]
        BR["设备通道<br/>画面 · 输入 · 文件 · 远程 ADB"]
        S["串流网关<br/>手机 App 实时画面"]
        C["实例管理<br/>创建 · 调整 · 销毁"]
        DB[("PostgreSQL")]
        subgraph 云手机["Android 云手机（Docker 容器）"]
            R1["Android 12–16"]
        end
    end
    B & A & D --> G
    G --> P & BR & S
    P --> DB
    P --> C
    S --> BR
    BR -->|ADB| 云手机
    C -->|Docker| 云手机
```

| 组成部分 | 作用 | 技术 |
| --- | --- | --- |
| Web 控制台 | 管理后台与远程工作台 | React 19、shadcn/ui、Tailwind CSS |
| 平台服务 | 账号、权限、审计、设备占用、分组预约、自动化、AI Agent、MCP | Node.js 22、Hono、PostgreSQL |
| 设备通道 | 所有设备操作的唯一出入口：画面与输入（scrcpy）、ADB 命令、文件、远程 ADB | Node.js 22 |
| 串流网关 | 把云手机画面和声音转成 WebRTC 推给手机 App | Go、pion/webrtc |
| 实例管理（Controller） | 云手机的创建、调整、销毁，磁盘配额，镜像，机型与网络 | Go、SQLite、Docker |
| 视觉与 OCR | 自动化里的图像匹配和文字识别 | Python、OpenCV、RapidOCR |
| 手机 App | Android / iOS 客户端 | Flutter |
| 云手机 | 基于 [reDroid](https://github.com/remote-android/redroid-doc) 的 Android 容器 | Docker |

设计要点：

- **一条设备通道**：网页、App、脚本、AI 对设备的所有操作都经过同一个设备通道和同一套权限，云手机里不需要安装任何 App。
- **一把锁**：同一台云手机同时只能被一个人或一个任务控制；人接手时自动化会自动暂停。
- **只开放必要端口**：对外只有 HTTPS（443）、App 串流（UDP 40000）和按需打开的远程 ADB 端口（7400–7499），其余都只在服务器本机。

更详细的设计见 [总体技术架构](docs/platform/01-总体技术架构.md)。

---

## 快速开始

### 1. 部署

需要一台 **Ubuntu 24.04 x86_64** 服务器（物理机，或可运行 Docker 的完整虚拟机，建议 8 核 16 GB 以上，首次安装需要能访问外网），
以及一台用来构建的开发机（macOS 或 Linux，装有 Node.js 22、Go、Docker）。
Android 12–15 用系统自带内核即可，Android 16 需要定制内核。详细要求见 [INSTALL.md · 准备工作](INSTALL.md#准备工作)。

**让 AI 帮你部署（推荐）**：把仓库克隆到本地，打开 Claude Code、Codex 等 AI 编程助手，发送：

```text
请阅读本仓库的 INSTALL.md，在服务器 <服务器地址>（已配置 SSH 免密登录，登录用户有 sudo 权限）上
从零部署 Redroid Cloud，并创建第一台云手机。每一步按文档里的检查命令确认通过再继续；
需要我决定的事（访问地址、局域网网段、数据盘、是否启用可选组件）先问我。
```

**手动部署**：按 [INSTALL.md](INSTALL.md) 一步一步执行，每一步都附有检查命令。

### 2. 第一次使用

1. 浏览器打开 `https://<服务器地址>/`，用部署时生成的管理员账号登录，登录后修改密码。
2. **镜像实例 → Redroid 镜像**：下载并导入一个 Android 镜像，状态设为「已批准」（也可以构建带机型指纹或 Google Play 的镜像）。
3. **镜像实例 → Android 设备 → 新建**：选择镜像、硬件配置和网络出口，等待状态变为运行中。
4. **云手机 → 云手机管理**：选中设备，点「连接」进入远程工作台。
5. **系统管理 → 用户管理 / 角色权限**：给团队成员开账号、分配权限。

### 3. 用手机连接

在后台左下角点头像 →「在手机上使用」，用 App 扫描二维码并登录。
Android 安装包可以随平台一起部署，用户在后台扫码即可下载；也可以直接从
[GitHub Releases](https://github.com/jacksonlin-labs/redroid-cloud/releases/latest) 下载通用版 APK（扫码配对任意服务器）。
iOS 需要用自己的 Apple 开发者账号签名分发（`mobile/tool/ios-release.sh`）。
见 [移动端交付手册](docs/mobile/commercial/交付手册-移动端.md)。

### 4. 开发者接入

| 方式 | 用法 |
| --- | --- |
| 远程 ADB | **云手机 → ADB 连接**：登记本机 ADB 公钥、为设备打开端口，然后 `adb connect <服务器地址>:<端口>` |
| REST API | 左下角头像菜单 → **API Token** 创建令牌，接口见 [API 与实时控制协议](docs/platform/06-API与实时控制协议.md) |
| 命令行 / MCP | `redroid` 命令行与 MCP 服务（stdio，或 HTTP `/mcp`），见 [AI Agent 接入速查](docs/platform/agent-quickstart.md) |
| Python SDK | `pip install -e sdk/python`，见 [SDK 说明](sdk/python/README.md) |

---

## 授权说明

平台内置离线授权（License）机制，用于私有化交付时控制规模。**不导入授权文件时，除品牌定制外的功能都可用**，
上限为 5 台云手机、3 台手机 App 设备；需要更大规模时在 **系统管理 → 授权** 导入授权文件。
授权文件由签发方私钥签名（私钥不在仓库中）；自行签发需生成自己的密钥对、替换平台内置公钥后重新构建，
工具见 [`scripts/license/`](scripts/license/)。

---

## 运维

- **升级与回滚**：在开发机构建新版本 → 上传 → 备份 → 发布；有问题时一条命令切回上一版本。见 [INSTALL.md · 升级与回滚](INSTALL.md#升级与回滚)。
- **日常运维**：健康检查、日志、备份恢复、常见问题，见 [INSTALL.md · 日常运维](INSTALL.md#日常运维)。
- **数据库备份与恢复**：[PostgreSQL 备份与恢复](docs/platform/postgresql-backup-restore.md)。

---

## 参与开发

环境：Node.js 22、pnpm 10、Go 1.26、Flutter（Dart 3.13）、Python 3。

```bash
pnpm install
pnpm run check:platform   # Web、平台服务与公共包：lint / 类型检查 / 测试
pnpm run check:bridge     # 设备通道
make test                 # 实例管理（Go）
```

| 目录 | 内容 |
| --- | --- |
| `apps/web` | Web 控制台 |
| `apps/platform-api` | 平台服务与数据库迁移 |
| `apps/redroid-bridge` | 设备通道 |
| `apps/cli` | `redroid` 命令行与 MCP |
| `apps/vision-worker`、`apps/ocr-backend` | 图像匹配与 OCR |
| `packages/` | 共享契约、设备操作封装、MCP 工具、UI 自动化 |
| `cmd/`、`internal/` | 实例管理（Go Controller） |
| `services/stream-gateway` | 串流网关 |
| `mobile/` | 手机 App |
| `sdk/python` | Python SDK |
| `third_party/` | 云手机身份镜像层、scrcpy-server |
| `deployment/` | systemd 单元、配置模板、nginx |
| `scripts/release/` | 打包、备份、发布、回滚 |
| `docs/` | 设计文档 |

开发约定见 [AGENTS.md](AGENTS.md)（同样适用于 AI 编程助手）。设计文档从 [文档索引](docs/README.md) 开始，
界面规范见 [DESIGN.md](DESIGN.md)（Web）与 [移动端 UI 设计](docs/mobile/commercial/02-UI与交互设计.md)。

## 致谢

- [reDroid](https://github.com/remote-android/redroid-doc)：容器化 Android 运行时
- [scrcpy](https://github.com/Genymobile/scrcpy)：画面采集与输入
- [shadcn-admin](https://github.com/satnaing/shadcn-admin) 与 [shadcn/ui](https://ui.shadcn.com/)：管理后台界面基础
- [pion/webrtc](https://github.com/pion/webrtc)、[RapidOCR](https://github.com/RapidAI/RapidOCR)、[MindTheGapps](https://gitlab.com/MindTheGapps)

## 许可证

[Apache License 2.0](LICENSE)。第三方组件见 [NOTICE](NOTICE)。
