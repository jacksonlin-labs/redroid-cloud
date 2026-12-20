# 远程 ADB 夹具（SR-T24）

`src/remote-adb/` 的线协议与认证测试用的真实字节。

**`test-adbkey` 是仅供测试的私钥**，由 `adb keygen` 在 Mac 上生成，不登记到任何环境、不用于任何设备。不要把它当作真实密钥使用，
也不要把真实密钥放进这个目录。

| 文件 | 内容 |
| --- | --- |
| `test-adbkey`、`test-adbkey.pub` | 测试密钥对（2048 位；公钥注释改为 `sr-t24-test-only@fixture`） |
| `connect-client.bin` | 真实 `adb connect`（platform-tools 37.0.1）发出的全部字节：`CNXN`、`AUTH(SIGNATURE)`、`AUTH(RSAPUBLICKEY)` |
| `token.bin` | 录制时设备侧给出的固定 token（字节 `0x00`–`0x13`） |
| `signature.bin` | 客户端用测试私钥对该 token 的签名（即 `connect-client.bin` 中第一个 `AUTH(SIGNATURE)` 的数据） |

## 录制

用 `scripts/stf-retirement/adb-capture-proxy.mjs` 冒充设备，客户端用一个只装了测试密钥的独立 adb server 连接（命令见脚本头部注释）。
adb 不读 `adbkey.pub` 里的注释，而是发送 `$LOGNAME@$HOSTNAME`，所以录制时这两个变量设为中性值，录制结果里没有本机的用户名与主机名。
