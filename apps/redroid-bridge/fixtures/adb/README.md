# ADB 录制夹具（SR-T4）

native 设备后端要解析的真实字节，录自 LAN 宿主上的 5038 adb server。单测（`src/adb-fixtures.test.ts` 及之后的 logcat、
scrcpy 测试）逐个读取这里的每个版本目录；协议解析器的测试数据以这里为准，不手写字节（边界与错误用例除外，测试名注明「构造」）。

## 录制

在 `redroid-host` 上以 ssh 用户执行（不需要 root，不用 `docker exec`：所有设备命令经 adbd 以 shell 用户执行，与 bridge 同一路径）：

```bash
scp scripts/stf-retirement/record-fixtures.mjs third_party/scrcpy/scrcpy-server-v4.1 redroid-host:/tmp/
ssh redroid-host '/opt/redroid-cloud/runtime/node/bin/node /tmp/record-fixtures.mjs \
  --serial 127.0.0.1:<port> --version <12|13|14|14-gms|15|16> --out /tmp/sr-fixtures --scrcpy-jar /tmp/scrcpy-server-v4.1'
ssh redroid-host 'cd /tmp/sr-fixtures && tar -czf - <version>' | tar -xzf - -C apps/redroid-bridge/fixtures/adb
node scripts/stf-retirement/scan-fixtures.mjs   # 必须 hits=0
```

每个目录的 `manifest.json` 写明每个文件是什么、录制时间与 SRFIXTURE 标记串。对设备的副作用都是临时的：三四条 `SRFIXTURE` 日志、
一条随后删除的高位端口 reverse 转发、剪贴板被设为已知字符串、scrcpy jar 推到 `/data/local/tmp`（scrcpy 自己删除）。

## 版本覆盖

| 目录       | 实例                                                                                    | 录制时间（UTC）  | 说明                                                                                        |
| ---------- | --------------------------------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------- |
| `13`       | 56000，`redroid-cloud/redroid:13.0.0-identity-gms-r1`，userdebug                        | 2026-10-01 13:31 | 无 Google 账号                                                                              |
| `14-gms`   | 56001，`redroid-cloud/redroid:14.0.0-identity-gms-r1`，设备档案 `user` build（Pixel 8） | 2026-10-01 13:32 | 一个 Google 账号（已脱敏）                                                                  |
| `12`       | —                                                                                       | —                | **缺**：宿主没有 Android 12 镜像（宿主访问不了 Docker Hub），需用户在目录中批准镜像并建实例 |
| `14`       | —                                                                                       | —                | **缺**：两个 stock A14 实例（56002、56003）处于停止状态                                     |
| `15`、`16` | —                                                                                       | —                | **缺**：镜像已在宿主上，但没有实例                                                          |

缺的版本在实例就绪后用同一命令补录，测试自动覆盖新目录。

## 每个文件

| 文件                                           | 内容                                                                                                                         |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `host-devices-l.bin`、`host-features.bin`      | host 查询的完整应答（`OKAY` + 4 位十六进制长度 + 文本）                                                                      |
| `shell-v2-*.bin`                               | `host:transport` 之后 `shell,v2,raw:` 服务的应答：服务 `OKAY` + shell v2 帧（stdout 1、stderr 2、exit 3）                    |
| `exec-getprop-sdk.bin`                         | `exec:` 的应答：服务 `OKAY` + 原始 stdout                                                                                    |
| `logcat-B-dump.bin`                            | `logcat -B -d -t 200`：服务 `OKAY` + 最后 200 条二进制记录，末尾三条是 SRFIXTURE（I、W、E，含一条 UTF-8）                    |
| `logcat-B-stream.bin`                          | `logcat -B -T 1` 流 6 s，期间写入一条 SRFIXTURE D 记录                                                                       |
| `sync-*.bin`                                   | `sync:` 之后单个请求的应答（不含前面两个 `OKAY`）：`LIST` / `LIS2` 到 `DONE`，`STAT` / `STA2` / `LST2`                       |
| `reverse-*.bin`                                | reverse 服务的应答（含服务 `OKAY`）：创建、重复创建失败、列出、删除、删除不存在、空列表                                      |
| `dumpsys-account.txt`、`scrcpy-server-log.txt` | 命令文本输出（已脱敏）                                                                                                       |
| `scrcpy-control-device-messages.bin`           | scrcpy 4.1 控制 socket 设备 → 主机方向：dummy byte、`ACK_CLIPBOARD(1)`、两条 `CLIPBOARD`（autosync 与 `GET_CLIPBOARD` 各一） |

## 录制时发现的设备行为

- **`logcat -B` 忽略 tag / 级别过滤参数**：带 `SRFIXTURE:V *:S` 也会输出整个缓冲区，所以 dump 用 `-t 200` 限量。native logcat 必须在 bridge 侧过滤（STF 的 adbkit 也是客户端过滤）。
- **Android 13 上 `logcat -B` 加 `-T` 什么都不输出**（`-T 1`、`-T 5`、`-b main` 都是 0 字节；文本模式 `-T` 与不带 `-T` 的 `-B` 都正常；Android 14 正常），所以 `13/logcat-B-stream.bin` 只有服务 `OKAY`。native logcat 不能依赖 `-B -T`。
- `STA2 /sdcard` 跟随符号链接返回目录，只有 `LST2` 与 v1 `STAT` 看得到符号链接。
- `reverse:list-forward` 的应答在服务 `OKAY` 之后直接是长度前缀文本；`reverse:forward` 成功时在第二个 `OKAY` 后附带长度前缀的端口号。

## 脱敏

- 文本输出：邮箱替换为 `user@example.com`，非回环 IPv4 替换为 `192.0.2.1`（TEST-NET-1）。
- 二进制录制：记录长度不能变，邮箱与非回环 IPv4 按原长度用 `x` 覆盖（`xxx.xxx.xx.xxx`）。
- `scan-fixtures.mjs` 独立扫描邮箱、非回环 IPv4、21 位 Google 账号 ID、JWT、`ya29.` token、40 位以上十六进制与 48 位以上 base64；命中即退出 1，只打印文件、偏移与规则，不打印命中内容。
