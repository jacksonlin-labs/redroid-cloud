# Redroid Cloud 安装部署指南

本文从一台全新的 Ubuntu 24.04 服务器开始，部署完整的 Redroid Cloud：宿主环境、实例管理服务（Controller）、
平台各服务、HTTPS 网关，最后创建第一台云手机。人可以照着做，也可以直接交给 AI 编程助手执行。

> **给 AI 助手的执行约定**
>
> - 第 2–13 步优先用脚本 `scripts/install/first-install.sh` 执行（见 [用脚本完成第 2–13 步](#用脚本完成第-213-步)）；下面的手工步骤是它逐条做的事，供排错和对照。
> - 按章节顺序执行。每一步末尾的「检查」必须通过才能进入下一步；检查不通过时先看本节的「常见问题」，仍无法解决就停下来，把命令和输出交给用户。
> - 所有密钥用 `openssl rand -hex 32` 在服务器上生成，存在 `/root/redroid-cloud-secrets.env`，**不要打印到终端或对话里**。
> - 需要用户决定的事（服务器地址、局域网网段、数据盘、是否启用可选组件）在开始前一次问清。
> - 不要改动本文没有提到的系统配置；不要关闭防火墙或 TLS 校验来"绕过"问题。
>
> 本指南整理自项目在局域网测试环境的实际部署，尚未在第二台全新主机上完整演练过。遇到与文档不符的情况，请记录并提交 Issue。

---

## 目录

- [准备工作](#准备工作)
- [第 1 步：在开发机构建](#第-1-步在开发机构建)
- [用脚本完成第 2–13 步](#用脚本完成第-213-步)（推荐）
- [第 2 步：宿主准备](#第-2-步宿主准备)
- [第 3 步：系统用户、目录与密钥](#第-3-步系统用户目录与密钥)
- [第 4 步：实例网络与出口代理](#第-4-步实例网络与出口代理)
- [第 5 步：ADB 服务](#第-5-步adb-服务)
- [第 6 步：实例管理服务（Controller）](#第-6-步实例管理服务controller)
- [第 7 步：PostgreSQL](#第-7-步postgresql)
- [第 8 步：安装平台发布包](#第-8-步安装平台发布包)
- [第 9 步：平台配置](#第-9-步平台配置)
- [第 10 步：初始化数据库](#第-10-步初始化数据库)
- [第 11 步：启动平台服务](#第-11-步启动平台服务)
- [第 12 步：HTTPS 网关](#第-12-步https-网关)
- [第 13 步：可选组件](#第-13-步可选组件)
- [第 14 步：验证并创建第一台云手机](#第-14-步验证并创建第一台云手机)
- [升级与回滚](#升级与回滚)
- [日常运维](#日常运维)
- [已知限制](#已知限制)

---

## 准备工作

### 服务器

| 项目 | 要求 |
| --- | --- |
| 系统 | Ubuntu 24.04 LTS x86_64（物理机，或 KVM 等完整虚拟机；不支持 LXC） |
| CPU / 内存 | 至少 8 核 / 16 GB；每台云手机约需 1–2 核、2–4 GB |
| 磁盘 | 系统盘 100 GB 以上 SSD；云手机数据放在一个 **XFS（开启 prjquota）** 卷上，可以是独立磁盘，也可以是本文用的稀疏镜像文件 |
| 网络 | 能访问 Docker Hub、GitHub、npm（首次安装需要）；局域网内用户能访问服务器 |
| 权限 | 一个有 sudo 权限的登录用户 |

**Android 版本与内核**：

| Android | Ubuntu 自带内核（6.8） | 定制内核 `6.12.52-redroid-a16` |
| --- | --- | --- |
| 12、13、14、15 | 可用（加载 `binder_linux` 模块） | 可用 |
| 16 | **不可用**（缺少 memfd ashmem） | 需要 |

定制内核的构建脚本在 `deployment/redroid/kernel/`，需自行准备 AOSP `android16-6.12` 源码与内核配置（见 [已知限制](#已知限制)）。
**首次部署建议先用自带内核跑 Android 12–15**，需要 Android 16 时再换内核。

### 开发机（用于构建）

macOS 或 Linux，安装：Node.js 22、Git、Docker（用于构建串流网关和视觉镜像）、Go 1.26（构建 Controller）；
如需手机 App 再装 Flutter 3.47.5 与 Android SDK。

### 开始前确定这些值

| 变量 | 含义 | 示例 |
| --- | --- | --- |
| `HOST` | 用户访问平台用的服务器 IP 或域名 | `10.0.0.20` |
| `HOST_IP` | 服务器的局域网 IPv4（手机 App 串流用，必须是 IP） | `10.0.0.20` |
| `LAN_CIDR` | 允许使用远程 ADB 和手机串流的客户端网段 | `10.0.0.0/24` |
| 数据卷 | 用稀疏镜像文件（默认 64 GB）还是独立磁盘 | 镜像文件 |
| 可选组件 | 手机 App 串流、自动化与 Agent、图像 / OCR 识别 | 全部启用 |

用脚本安装时把这些值写进 `scripts/install/install.env`；手工安装时，服务器上的命令都以 root 执行（`sudo -i`），先设置：

```bash
export HOST=10.0.0.20 HOST_IP=10.0.0.20 LAN_CIDR=10.0.0.0/24
# 写配置用的小工具：存在则替换，不存在则追加
setkv() { if grep -q "^$2=" "$1"; then sed -i "s|^$2=.*|$2=$3|" "$1"; else echo "$2=$3" >> "$1"; fi; }
```

### 对外端口

| 端口 | 用途 |
| --- | --- |
| TCP 443 | 网页与 API（唯一浏览器入口） |
| UDP 40000 | 手机 App 实时画面（启用串流时） |
| TCP 7400–7499 | 远程 ADB（仅在用户打开端口时监听） |

其余服务（Controller 8088、API 3000、设备通道 3100、PostgreSQL、ADB 5038/5039）只监听本机。

---

## 第 1 步：在开发机构建

```bash
git clone <仓库地址> redroid-cloud && cd redroid-cloud
corepack enable
pnpm install --frozen-lockfile
pnpm --filter '@redroid/platform-api...' build   # 平台服务及其依赖的全部公共包
pnpm run build:platform                          # Web 控制台
pnpm run build:bridge                            # 设备通道
make linux-build                                 # Controller，输出到 bin/
```

打包平台（会用 Docker 构建串流网关静态二进制；工作区必须是干净的 git 状态）：

```bash
scripts/release/pack.sh app
```

输出 `/tmp/rc-<提交前 8 位>.tar.gz` 与它的 SHA-256。需要随平台分发 Android App 时，先构建 APK 并设置环境变量再打包，见 [第 13 步](#13d-手机-app-安装包)。

上传到服务器：

```bash
scp /tmp/rc-<commit8>.tar.gz bin/redroid-controller-linux-amd64 bin/redroid-controller-db-linux-amd64 bin/redroid-controller-quota-linux-amd64 <用户>@<服务器>:/tmp/
```

同时把仓库本身也传一份到服务器（后面要用其中的 `deployment/` 文件），例如 `git clone` 到服务器的 `/opt/redroid-cloud/src`。
下文用 `SRC=/opt/redroid-cloud/src` 指代。

**检查**：服务器上 `sha256sum /tmp/rc-*.tar.gz` 与开发机输出一致；`ls $SRC/deployment` 能看到 `controller platform proxy redroid`。

---

## 用脚本完成第 2–13 步

第 1 步的产物（发布包与三个 Controller 二进制）放到服务器 `/tmp/` 后，在服务器的仓库副本里：

```bash
cd $SRC
cp scripts/install/install.env.example scripts/install/install.env
# 编辑 install.env：至少填 HOST、HOST_IP、LAN_CIDR；数据卷、容量、可选组件、证书按需填写（文件里每项都有说明）
sudo scripts/install/first-install.sh
```

脚本按第 2–13 步的顺序执行，每一步做完都跑本文对应的「检查」，任何一项不通过立即停止，打印原因和续跑命令
（`first-install.sh --from <步骤号>`）。它可以重复执行：已就绪的部分跳过，密钥只生成一次、能用的数据库密码不会轮换，
功能开关只在第一次打开。`--list` 列出步骤，`--only <步骤号>` 只跑一步。成功时最后一行输出 `RC_FIRST_INSTALL_COMPLETE`，
然后从 [第 14 步](#第-14-步验证并创建第一台云手机) 继续。

- 只用于首次安装：宿主上已有平台（`/etc/redroid-cloud/api.env` 或 `/opt/redroid-cloud/current`）而不是这个脚本装的，脚本拒绝运行；升级见 [升级与回滚](#升级与回滚)。
- 密钥写在 `/root/redroid-cloud-secrets.env`，脚本不打印任何密钥；管理员初始密码在 `/root/redroid-cloud-initial-admin.txt`。
- 日志与状态在 `/var/lib/redroid-cloud/first-install/`（迁移、依赖安装、代理安装的完整输出都在这里）。
- ufw 已启用时，脚本默认只打印需要放行的规则；`OPEN_FIREWALL=true` 时替你添加（443 对所有来源，40000/udp 与 7400–7499/tcp 只对 `LAN_CIDR`）。

以下手工步骤与脚本一一对应，保留作参考。

---

## 第 2 步：宿主准备

### 2.1 软件包

```bash
apt-get update
apt-get install -y docker.io adb xfsprogs postgresql-16 nginx openssl curl jq gettext-base iptables nftables file xz-utils ca-certificates
apt-get install -y linux-modules-extra-$(uname -r)   # 自带内核需要，提供 binder_linux
systemctl enable --now docker
```

Docker 需要支持 API 1.53（Docker Engine 29 以上）。版本较旧时，记下 `docker version --format '{{.Server.APIVersion}}'`，
第 6 步把 `REDROID_CONTROLLER_DOCKER_API_VERSION` 设成该值。若要在后台构建带机型指纹的镜像，Docker 需启用 containerd 镜像存储
（`/etc/docker/daemon.json` 中 `"features": {"containerd-snapshotter": true}`，重启 docker），否则自建镜像没有 digest，无法加入镜像目录。

### 2.2 内核模块与系统参数

使用 **Ubuntu 自带内核**时：

```bash
install -m 0644 $SRC/deployment/redroid/redroid-modprobe.conf      /etc/modprobe.d/redroid.conf
install -m 0644 $SRC/deployment/redroid/redroid-modules-load.conf  /etc/modules-load.d/redroid.conf
modprobe binder_linux devices=binder,hwbinder,vndbinder
```

所有内核都需要：

```bash
install -m 0644 $SRC/deployment/redroid/redroid-sysctl.conf /etc/sysctl.d/91-redroid-limits.conf
install -m 0644 $SRC/deployment/controller/redroid-cloud-controller-xfs.conf /etc/modules-load.d/redroid-cloud-xfs.conf
sysctl --system && modprobe xfs
install -m 0755 $SRC/deployment/redroid/kernel/redroid-scheduler-compat /usr/local/sbin/redroid-scheduler-compat
install -m 0644 $SRC/deployment/redroid/kernel/redroid-scheduler-compat.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now redroid-scheduler-compat.service
```

`redroid-scheduler-compat` 在自带内核上只负责加载 binder；在定制内核 `6.12.52-redroid-a16` 上还会打开 `NO_DELAY_DEQUEUE`，
这是 Android 16 稳定运行的必要条件（若你的定制内核版本号不同，需修改脚本第 8 行）。

**检查**：

```bash
grep binder /proc/filesystems          # 有 binder
systemctl is-active docker redroid-scheduler-compat
lsmod | grep -E '^xfs'
```

### 2.3 云手机数据卷（XFS + prjquota）

用稀疏镜像文件（大小按需要调整；用独立磁盘时把 `What=` 改成磁盘设备，并去掉 `loop` 选项）：

```bash
install -d -m 0755 /var/lib/redroid-cloud/controller
truncate -s 64G /var/lib/redroid-cloud/controller/pilot-xfs.img
mkfs.xfs /var/lib/redroid-cloud/controller/pilot-xfs.img
install -m 0644 "$SRC/deployment/controller/srv-redroid\x2dpilot.mount" "/etc/systemd/system/srv-redroid\x2dpilot.mount"
systemctl daemon-reload && systemctl enable --now 'srv-redroid\x2dpilot.mount'
```

**检查**：

```bash
findmnt -T /srv/redroid-pilot -o TARGET,FSTYPE,OPTIONS   # xfs，含 prjquota
xfs_quota -x -c 'state -p' /srv/redroid-pilot            # Accounting: ON，Enforcement: ON
```

---

## 第 3 步：系统用户、目录与密钥

```bash
for u in redroid-cloud-controller redroid-cloud-api redroid-cloud-bridge redroid-cloud-stream; do
  id $u >/dev/null 2>&1 || useradd --system --user-group --home-dir /nonexistent --shell /usr/sbin/nologin $u
done
id redroid-cloud-adb >/dev/null 2>&1 || useradd --system --user-group --home-dir /var/lib/redroid-cloud/adb --create-home --shell /usr/sbin/nologin redroid-cloud-adb
usermod -d /var/lib/redroid-cloud/controller redroid-cloud-controller
usermod -aG docker redroid-cloud-controller

install -d -m 0755 /etc/redroid-cloud /opt/redroid-cloud/releases /opt/redroid-cloud/runtime
install -d -m 0750 -o redroid-cloud-controller -g redroid-cloud-controller \
  /var/lib/redroid-cloud/controller /srv/redroid-pilot/instances /srv/redroid-pilot/quarantine
install -d -m 0700 -o redroid-cloud-api -g redroid-cloud-api \
  /var/lib/redroid-cloud/automation-artifacts /var/lib/redroid-cloud/mobile-diagnostics
install -d -m 0700 -o redroid-cloud-bridge -g redroid-cloud-bridge /var/lib/redroid-cloud/bridge/transfers
install -d -m 0755 /var/lib/redroid-cloud/mobile-releases
```

生成全部密钥（只生成一次，之后各步骤从这个文件读取）：

```bash
if [ ! -f /root/redroid-cloud-secrets.env ]; then
  umask 077
  cat > /root/redroid-cloud-secrets.env <<EOF
CONTROLLER_API_TOKEN=$(openssl rand -hex 32)
CONTROLLER_SIGNING_KEY=$(openssl rand -hex 32)
BRIDGE_SERVICE_KEY=$(openssl rand -hex 32)
BRIDGE_STREAM_KEY=$(openssl rand -hex 32)
AGENT_CREDENTIAL_KEY=$(openssl rand -hex 32)
EOF
fi
set -a; . /root/redroid-cloud-secrets.env; set +a
```

**检查**：`stat -c '%a %U' /root/redroid-cloud-secrets.env` 输出 `600 root`；`id redroid-cloud-controller` 包含 `docker` 组。

---

## 第 4 步：实例网络与出口代理

云手机运行在独立的 Docker 网络 `redroid-net`（172.20.0.0/16）里，所有出站流量由宿主强制导流到一个本地代理（mihomo），
每台云手机可以在后台「网络配置」里指定直连或某个 SOCKS5 出口。这一步是必需的：Controller 依赖这个网络和代理才能创建云手机。

```bash
bash $SRC/deployment/proxy/install-proxy-router.sh
```

脚本会下载并校验 mihomo、创建 `redroid-cloud-proxy` 用户、写入 `/etc/redroid-cloud/proxy.env`（含随机生成的 `REDROID_PROXY_SECRET`）
和 `/etc/redroid-cloud/proxy/config.yaml`、创建 `redroid-net` 网络并启动两个服务。它可以重复执行。

默认 DNS 上游是 `223.5.5.5,119.29.29.29`；在中国大陆以外，建议换成本地可用的 DNS（第 6 步的 `REDROID_PROXY_NAMESERVERS`，
以及 `/etc/redroid-cloud/proxy/config.yaml` 的 nameserver）。

**检查**：

```bash
docker network inspect redroid-net --format '{{(index .IPAM.Config 0).Subnet}}'   # 172.20.0.0/16
systemctl is-active redroid-cloud-proxy-router
/usr/local/libexec/redroid-cloud-proxy-netfilter.sh status
stat -c '%U' /etc/redroid-cloud/proxy                                              # redroid-cloud-controller
```

---

## 第 5 步：ADB 服务

平台用两个本机 ADB 服务：5038 是设备数据通道（设备通道服务通过它操作所有云手机），5039 是 Controller 自用的开机探测。

```bash
install -m 0644 $SRC/deployment/platform/redroid-cloud-adb.service /etc/systemd/system/
install -m 0644 $SRC/deployment/controller/redroid-cloud-controller-probe-adb.service /etc/systemd/system/
# 宿主相关的值（5038 的账号、远程 ADB 与串流允许的客户端网段）写成 drop-in，重装单元模板不会丢
LAN_CIDR="$LAN_CIDR" bash $SRC/scripts/install/host-dropins.sh
systemctl daemon-reload
systemctl enable --now redroid-cloud-adb redroid-cloud-controller-probe-adb
sleep 3
```

带机型参数的云手机只接受登记过的 ADB 公钥。把两个 ADB 服务的公钥写入登记文件（**必须在创建任何云手机之前**）：

```bash
cat /var/lib/redroid-cloud/adb/.android/adbkey.pub /var/lib/redroid-cloud/controller/.android/adbkey.pub \
  > /etc/redroid-cloud/instance-adb-keys
chown root:redroid-cloud-controller /etc/redroid-cloud/instance-adb-keys && chmod 0640 /etc/redroid-cloud/instance-adb-keys
```

**检查**：`adb -P 5038 devices` 与 `adb -P 5039 devices` 都能执行（列表为空正常）；`wc -l /etc/redroid-cloud/instance-adb-keys` 为 2。
如果某个 `adbkey.pub` 不存在，确认对应服务已启动并且 HOME 目录可写，再重启该服务。

---

## 第 6 步：实例管理服务（Controller）

### 6.1 安装二进制

```bash
install -o root -g root -m 0555 /tmp/redroid-controller-linux-amd64       /usr/local/bin/redroid-cloud-controller
install -o root -g root -m 0555 /tmp/redroid-controller-db-linux-amd64    /usr/local/bin/redroid-cloud-controller-db
install -d -m 0755 /usr/local/libexec
install -o root -g root -m 0555 /tmp/redroid-controller-quota-linux-amd64 /usr/local/libexec/redroid-cloud-controller-quota
```

### 6.2 配置

```bash
install -m 0640 -o root -g redroid-cloud-controller $SRC/deployment/controller/quota-helper.env.example /etc/redroid-cloud/quota-helper.env

F=/etc/redroid-cloud/controller.env
install -m 0600 -o root -g root $SRC/deployment/controller/controller-mutation-pilot.env.example $F
setkv $F REDROID_CONTROLLER_API_TOKEN "$CONTROLLER_API_TOKEN"
setkv $F REDROID_CONTROLLER_PLATFORM_SIGNING_KEY "$CONTROLLER_SIGNING_KEY"
setkv $F REDROID_PROXY_SECRET "$(grep '^REDROID_PROXY_SECRET=' /etc/redroid-cloud/proxy.env | cut -d= -f2-)"
```

按服务器实际资源修改容量（这是所有云手机加起来能用的上限，预留部分留给系统）。下面以 16 核 / 32 GB、64 GB 数据卷为例：

```bash
setkv $F REDROID_CONTROLLER_CAPACITY_CPU_MILLICORES 16000
setkv $F REDROID_CONTROLLER_CAPACITY_MEMORY_BYTES 34359738368
setkv $F REDROID_CONTROLLER_CAPACITY_DISK_BYTES 68719476736
setkv $F REDROID_CONTROLLER_RESERVE_CPU_MILLICORES 2000
setkv $F REDROID_CONTROLLER_RESERVE_MEMORY_BYTES 4294967296
setkv $F REDROID_CONTROLLER_RESERVE_DISK_BYTES 4294967296
```

其他要点：

- 配置文件里**不要在值后面写注释**（systemd 不会去掉行尾注释，服务会反复重启）。
- 云手机默认 30 分钟无人使用自动回收（`REDROID_CONTROLLER_DEFAULT_TTL` / `MAX_TTL` / `RECLAIM_POLICY`）；创建时可以关闭自动回收。
- 有 GPU 时可设置 `REDROID_CONTROLLER_GPU_RENDER_NODE=/dev/dri/renderD128`，让云手机可选硬件渲染。
- 服务器需要通过代理访问 Docker Hub / GitHub 时，参考 `deployment/controller/redroid-cloud-controller-registry-proxy.conf` 写一个 systemd drop-in。

### 6.3 安装并启动服务

```bash
install -m 0644 $SRC/deployment/controller/redroid-cloud-controller.service       /etc/systemd/system/
install -m 0644 $SRC/deployment/controller/redroid-cloud-controller-quota.service /etc/systemd/system/
install -d /etc/systemd/system/redroid-cloud-controller.service.d
install -m 0644 $SRC/deployment/controller/10-mutation-pilot.conf /etc/systemd/system/redroid-cloud-controller.service.d/
install -m 0644 $SRC/deployment/controller/30-proxy-router.conf   /etc/systemd/system/redroid-cloud-controller.service.d/
systemctl daemon-reload
systemctl enable --now redroid-cloud-controller-quota
systemctl enable --now redroid-cloud-controller
```

**检查**：

```bash
sleep 5
curl -fsS http://127.0.0.1:8088/health/live; echo
curl -fsS http://127.0.0.1:8088/health/ready; echo      # 启动后几秒内返回 503 属正常，之后应为 ready
journalctl -u redroid-cloud-controller -n 30 --no-pager | grep -E 'preflight passed|publication'
```

**常见问题**：服务反复重启时看 `journalctl -u redroid-cloud-controller -n 50`，多为某个配置项缺失或取值不合法，日志会写出键名；
`XFS ... preflight` 失败时回到第 2.3 步检查挂载与 quota。

---

## 第 7 步：PostgreSQL

```bash
runuser -u postgres -- psql -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE "redroid-cloud-api" LOGIN;
CREATE DATABASE redroid_cloud OWNER "redroid-cloud-api";
SQL
runuser -u postgres -- psql -d redroid_cloud -c 'CREATE EXTENSION IF NOT EXISTS pgcrypto'
```

保持 PostgreSQL 只监听本机（Ubuntu 默认如此）。数据库密码在第 9 步由脚本生成。

**检查**：`runuser -u postgres -- psql -lqt | cut -d'|' -f1 | grep -w redroid_cloud`

---

## 第 8 步：安装平台发布包

### 8.1 Node.js 运行时

```bash
NODE_VER=v22.23.2
cd /opt/redroid-cloud/runtime
curl -fsSLO https://nodejs.org/dist/$NODE_VER/node-$NODE_VER-linux-x64.tar.xz
curl -fsSL https://nodejs.org/dist/$NODE_VER/SHASUMS256.txt | grep "node-$NODE_VER-linux-x64.tar.xz" | sha256sum -c -
tar -xJf node-$NODE_VER-linux-x64.tar.xz && rm node-$NODE_VER-linux-x64.tar.xz
chown -R root:root node-$NODE_VER-linux-x64
ln -sfn node-$NODE_VER-linux-x64 /opt/redroid-cloud/runtime/node
```

### 8.2 解包并安装依赖

```bash
ID=$(basename /tmp/rc-*.tar.gz .tar.gz)          # 形如 rc-1a2b3c4d
R=/opt/redroid-cloud/releases/$ID
install -d -m 0755 $R && tar -xzf /tmp/$ID.tar.gz -C $R
cd $R
ln -s ../platform-api/node_modules apps/redroid-bridge/node_modules
( export PATH=/opt/redroid-cloud/runtime/node/bin:$PATH COREPACK_ENABLE_STRICT=0 CI=true
  corepack pnpm install --prod --frozen-lockfile --filter '@redroid/platform-api...' )
chmod -R a+rX,u-w,g-w,o-w $R
runuser -u redroid-cloud-api -- bash -c "cd $R && /opt/redroid-cloud/runtime/node/bin/node scripts/release/verify-runtime-deps.mjs"
ln -sfn $R /opt/redroid-cloud/current.next && mv -Tf /opt/redroid-cloud/current.next /opt/redroid-cloud/current
```

**检查**：`verify-runtime-deps.mjs` 输出依赖全部解析成功；`readlink -f /opt/redroid-cloud/current` 指向 `$R`；
`ls /opt/redroid-cloud/current/apps/web/dist/web/index.html` 存在。

---

## 第 9 步：平台配置

### 9.1 平台服务 `api.env`

```bash
F=/etc/redroid-cloud/api.env
install -m 0640 -o root -g redroid-cloud-api $SRC/deployment/platform/api.env.example $F
setkv $F REDROID_CLOUD_ALLOWED_ORIGINS "https://$HOST"
setkv $F REDROID_CLOUD_ALLOWED_HOSTS "$HOST"
setkv $F REDROID_CLOUD_PUBLIC_BASE_URL "https://$HOST"
setkv $F REDROID_CLOUD_CONTROLLER_READ_ENABLED true
setkv $F REDROID_CLOUD_CONTROLLER_WRITE_ENABLED true
setkv $F REDROID_CLOUD_CONTROLLER_URL http://127.0.0.1:8088
setkv $F REDROID_CLOUD_CONTROLLER_TOKEN "$CONTROLLER_API_TOKEN"
setkv $F REDROID_CLOUD_CONTROLLER_SIGNING_KEY "$CONTROLLER_SIGNING_KEY"
setkv $F REDROID_CLOUD_PHASE3_ENABLED true
setkv $F REDROID_CLOUD_BRIDGE_URL http://127.0.0.1:3100
setkv $F REDROID_CLOUD_BRIDGE_KEY "$BRIDGE_SERVICE_KEY"
setkv $F REDROID_CLOUD_AGENT_CREDENTIAL_KEY "$AGENT_CREDENTIAL_KEY"
setkv $F REDROID_CLOUD_IN_PROCESS_CLEANUP_ENABLED false
setkv $F RC_TLS_ANCHOR_PATH "/etc/redroid-cloud/tls/$HOST.crt"
setkv $F RC_TLS_SERVER_CERT_PATH "/etc/redroid-cloud/tls/$HOST.crt"
bash $SRC/deployment/platform/configure-postgres-credential.sh   # 生成数据库密码，写入 DATABASE_URL
```

### 9.2 设备通道 `bridge.env`

```bash
F=/etc/redroid-cloud/bridge.env
install -m 0640 -o root -g redroid-cloud-bridge $SRC/deployment/platform/bridge.env.example $F
setkv $F REDROID_BRIDGE_SERVICE_KEY "$BRIDGE_SERVICE_KEY"
setkv $F REDROID_BRIDGE_PHASE4_ENABLED true
setkv $F REDROID_BRIDGE_PLATFORM_URL http://127.0.0.1:3000
setkv $F REDROID_BRIDGE_ALLOWED_ORIGINS "https://$HOST"
setkv $F REDROID_BRIDGE_ALLOWED_HOSTS "$HOST"
setkv $F REDROID_BRIDGE_REMOTE_ADB_PUBLIC_HOST "$HOST"
setkv $F REDROID_BRIDGE_STREAM_ENABLED true
setkv $F REDROID_BRIDGE_STREAM_KEY "$BRIDGE_STREAM_KEY"
```

不启用手机 App 串流时，把 `REDROID_BRIDGE_STREAM_ENABLED` 设为 `false`。

### 9.3 串流网关 `stream-gateway.env`（启用手机 App 时）

```bash
F=/etc/redroid-cloud/stream-gateway.env
install -m 0640 -o root -g redroid-cloud-stream $SRC/deployment/platform/stream-gateway.env.example $F
setkv $F STREAM_GATEWAY_PUBLIC_IP "$HOST_IP"
setkv $F STREAM_GATEWAY_BRIDGE_STREAM_KEY "$BRIDGE_STREAM_KEY"
```

**检查**：`grep -c '^DATABASE_URL=postgresql://redroid-cloud-api:' /etc/redroid-cloud/api.env` 为 1；
三个文件中都没有 `example.invalid` 或 `change-me`：`grep -l 'example.invalid\|change-me' /etc/redroid-cloud/*.env` 无输出。

---

## 第 10 步：初始化数据库

```bash
run() { runuser -u redroid-cloud-api -- bash -c "set -a; . /etc/redroid-cloud/api.env; set +a; /opt/redroid-cloud/runtime/node/bin/node $1"; }
run /opt/redroid-cloud/current/apps/platform-api/dist/db/migrate.js
run /opt/redroid-cloud/current/apps/platform-api/dist/db/sync-permissions.js
bash $SRC/deployment/platform/seed-bootstrap-admin.sh
```

`seed-bootstrap-admin.sh` 创建管理员 `admin`，随机初始密码写在 `/root/redroid-cloud-initial-admin.txt`（仅 root 可读）。
把账号密码告诉用户，请他登录后立即修改密码，然后删除该文件。

打开全部功能开关（新数据库里设备工作台、分组预约、远程 ADB 等功能默认关闭，不打开时菜单不显示、工作台返回 `FEATURE_DISABLED`）：

```bash
runuser -u postgres -- psql -d redroid_cloud -c "UPDATE feature_flags SET enabled = true WHERE scope = 'global'"
```

**检查**：

```bash
runuser -u postgres -- psql -d redroid_cloud -tAc "SELECT count(*) FILTER (WHERE NOT enabled) FROM feature_flags"   # 0
runuser -u postgres -- psql -d redroid_cloud -tAc "SELECT username FROM users"                                   # admin
```

---

## 第 11 步：启动平台服务

```bash
cd $SRC/deployment/platform
install -m 0644 redroid-cloud-api.service redroid-cloud-cleanup.service redroid-cloud-cleanup.timer /etc/systemd/system/
install -m 0644 redroid-cloud-bridge.service redroid-cloud-stream-gateway.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now redroid-cloud-api redroid-cloud-bridge redroid-cloud-cleanup.timer
systemctl enable --now redroid-cloud-stream-gateway     # 启用手机 App 时
```

哪些客户端能连远程 ADB 和手机串流，由第 5 步 `host-dropins.sh` 写的 drop-in
（`/etc/systemd/system/redroid-cloud-{bridge,stream-gateway}.service.d/10-host.conf`）决定；网段变了就用新的
`LAN_CIDR`（多个用空格或逗号分隔）重跑它，再重启这两个服务。

**检查**：

```bash
sleep 5
systemctl is-active redroid-cloud-api redroid-cloud-bridge redroid-cloud-stream-gateway
curl -fsS http://127.0.0.1:3000/health/ready; echo        # {"status":"ready",...}
curl -fsS -H "Authorization: Bearer $BRIDGE_SERVICE_KEY" http://127.0.0.1:3100/health; echo
curl -fsS http://127.0.0.1:3200/stream/v1/health; echo    # 启用串流时
```

**常见问题**：`/health/ready` 返回 `503 PLATFORM_NOT_READY` 说明第 10 步有一项没做完（迁移、权限同步或管理员）；
服务起不来并提示 `ReadWritePaths` 时，回到第 3 步检查目录是否存在。

---

## 第 12 步：HTTPS 网关

生成自签名证书（有正式证书时改为放置你的证书与私钥，文件名保持 `<HOST>.crt` / `<HOST>.key`）：

```bash
install -d -m 0750 -o root -g redroid-cloud-api /etc/redroid-cloud/tls
case "$HOST" in *[!0-9.]*) SAN="DNS:$HOST" ;; *) SAN="IP:$HOST" ;; esac
openssl req -x509 -newkey rsa:3072 -nodes -days 825 \
  -keyout /etc/redroid-cloud/tls/$HOST.key -out /etc/redroid-cloud/tls/$HOST.crt \
  -subj "/CN=$HOST" -addext "subjectAltName=$SAN"
chmod 0600 /etc/redroid-cloud/tls/$HOST.key && chmod 0644 /etc/redroid-cloud/tls/$HOST.crt
```

证书有效期到期前需要更换；更换后已配对的手机 App 需要重新扫码。

```bash
sed "s/platform\.example\.invalid/$HOST/g" $SRC/deployment/platform/redroid-cloud.nginx.conf > /etc/nginx/conf.d/redroid-cloud.conf
rm -f /etc/nginx/sites-enabled/default
nginx -t && systemctl reload nginx
systemctl restart redroid-cloud-api     # 让平台读取证书路径
```

只放一份平台配置到 `/etc/nginx/conf.d/`（仓库里另一份带 IP 的配置是维护者环境的副本，不要同时安装）。
开放防火墙端口：TCP 443、UDP 40000、TCP 7400–7499（使用 ufw 时 `ufw allow 443/tcp; ufw allow 40000/udp; ufw allow 7400:7499/tcp`）。

**检查**（在服务器上执行）：

```bash
curl -sk -o /dev/null -w '%{http_code}\n' https://$HOST/                      # 200
curl -sk -o /dev/null -w '%{http_code}\n' https://$HOST/api/v1/auth/session   # 401（未登录）
```

然后在局域网另一台电脑的浏览器打开 `https://<HOST>/`，接受自签名证书提示后应看到登录页。

---

## 第 13 步：可选组件

### 13a 自动化与 AI Agent（作业、定时、Agent 任务）

```bash
install -m 0644 $SRC/deployment/platform/redroid-cloud-automation-worker.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now redroid-cloud-automation-worker
```

服务器访问大模型服务需要 HTTP 代理时，参考 `deployment/platform/automation-worker.env.example` 写 `/etc/redroid-cloud/automation-worker.env`。
模型与 API Key 在后台 **自动化 → 模型配置** 里填写。

**检查**：`systemctl is-active redroid-cloud-automation-worker`；`journalctl -u redroid-cloud-automation-worker -n 20` 没有 `tick-failed`。

### 13b 图像匹配与 OCR

```bash
docker build -t redroid/vision-worker:local /opt/redroid-cloud/current/apps/vision-worker
docker build -t redroid/ocr-backend:local   /opt/redroid-cloud/current/apps/ocr-backend
cd $SRC/deployment/platform
install -m 0640 vision-worker.env.example /etc/redroid-cloud/vision-worker.env
install -m 0640 ocr-backend.env.example   /etc/redroid-cloud/ocr-backend.env
setkv /etc/redroid-cloud/vision-worker.env OCR_BACKEND_URL http://127.0.0.1:8091
install -m 0644 redroid-cloud-vision-worker.service redroid-cloud-ocr-backend.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now redroid-cloud-ocr-backend redroid-cloud-vision-worker
setkv /etc/redroid-cloud/api.env REDROID_VISION_WORKER_URL http://127.0.0.1:8090
setkv /etc/redroid-cloud/api.env REDROID_VISION_OCR_ENABLED true
systemctl restart redroid-cloud-api
systemctl try-restart redroid-cloud-automation-worker
```

**检查**：`curl -fsS http://127.0.0.1:8090/health; curl -fsS http://127.0.0.1:8091/health`

### 13c 手机串流

已在第 9、11 步配置。确认防火墙放行 UDP 40000，且手机所在网段包含在 `LAN_CIDR` 中。

### 13d 手机 App 安装包

在开发机构建 Android APK（需要 Flutter 3.47.5 与 Android SDK）：

```bash
cp <服务器上的 /etc/redroid-cloud/tls/HOST.crt> mobile/assets/tls/platform-ca.pem   # App 内置信任你的服务器证书
eval "$(mobile/tool/build-apk.sh | tail -3 | sed 's/^/export /')"                      # 导出 RC_MOBILE_APK 等变量
scripts/release/pack.sh app                                                              # 打包时会把 APK 一起放进发布包
```

按第 8 步安装这个新发布包后，把包里的 `mobile-releases/` 复制到 `/var/lib/redroid-cloud/mobile-releases/`，
用户即可在 **系统管理 → 移动端** 扫码下载 Android App，再用后台「在手机上使用」的二维码登录。
iOS 需要你自己的 Apple 开发者账号签名分发，见 [移动端交付手册](docs/mobile/commercial/交付手册-移动端.md)。

---

## 第 14 步：验证并创建第一台云手机

1. 浏览器打开 `https://<HOST>/`，用 `admin` 和初始密码登录，修改密码。
2. **镜像实例 → Redroid 镜像 → Redroid 版本**：下载一个镜像（例如 Android 14）；完成后切到 **原始镜像**，点「导入」，
   **状态选择「已批准」**（只有已批准的镜像能用于创建云手机）。
3. **镜像实例 → Android 设备 → 新建云手机**：选择刚导入的镜像、一个硬件配置（内置 5 种）和网络配置（默认直连），确认创建。
   第一次创建需要几分钟，状态变为运行中即可。
4. **云手机 → 云手机管理**：选中这台设备，点「连接」，进入远程工作台，应能看到 Android 桌面并可操作。

**检查**（服务器上）：

```bash
docker ps --filter name=redroid-ins- --format '{{.Names}} {{.Status}}'
adb -P 5038 devices -l             # 新云手机显示为 device（不是 unauthorized）
```

**常见问题**：

| 现象 | 原因与处理 |
| --- | --- |
| 创建一直停在等待 Android 就绪 | 镜像要求 ADB 授权而公钥未登记：检查第 5 步的 `instance-adb-keys`，修改后重启 Controller 再重建 |
| `adb -P 5038 devices` 显示 `unauthorized` | 同上 |
| 创建时提示容量不足 | 第 6.2 步的容量配置小于所选硬件配置之和 |
| 新建页面看不到镜像 | 镜像状态不是「已批准」 |
| 菜单很少、工作台提示功能未启用 | 第 10 步的功能开关没有打开 |
| Android 16 无法启动 | 需要定制内核，见 [准备工作](#准备工作) |
| 云手机无法上网 | `journalctl -u redroid-cloud-proxy-router -f` 查看出口规则；在 **网络配置** 里确认该设备的出口 |

至此部署完成。请用户：修改管理员密码、删除 `/root/redroid-cloud-initial-admin.txt`、妥善备份 `/root/redroid-cloud-secrets.env`。

---

## 升级与回滚

每个发布包都安装到独立目录 `/opt/redroid-cloud/releases/rc-<commit8>`，通过 `current` 符号链接切换，因此回滚就是切回上一个目录。

**升级**（在开发机拉取新代码后）：

1. 开发机执行第 1 步的构建与 `pack.sh app`，上传到服务器 `/tmp/`。
2. 服务器上备份：`scripts/release/backup.sh`（备份 Controller 数据库、PostgreSQL、配置与证书；需设置 `RC_RUN_ID`、`RC_BASELINE_RELEASE_ID`）。
3. 发布：`scripts/release/deploy.sh`（需设置 `RC_RELEASE_ID`、`RC_PREVIOUS_RELEASE_ID`、`RC_ARTIFACT_SHA256`、`RC_BACKUP_DIR`）。
   它会安装依赖、执行数据库迁移与权限同步、切换 `current` 并重启服务，成功时输出 `RC_RELEASE_READY`。
4. Controller 有更新时，先用 `scripts/release/deploy-controller.sh` 替换 Controller 二进制。

**回滚**：

```bash
RC_TARGET_RELEASE_ID=rc-<上一个版本> /opt/redroid-cloud/current/scripts/release/switch.sh
```

带数据库结构变更的版本回滚时，还需先从备份恢复数据库（见 [PostgreSQL 备份与恢复](docs/platform/postgresql-backup-restore.md)）。`deploy.sh`、`switch.sh`、`backup.sh` 的完整参数写在各自的文件头注释里。
`backup.sh` 从 `/etc/nginx/conf.d/redroid-cloud.conf` 的 `ssl_certificate` 行找证书（也可用 `RC_TLS_CERT` / `RC_TLS_KEY` 指定）；
没有安装串流网关时 `deploy.sh` 跳过它的重启与检查。重装 `deployment/platform/` 里的单元不会丢失第 5 步写的 drop-in。

---

## 日常运维

| 任务 | 命令或做法 |
| --- | --- |
| 服务状态 | `systemctl is-active redroid-cloud-api redroid-cloud-bridge redroid-cloud-controller redroid-cloud-adb redroid-cloud-stream-gateway nginx postgresql docker` |
| 健康检查 | `curl -fsS http://127.0.0.1:3000/health/ready; curl -fsS http://127.0.0.1:8088/health/ready` |
| 查看日志 | `journalctl -u redroid-cloud-api -u redroid-cloud-bridge -u redroid-cloud-controller -f` |
| 设备连接 | `adb -P 5038 devices -l`（每台运行中的云手机都应为 `device`） |
| 备份数据库 | `runuser -u postgres -- pg_dump -Fc redroid_cloud > /var/backups/redroid_cloud-$(date +%F).dump`；Controller 库用 `redroid-cloud-controller-db backup -source /var/lib/redroid-cloud/controller/controller.db -destination <新文件>` |
| 重启顺序 | docker → 代理 → ADB（5038、5039）→ quota → Controller → API、设备通道、串流网关 → nginx |
| 清理空间 | 旧发布目录 `/opt/redroid-cloud/releases/` 与旧备份需定期手动清理 |

注意：

- 重启 Docker 会停止所有云手机，Controller 随后会重新拉起它们（数据保留）。
- 验证云手机里的行为时用 `adb -P 5038 -s <serial> shell ...`，不要用 `docker exec`（权限不同，结果会不一致）。
- 数据库灾难恢复见 [PostgreSQL 备份与恢复](docs/platform/postgresql-backup-restore.md)；各组件的设计见 [总体技术架构](docs/platform/01-总体技术架构.md)。

---

## 已知限制

- **Android 16 定制内核**：仓库只包含构建脚本与验证程序，不含内核源码和 `.config`；需要自行基于 AOSP `android16-6.12` 构建，
  并开启 `CONFIG_ASHMEM`、`CONFIG_ANDROID_BINDER_IPC`、`CONFIG_ANDROID_BINDERFS` 等选项（构建脚本见 `deployment/redroid/kernel/build-android16-kernel.sh`，验证程序见同目录 `test-ashmem-ioctl.c`）。
- **Google Play（GMS）**：x86_64 可用的组合是 Android 13（x86_64 载荷）与 Android 14（arm64 载荷经转译）；GMS 组件为 Google 专有软件，请自行确认使用合规。
- **ARM 应用**：只有 Android 13、14 镜像带 ARM 转译库。
- **授权**：不导入授权时上限为 5 台云手机、3 台手机 App 设备（品牌定制不可用）。授权由厂商私钥签发；自行签发需要替换
  `apps/platform-api/src/license/public-key.ts` 中的公钥并重新构建。
- **手机 App**：Android 发布包当前用本机调试密钥签名，换用自己的签名需要修改 `mobile/android/app/build.gradle.kts`；
  iOS 的 Bundle ID 与开发团队需改成你自己的。
- **离线安装**：首次安装需要服务器能访问 npm、Docker Hub 与 GitHub。
