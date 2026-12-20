# reDroid 宿主配置

运行 Android 容器所需的宿主内核模块与系统参数，以及 Android 16 需要的定制内核工具。
平台安装时由 [INSTALL.md](../../INSTALL.md) 第 2.2 步使用。

| 文件 | 作用 |
| --- | --- |
| `redroid-modules-load.conf`、`redroid-modprobe.conf` | 开机加载 binder 等内核模块 |
| `redroid-sysctl.conf` | reDroid 需要的内核参数 |
| `kernel/build-android16-kernel.sh` | 基于 AOSP `android16-6.12` 构建 Android 16 可用的宿主内核 |
| `kernel/redroid-scheduler-compat`、`.service` | Android 16 的调度器兼容开关（在 Docker 启动前关闭 `DELAY_DEQUEUE`） |
| `kernel/test-ashmem-ioctl.c` | 验证 memfd ashmem 是否可用的小程序 |
| `compose.yaml`、`redroid.env` | 不经过平台、直接用 Docker Compose 跑几台 reDroid 的最小示例 |
| `apt-proxy.conf`、`docker-http-proxy.conf` | 服务器需要经代理访问外网时的 apt 与 Docker 代理示例 |
| `client/` | 在本机通过 SSH 隧道用 scrcpy 连接示例容器的辅助脚本 |

Android 12–15 用 Ubuntu 24.04 自带内核即可；Android 16 需要定制内核，见 INSTALL.md「已知限制」。
