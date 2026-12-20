# 自建 reDroid 身份镜像

L1 的设备画像走容器命令行属性（12 章），
但它有两个物理上跨不过去的限制：**属性值不能含空格**，而且 `ro.boot.redroid_*`
这些由 reDroid 自己派生的属性**删不掉**。这一层补的就是这两件事。

## 它有多小

| 文件 | 作用 |
| ---- | ---- |
| `magisk`（构建期取得，428 KiB） | 只为一个 applet：`resetprop` |
| `overlay/system/etc/init/redroid-cloud-identity.rc` | 两个 init 钩子 |
| `overlay/system/etc/init/redroid-cloud-media-codec.rc` | 与身份无关的镜像修复：分配器崩溃重启时一并重启 OMX 编码服务（MC-T4） |
| `gralloc/gralloc.gbm.so`（构建期生成） | 基础镜像自带的 gralloc 库，按 `gralloc-patch.json` 修补 17 字节：未知像素格式返回失败而不是让分配器除零崩溃（MC-T4-fix-2）。只认补丁针对的那一版（sha256 校验），别的版本直接中止构建 |
| `overlay/system/etc/redroid-cloud/apply-identity.sh` | 读身份文件，按阶段应用 |

**不安装 Magisk。** 社区做法（如 [ayasa520/redroid-script](https://github.com/ayasa520/redroid-script)）
是把 magiskinit、magiskpolicy、busybox 和管理器 APK 一起装进去，改写
`bootanim.rc`，建立 sbin 环境，最终得到一个可用 root 的系统。我们需要的只是
`resetprop` 一个 applet：不装 su、不装管理器、不建 sbin。

这不只是省事——**Magisk 的存在本身是一个检测面**。装一整套 root 框架去改几个
属性，等于用一个更大的破绽换掉一个小破绽。

同理，reDroid 容器里 SELinux 是 `Disabled`（实测），所以上游那套 `magiskpolicy
--live` / `--auto-selinux` 对我们完全没有必要。

## 两个钩子，以及为什么是两个

时机不是设计出来的，是 2026-08-31 在测试宿主上量出来的：

| 阶段 | 做什么 | 为什么必须在这个阶段 |
| ---- | ------ | -------------------- |
| `post-fs-data` | 写入含空格的值 | 必须早于 zygote，否则启动时缓存了旧值的进程读不到新值 |
| `sys.boot_completed=1` | 删除 `ro.boot.redroid_*`；改写 `ro.hardware` / `ro.boot.hardware` | 显示栈读完这些属性之前动它们会出事；读完之后动是安全的 |

实测依据：

- 开机后删掉全部五个 `ro.boot.redroid_*`，`screencap` 仍返回 10368016 字节
  （= 1080×2400×4 + 16 字节头），与删之前逐字节相同；
- 开机后把 `ro.hardware` 改成 `shiba`，容器存活、surfaceflinger 正常。
  而**在启动参数里**改同一个属性会让 surfaceflinger 无限重启、永远开不了机——
  它是 HAL 模块名的选择器；
- `ro.hardware.gralloc` **任何阶段都不能碰**。逐项隔离实验里，只改这一条就让
  `screencap` 从 10368016 字节变成 0：每个 gralloc 客户端都是惰性解析它的，
  改掉之后下一次分配就失败。脚本因此对它硬拒绝，与 domain 层的白名单互为双保险。

结果：属性侧残留从 L1 的 11 条降到 **1 条**，而那一条正是改不得的
`ro.hardware.gralloc`。

## 身份文件

Controller 在**宿主上**直接写 `<dataPath>/local/redroid-cloud/identity.prop`
——`/data` 本来就是我们的 bind mount，不需要走 ADB，也不需要为每个画像重建镜像。

```
# 注释以 # 开头
set ro.product.model=Pixel 8
set ro.build.description=shiba-user 14 AP2A.240905.003 12231197 release-keys
delete ro.boot.redroid_width
```

只有 `set` 和 `delete` 两个动词。**属性名到阶段的映射由脚本决定，不由写入方决定**：
时机约束是从 reDroid 量出来的，Controller 没有理由知道它们。

## 构建

```bash
./build.sh --base redroid/redroid@sha256:<digest> --version 14.0.0
```

产出 `redroid-cloud/redroid:<版本>-identity-r<修订号>`。

- `--base` **必须固定 digest**。浮动 tag 会让产物不可复现，更糟的是可能与目录里
  已批准的那个镜像悄悄不是同一个。
- Magisk 版本与 sha256 写在脚本顶部，构建时校验；不匹配就中止。
- 二进制**不入 git**：版本和校验和留在一处可见，比 git 里一个不透明的 blob 好。
- 宿主到 Docker Hub 不通（镜像都是预先拉好的），所以 Dockerfile 里**没有**
  `# syntax=` 指令，也不用任何 BuildKit 专属语法——否则构建会依赖它没有的连通性。

换 tag 要同步改 `scripts/release/*.sh` 的默认值，规则与 STF 镜像一致。

## GMS 层（可选）

`--with-gms` 在身份镜像之上再叠一层 MindTheGapps，产出
`redroid-cloud/redroid:<版本>-identity-gms-r<修订号>`。

它是**独立的 Dockerfile 叠在身份镜像上**，而不是同一个 Dockerfile 里的条件分支：
Docker 没有条件 COPY，而分层的顺序恰好就是 tag 读起来的顺序。

只取 payload。`META-INF`、随包的 toybox 和安装脚本都是刷真机用的 recovery 脚手架，
不该出现在镜像里，所以解包用的是白名单而不是整包展开。

MindTheGapps 的 `system/product` 与 `system/system_ext` 与 reDroid 的布局**一一对应**
（`/product` 和 `/system_ext` 都是指向它们的符号链接，已在 redroid 13 实测），
所以直接 COPY 即可。

另外注入一条 init 规则把 `ro.setupwizard.mode` 设为 `DISABLED`。不设的话实例会停在
MindTheGapps 带进来的开机向导上——reDroid 本来没有这个东西。该属性在基础镜像里未设置，
所以 init 可以设它；payload 自带的 `gapps.rc` 用的就是同一个机制。

同一个 rc 在开机完成后写 `verifier_verify_adb_installs=0`。GmsCore 正常运行后，
Play Protect 会拦截经 adb 安装的 STFService，STF 发布就收敛不了。

### 文件时间戳与构建缓存（2026-09-17）

载荷文件在镜像里**必须带真实 mtime**。PackageManager 用 APK 的 mtime 作为系统应用的
安装/更新时间；控制台构建曾经把所有文件写成 1970-01-01，结果 GmsCore 的 Chimera
模块集为空、每 ~20 秒 ANR，Play 商店进不了登录页——不管用哪个载荷。本脚本用
`extract-gapps.py` 解压，文件带的是解压时间，一直没有这个问题；控制台构建已修正。

两条构建都加了 `--no-cache`：classic builder 计算 COPY 的缓存键时不看 mtime，同一底座
上的旧坏层会被原样复用。详见 13 章 8.2 末尾。

### 版本与架构：可用组合有两个，且都不含 15/16

官方 MindTheGapps 的 **x86_64 只出到 Android 13**（2023-10），14/15/16 只有 arm64。
但 reDroid 的部分镜像**内置 NDK 转译**，所以 arm64 载荷未必不能用——这一点必须实测，
2026-09-01 测了：

| 组合 | GApps 来源 | 结果 | 空闲内存 |
| ---- | ---------- | ---- | -------- |
| **Android 13 + x86_64 载荷** | 官方 `13.0.0-x86_64` | ✅ 11 个 Google 包，GmsCore 3 进程 | **1.03 GiB** |
| **Android 14 + arm64 载荷** | 官方 `14.0.0-arm64` | ✅ 15 个 Google 包，GmsCore 4 进程，`primaryCpuAbi=arm64-v8a` | **1.79 GiB** |
| Android 15 / 16 | — | ❌ 无 x86_64 载荷，**且镜像无转译** | — |

Android 14 那一档说明**转译真实生效**，代价是内存——转译让空闲占用从 1.03 GiB 涨到
1.79 GiB。2026-09-17 深夜按更严的判据复测通过：`app_chimera/current_config.fb` 已写出、
没有 `ANR in com.google`、Play 商店能进 Google 登录页。只看 `primaryCpuAbi` 和进程
列表不够（ANR 不进 crash buffer）。当晚曾一度判定这一档不可用，原因其实是上面的
时间戳问题。

15 用 13.0.0 载荷（显式同意的错配）也不行：GmsCore 能启动，但登录时 13 版开机向导
崩溃（`WifiService: Permission denied`）。

**15 和 16 装不了 GMS。** 它们既没有官方 x86_64 载荷，镜像里也没有
`libndk_translation.so`。注意 16 的属性会误导人：`abilist` 含 `arm64-v8a`、
`ro.dalvik.vm.native.bridge=libnb.so`、`ro.enable.native.bridge.exec=1` 三个全有，
但那个 .so 不存在——属性承诺了镜像做不到的事。

已知边界：**转译只覆盖 APK 内打包的 so**。arm64 载荷里唯一在 APK 外的原生库是输入法的
`libjni_latinimegoogle.so`，实测日志里确实有一条 `EM_AARCH64` 类错误，就是它。
非关键组件，不影响 Play 商店与 GmsCore。

更新的 x86_64 构建存在于第三方 WSA 镜像站，但那是另一条供应链，本脚本不替任何人做
这个决定——`GAPPS_URL` 与 `GAPPS_SHA256` 可覆盖。

设备画像的 Android 版本必须与镜像一致（Controller 在创建时校验），所以配 GMS 的实例
需要 **Android 13 或 14** 的画像。内置的四个画像都是 14，正好对上第二档。

### 验收（2026-09-01）

两个镜像都构建并启动验收通过：`redroid-cloud/redroid:13.0.0-identity-gms-r1`
与 `redroid-cloud/redroid:14.0.0-identity-gms-r1`。下表是前者的明细；后者见上面的对照表。

#### `13.0.0-identity-gms-r1`

| 项 | 结果 |
| -- | ---- |
| 启动 | ~20 秒 `sys.boot_completed=1`，焦点在 launcher 而非开机向导 |
| Google 包 | 11 个；`com.android.vending`、`com.google.android.gms`、`com.google.android.gsf` 均在 |
| GmsCore | **3 个进程在运行**，不只是装上 |
| `ro.setupwizard.mode` | `DISABLED` |
| 空闲内存 | **1.025 GiB**（4 GiB 容器内），104 个进程 |
| 镜像体积 | 2.88 GB → 3.56 GB（+680 MB） |

**资源结论**：x86_64 载荷空闲吃 1.03 GiB，arm64 + 转译吃 1.79 GiB。
`small-phone`（2 GiB）两档都不适合；**x86_64 档从 `medium-phone`（3 GiB）起，
arm64 档建议 4 GiB**。启动时间两档都没有明显变化。

**未验证**：Play Protect 是否显示“已认证”。这需要登录一个真实 Google 账号，
不在本项目可做的范围内（凭据不进平台）。按
ADR-016 的路线 B，
只要指纹精确匹配一台已认证真机就无需逐台注册——但这一条只能由持有账号的操作者验证。

## 把镜像接进产品（最后一公里）

构建出来的镜像**在进入「Redroid 镜像」目录之前，产品里用不到**。带空格的画像
（Pixel 类）尤其依赖这一步：它只能跑在标记了 `hasIdentityLayer` 的镜像上，而这个
标记无法从 digest 推断，只能由录入者声明。

`build.sh` 每次构建完会直接打印可用的目录条目，例如：

```json
{
  "id": "android-14-identity-gms",
  "name": "14.0.0-identity-gms-r1",
  "androidRelease": "14",
  "apiLevel": 34,
  "imageDigest": "redroid-cloud/redroid@sha256:e29af261…",
  "architecture": "amd64",
  "hasIdentityLayer": true,
  "status": "testing"
}
```

录入方式二选一：控制台「镜像实例 → Redroid镜像 → 手工添加」，或
`PUT /api/v1/controller/catalog/images/<id>`。`status` 先给 `testing`，
单实例验证通过再改 `approved`——只有 `approved` 的镜像才能用于创建实例。

### 自建镜像为什么能有 digest

目录要求 `<名字>@sha256:<64 位十六进制>`，通常只有从 registry 拉下来的镜像才有。
本宿主用的是 **containerd 镜像存储**，所以 `docker build` 产出的镜像也有真实的
`RepoDigests`，且 `docker create <名字>@sha256:…` 能在本地解析——2026-09-01 实测确认。
换到用旧 overlay2 镜像存储的宿主上，这一条不成立，`build.sh` 会明说取不到 digest。

## 许可

Magisk 是 GPL-3.0。镜像内嵌其二进制属于再分发，需履行 GPL 义务（提供对应源码）。
上游源码在 https://github.com/topjohnwu/Magisk，版本由 `build.sh` 顶部固定。

身份层本身**不含** GMS。`--with-gms` 产出的镜像内嵌 MindTheGapps，它再分发 Google
的专有应用，而本项目**没有 GMS 授权协议**。因此这类镜像：

- **仅限内部使用**；
- **不得推送到任何公开 registry**；
- **不得随产品交付第三方**。

见 ADR-016。
需要合规兜底时改用 microG（无授权问题，代价是部分依赖 Play Services 的应用不可用）。

## 验收（2026-08-31）

### Android 16

### Android 14（`redroid-cloud/redroid:14.0.0-identity-r1`）

以 L1 的 85 个参数 + 上面的 identity.prop 启动：

| 项 | 结果 |
| -- | ---- |
| 启动 | ~20 秒 `sys.boot_completed=1`，`surfaceflinger=running` |
| 早期阶段 | `ro.product.model=[Pixel 8]`、`ro.build.description` 含 4 个空格，均正确 |
| 后期阶段 | `ro.hardware=[shiba]`、`ro.boot.hardware=[shiba]` |
| 拒绝项 | `ro.hardware.gralloc` 仍为 `redroid` |
| 截图 | 10368016 字节 |
| 属性侧残留 | **1**，即 `ro.hardware.gralloc` |

### Android 16（`redroid-cloud/redroid:16.0.0-identity-r1`）

路线图曾把「Android 16 的定制内核组合需要独立验证」列为 P3 剩余的唯一风险。已验证，
**结果与 14 逐项一致**：宿主内核 `6.12.52-redroid-a16`、`redroid-scheduler-compat`
active，~30 秒启动（14 是 ~20 秒），`ro.product.model=[Pixel 8]`、
`ro.build.version.release=[16]`、指纹与 description 正确、`ro.hardware=[shiba]`、
`screencap` 10368016 字节、属性侧残留 **1**。

身份层不依赖任何版本相关行为——它只是三个文件加两个 init 钩子，这个结果符合预期。
