# 实例管理（Controller）部署物

Controller 负责云手机的创建、调整、销毁，XFS 磁盘配额、镜像与网络出口。安装步骤见
[INSTALL.md](../../INSTALL.md) 第 2.3 步（数据卷）与第 6 步。

| 文件 | 作用 |
| --- | --- |
| `redroid-cloud-controller.service` | Controller 主服务 |
| `controller-mutation-pilot.env.example` | 主配置模板，安装为 `/etc/redroid-cloud/controller.env`（容量、镜像、端口等） |
| `10-mutation-pilot.conf`、`30-proxy-router.conf` | Controller 服务的 drop-in：允许实例变更、接入出口代理 |
| `redroid-cloud-controller-quota.service`、`quota-helper.env.example` | 以 root 运行的 XFS 配额助手，Controller 本身不需要 root |
| `redroid-cloud-controller-xfs.conf` | 开机加载 XFS 模块 |
| `srv-redroid\x2dpilot.mount` | 云手机数据卷（XFS + prjquota，稀疏镜像文件）；换成独立磁盘时改 `What=` |
| `redroid-cloud-controller-probe-adb.service` | Controller 探测实例就绪用的 adb server（5039） |
| `controller.env.example` | 只读观测模式的最小配置（不创建实例） |
| `redroid-cloud-controller-registry-proxy.conf` | 服务器需要经代理访问 Docker Hub / GitHub 时的 drop-in 示例 |

Controller 只监听本机回环地址，接口只接受平台签发的令牌；不要把它的端口暴露到网络上，
需要手工调用接口时用 SSH 端口转发：

```bash
ssh -N -L 8088:127.0.0.1:8088 <服务器>
```

数据库备份与恢复用 `redroid-cloud-controller-db`（`backup` / `verify` / `restore` 子命令）。
