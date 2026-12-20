# 首次安装脚本

`first-install.sh` 把仓库根 `INSTALL.md` 第 2–13 步的手工首装流程落成一个可重复执行的脚本：
在一台全新的 Ubuntu 24.04（物理机或完整虚拟机）上，从宿主准备一直做到 HTTPS 网关与可选组件。

| 文件                  | 作用                                                                                                                                   |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `first-install.sh`    | 首装主脚本，以 root 运行                                                                                                               |
| `install.env.example` | 输入模板：复制为 `install.env`（已在 `.gitignore`）后填写                                                                              |
| `host-dropins.sh`     | 把宿主相关的值写成 systemd drop-in（5038 的运行账号、远程 ADB 与串流允许的客户端网段）；首装脚本调用它，已有宿主在重装单元模板前也用它 |

## 用法

先在开发机完成 `INSTALL.md` 第 1 步，把发布包 `rc-<commit8>.tar.gz` 与三个 Controller 二进制传到服务器 `/tmp/`，然后在服务器的仓库副本里：

```bash
cp scripts/install/install.env.example scripts/install/install.env   # 至少填 HOST、HOST_IP、LAN_CIDR
sudo scripts/install/first-install.sh
```

- `--list` 列出步骤；`--from <n>` 从第 n 步续跑；`--only <n>` 只跑一步；`--env <file>` 指定输入文件。
- 每一步结束都执行 `INSTALL.md` 对应的「检查」，任何一项不通过立即停止并打印原因与续跑命令。
- 可以重复执行：已就绪的部分跳过；`/root/redroid-cloud-secrets.env` 只生成一次；能连上的数据库密码不轮换；
  功能开关只在第一次打开（管理员之后关掉的不会被重跑打开）；容量只在 `controller.env` 首次生成时按宿主计算。
- 不打印任何密钥。管理员初始密码在 `/root/redroid-cloud-initial-admin.txt`。
- 日志与状态在 `/var/lib/redroid-cloud/first-install/`。
- 宿主上已经有平台、但不是这个脚本装的（存在 `/etc/redroid-cloud/api.env` 或 `/opt/redroid-cloud/current`），脚本拒绝运行：
  升级走 `scripts/release/backup.sh` + `deploy.sh`。

## 已有宿主：先写 drop-in 再重装单元

`deployment/platform/` 里的单元模板不再带宿主相关的值：5038 单元默认 `User=redroid-cloud-adb`，Bridge 与串流网关单元只放行回环。
已有宿主在重装这三个单元之前，先用它现在的值写一次 drop-in（先 `--dry-run` 看要写什么）：

```bash
sudo env ADB_USER=<5038 现在的运行账号> LAN_CIDR=<客户端网段> scripts/install/host-dropins.sh --dry-run
sudo env ADB_USER=<5038 现在的运行账号> LAN_CIDR=<客户端网段> scripts/install/host-dropins.sh
```

5038 的运行账号决定它的 ADB 密钥（`$HOME/.android/adbkey`），所有实例都只认已登记的这把钥匙；账号一变，全部实例会变成 `unauthorized`。
LAN 环境的命令见 `docs/platform/lan-test-deployment.md` §3.6.5。
