# 平台部署物

平台服务（Web、Platform API、设备通道、串流网关、自动化）的 systemd 单元、配置模板和网关配置。
安装顺序与每一步的检查命令见仓库根目录 [INSTALL.md](../../INSTALL.md)（第 3、5、7–13 步），
首装脚本 [`scripts/install/first-install.sh`](../../scripts/install/README.md) 会按同样的顺序使用这些文件。

| 文件 | 作用 |
| --- | --- |
| `redroid-cloud-api.service`、`api.env.example` | Platform API（账号权限、审计、自动化、MCP） |
| `redroid-cloud-bridge.service`、`bridge.env.example` | 设备通道：画面、输入、文件、远程 ADB |
| `redroid-cloud-adb.service` | 设备通道专用的 5038 adb server |
| `redroid-cloud-stream-gateway.service`、`stream-gateway.env.example` | 手机 App 串流网关（WebRTC） |
| `redroid-cloud-automation-worker.service`、`automation-worker.env.example` | 作业、定时任务与 AI Agent 执行器 |
| `redroid-cloud-vision-worker.service`、`vision-worker.*`、`redroid-cloud-ocr-backend.service`、`ocr-backend.env.example` | 图像匹配与 OCR（可选） |
| `redroid-cloud-cleanup.service` / `.timer` | 过期数据清理 |
| `redroid-cloud.nginx.conf` | HTTPS 网关模板；把 `server_name` 与证书路径换成你的访问地址 |
| `configure-postgres-credential.sh`、`seed-bootstrap-admin.sh` | 初始化数据库账号与第一个管理员 |
| `release-manifest.example.json` | 发布包清单示例（`scripts/release/pack.sh` 生成） |
| `observability/` | 可选的 Prometheus / Alertmanager / Grafana 监控配置 |
| `redroid-cloud-legacy-ports.*` | 关闭旧版本遗留端口的防火墙规则（全新安装不需要） |

宿主相关的取值（访问地址、局域网网段、运行账号）不写在模板里，由 `scripts/install/host-dropins.sh`
写成 systemd drop-in，重装单元模板不会丢失。
