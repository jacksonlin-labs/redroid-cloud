# Redroid Python SDK

`httpx` 客户端，建在 Platform REST 之上（Bearer session + `/mcp`），不在本机 spawn `adb`。

```bash
pip install -e sdk/python
```

## 快速开始

```python
from redroid import Client

client = Client.from_token("https://platform.example", api_token)
d = client.lease("instance-1")
d(text="登录").click()
d.release()
job = client.submit_job(["instance-1"], {"type": "screenshot.capture"})
job.wait()
print(job.status, job.artifacts())
```

**先 `release()` 再提交作业。** 自动化让位于人：你还持有租约的设备，作业任务会以
`DEVICE_BUSY` 失败。

登录走 `POST /api/v1/auth/api-token-session`（与 CLI / T24 CI 同一条路）。
租约与选择器走 `POST /mcp` 的 `lease_device` / `click_element`。
作业走 `/api/v1/automation/jobs`，终态后再下载产物。

示例脚本：`examples/click_login.py`（`REDROID_BASE_URL` / `REDROID_API_TOKEN` / `REDROID_INSTANCE_ID`；
可选 `REDROID_CLICK_TEXT` 替换默认的「登录」，`REDROID_INSECURE=1` 用于自签证书的测试环境）。

自签证书的环境，自己传入 HTTP 客户端：`Client.from_token(url, token, http=httpx.Client(verify=False))`。

## 从 uiautomator2 / lamda 迁移

| uiautomator2 / lamda | Redroid SDK |
| --- | --- |
| `d = u2.connect(serial)` / `d = Device("host:port")` | `d = Client.from_token(url, token).lease(instance_id)` |
| `d(text="登录").click()` | `d(text="登录").click()` |
| `d(resourceId="id").set_text("a")` | `d(resourceId="id").set_text("a")` |
| `d(text="A").child(text="B").click()` | `d(text="A").child(text="B").click()` |
| `d(text="x").exists` | `d(text="x").exists()` |
| `d.wait_timeout = 10` | `d(text="x").click(timeout_ms=10_000)` |
| 本机 `adb connect` 再跑 u2 | 不要。选择器经平台 MCP；数据面仍是 bridge 的 ADB |
| 坐标 `d.click(x, y)` | 不要。用选择器；坐标只留给 `tap` 这类明确的像素工具 |

选择器字段与 MCP 平铺参数一致：`text` / `textContains` / `resourceId` / `description` / `className` / `packageName` / `index` / `child` / `sibling`。

## 作业

```python
job = client.submit_job(
    ["instance-1", "instance-2"],
    {"type": "app.launch", "packageName": "com.android.settings"},
    idempotency_key="ci-1",
)
job.wait()
bytes = job.download_artifact(job.artifacts()[0]["id"])
```

A 期动作与平台 `batchActionSchema` 相同：`app.install` / `app.uninstall` / `app.launch` / `app.stop` / `file.push` / `settings.set` / `screenshot.capture` / `device.reboot`。

## 测试

```bash
python3 -m venv .venv
.venv/bin/pip install -e ".[dev]"
.venv/bin/pytest
```
