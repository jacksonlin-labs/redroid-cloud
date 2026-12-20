# Redroid Cloud API 与实时控制协议

> 状态：目标合同草案；Phase 0/1 先冻结 shared schema 和 OpenAPI，再实现
> 外部基路径：`/api/v1`
>
> **2026-10-04 注**：设备数据面已按 ADR-021 从已退役的 STF 换成 Bridge 自研。
> 对外协议（本文 §3–§10、§12 的路径、字段、错误码、审计动作）只增不改，`STF_*` 错误码、`stf.*` 审计动作与特性开关保持原名；
> §11 的 Bridge 内部合同已改写为现行接口，增量见 stf-retirement/03。

## 1. API 原则

- Web 只访问 Platform API 和同源 Control WebSocket；
- Platform API 是显式 BFF，不提供任意代理；
- 所有输入使用 Zod/OpenAPI 校验，所有响应使用稳定 DTO；
- Controller 长操作继续返回 operation，不包装成同步成功；
- STF 冲突、占用和 unsupported 是业务结果，不改成模糊 500；
- mutation 要求会话、权限、资源关系、CSRF、Origin 和幂等；
- 每个响应返回 request/correlation，聚合事实带 source timestamp；
- binary screen、文件下载和 APK 上传使用流式通道，不塞入 JSON base64。

## 2. HTTP 约定

### 2.1 成功响应

```json
{
  "data": {},
  "meta": {
    "requestId": "req_...",
    "correlationId": "cor_..."
  }
}
```

列表：

```json
{
  "data": [],
  "pagination": {
    "page": 1,
    "pageSize": 20,
    "total": 0
  },
  "meta": {
    "requestId": "req_...",
    "correlationId": "cor_..."
  }
}
```

不同时使用 offset 和 page 语义。Platform API 统一 page/pageSize；Controller
client 内部适配其 limit/offset。

### 2.2 错误响应

```json
{
  "error": {
    "code": "CONTROL_SESSION_ACTIVE",
    "message": "实例当前由另一会话控制",
    "details": {
      "instanceId": "ins-...",
      "sessionId": "cs_..."
    },
    "retryable": false
  },
  "meta": {
    "requestId": "req_...",
    "correlationId": "cor_..."
  }
}
```

`message` 是安全的人类提示，`code` 是稳定程序合同。外部原始 stack、SQL、STF
token、路径或凭据不得进入 details。

### 2.3 通用 Header

请求：

```text
X-CSRF-Token: <mutation only>
Idempotency-Key: <required for create/high-risk mutation>
If-Match: <optional resource version>
Accept-Language: zh-CN
```

响应：

```text
X-Request-ID
X-Correlation-ID
Cache-Control
Retry-After
ETag
```

客户端提供的 request ID 只作为候选，Gateway/API 必须验证格式或重生成。

## 3. 认证 API

```text
POST   /api/v1/auth/login
POST   /api/v1/auth/logout
GET    /api/v1/auth/session
POST   /api/v1/auth/change-password
POST   /api/v1/auth/step-up
GET    /api/v1/profile
PATCH  /api/v1/profile
GET    /api/v1/navigation
GET    /api/v1/permissions
```

登录成功：

- 设置 HttpOnly session cookie；
- 响应返回 profile、permissions、menus、CSRF token 和 session expiry；
- 不返回 accessToken/refreshToken；
- 强制改密时只返回受限 profile 与 `passwordChangeRequired=true`。

生产默认没有 `register`、开发 OTP 或返回 demo credential 的端点。

## 4. 实例与实例池 API

```text
GET    /api/v1/pool/instances
GET    /api/v1/instances
POST   /api/v1/instances
GET    /api/v1/instances/{instanceId}
PATCH  /api/v1/instances/{instanceId}
GET    /api/v1/instances/{instanceId}/operations
GET    /api/v1/instances/{instanceId}/groups
GET    /api/v1/instances/{instanceId}/bookings
POST   /api/v1/instances/{instanceId}/actions/{action}
POST   /api/v1/instances/{instanceId}/lease/renew
```

首期直接映射当前 Controller 的 `action` allowlist：

```text
start | stop | reset | rebuild | delete
```

不允许把 action 当成任意字符串透传。delete 可保留 HTTP DELETE 表达，但为了与
Controller operation 统一，外部平台推荐 action endpoint。Controller 当前会产生
自动 `reclaim` operation，但没有人工 reclaim action；如后续提供管理员人工回收，
必须先补 Controller OpenAPI/状态机合同，不能由 Platform API 用 reset/delete 拼装。

### 4.1 生命周期请求

```json
{
  "confirm": {
    "target": "ins-...",
    "reason": "计划重建"
  },
  "forceControlRelease": false,
  "parameters": {
    "resetData": true
  }
}
```

- start/普通 stop 可不要求 target 输入；
- reset/rebuild/delete 必须精确 target；
- `forceControlRelease=true` 需要额外权限和 step-up；
- Platform API 先处理 control barrier，再调用 Controller；
- 响应返回 platform operation 和 controller operation 引用。

### 4.2 Controller 映射

| Platform API                                             | Controller API                                 |
| -------------------------------------------------------- | ---------------------------------------------- |
| `GET /instances`                                         | `GET /api/v1/instances` + STF batch status     |
| `POST /instances`                                        | `POST /api/v1/instances`                       |
| `GET /instances/{id}`                                    | `GET /api/v1/instances/{id}` + STF status      |
| `PATCH /instances/{id}`                                  | `PATCH /api/v1/instances/{id}`                 |
| `PATCH /instances/{id}/configuration`                    | `PATCH /api/v1/instances/{id}/configuration`   |
| `POST .../actions/{start\|stop\|reset\|rebuild\|delete}` | `POST /api/v1/instances/{id}/actions/{action}` |
| `POST .../lease/renew`                                   | `POST /api/v1/instances/{id}/lease/renew`      |
| `GET .../operations`                                     | `GET /api/v1/instances/{id}/operations`        |

Platform API 不解析 Controller SQLite。

### 4.3 配置调整

`PATCH /instances/{id}/configuration` 调整已创建实例的硬件、网络和发布配置。请求体是
`{ expectedUpdatedAt, acknowledgeImpact, patch }`：`patch` 只带要修改的字段，省略的
字段保持不动。

- 权限 `cloud:instance:reconfigure`；
- `acknowledgeImpact` 必须为 `true`，前端在展示变更影响后才发送；
- 与危险生命周期动作一样先过 control barrier：重建容器和 unpublish 都会中断远程
  控制会话，因此存在活跃会话时直接拒绝；
- Controller 把配置写入和承载它的 operation 放在同一个事务提交，响应返回调整后的
  完整配置、变更分类和 operation 引用；只改 STF 发布且实例已停止时没有 operation。

可调参数、约束和错误码见实例配置调整。

## 5. 分组与预约 API

### 5.1 分组

```text
GET    /api/v1/groups
POST   /api/v1/groups
GET    /api/v1/groups/{groupId}
PATCH  /api/v1/groups/{groupId}
DELETE /api/v1/groups/{groupId}

GET    /api/v1/groups/{groupId}/devices
POST   /api/v1/groups/{groupId}/devices
DELETE /api/v1/groups/{groupId}/devices/{instanceId}

GET    /api/v1/groups/{groupId}/members
POST   /api/v1/groups/{groupId}/members
DELETE /api/v1/groups/{groupId}/members/{userId}

POST   /api/v1/groups/{groupId}/preflight
POST   /api/v1/groups/{groupId}/actions/ready
```

创建/更新 DTO：

```json
{
  "name": "Android 14 回归组",
  "class": "weekly",
  "state": "pending",
  "schedule": {
    "startAt": "2026-08-10T01:00:00Z",
    "stopAt": "2026-08-10T05:00:00Z",
    "repetitions": 4,
    "displayTimeZone": "Asia/Singapore"
  },
  "instanceIds": ["ins-..."],
  "memberUserIds": ["uuid"]
}
```

协议保留 STF 枚举 `quaterly`。`displayTimeZone` 只用于 UI/审计，STF 时间使用 UTC。

冲突：

```json
{
  "error": {
    "code": "GROUP_SCHEDULE_CONFLICT",
    "message": "设备与已有分组时间冲突",
    "details": {
      "conflicts": [
        {
          "instanceId": "ins-...",
          "stfSerial": "127.0.0.1:56000",
          "startAt": "2026-08-10T02:00:00Z",
          "stopAt": "2026-08-10T03:00:00Z",
          "groupId": "stf-group-id",
          "groupName": "已有预约",
          "ownerLabel": "用户 A"
        }
      ]
    },
    "retryable": false
  }
}
```

### 5.2 预约

```text
GET    /api/v1/bookings
POST   /api/v1/bookings
GET    /api/v1/bookings/{bookingId}
PATCH  /api/v1/bookings/{bookingId}
DELETE /api/v1/bookings/{bookingId}
POST   /api/v1/bookings/preflight
```

Booking 是 STF transient group 的领域视图。首期不创建独立预约事实表；booking ID
可映射 STF group ID。

## 6. 控制会话 API

```text
GET    /api/v1/control-sessions
POST   /api/v1/control-sessions
GET    /api/v1/control-sessions/{sessionId}
POST   /api/v1/control-sessions/{sessionId}/ticket
POST   /api/v1/control-sessions/{sessionId}/heartbeat
DELETE /api/v1/control-sessions/{sessionId}
POST   /api/v1/control-sessions/{sessionId}/actions/force-release
```

创建：

```json
{
  "instanceId": "ins-...",
  "mode": "control",
  "requestedCapabilities": ["screen", "input", "clipboard", "apps", "shell"]
}
```

成功：

```json
{
  "data": {
    "id": "cs_...",
    "status": "active",
    "instance": {
      "id": "ins-...",
      "displayName": "Android 14 · QA",
      "stfSerial": "127.0.0.1:56000"
    },
    "capabilities": {
      "screen": "supported",
      "input": "supported",
      "bluetooth": "unsupported"
    },
    "ticket": {
      "value": "<shown once>",
      "expiresAt": "2026-08-09T10:00:30Z"
    }
  }
}
```

ticket 只能在创建或显式刷新时显示一次，不写 Web 日志或 store。

## 7. Control WebSocket

### 7.1 连接

```text
wss://platform.example/ws/v1/control/{sessionId}?ticket=<one-time-ticket>
Sec-WebSocket-Protocol: redroid-control-v1
```

Gateway 将路径转给 STF Bridge。Bridge 向 Platform API 或签名 grant 校验：

- ticket hash、未消费、未过期；
- 当前 web session/user；
- session ID、instance、capability；
- authz version 和 session status。

成功握手后立刻消费 ticket。ticket 不支持重放；网络重连需重新申请。

### 7.2 消息类型

Text frame 使用 JSON：

```json
{
  "id": "msg_...",
  "type": "input.key",
  "payload": {
    "key": "home",
    "action": "press"
  }
}
```

服务端事件：

```json
{
  "type": "session.ready",
  "payload": {
    "sessionId": "cs_...",
    "capabilities": {},
    "screen": {
      "width": 1080,
      "height": 1920,
      "rotation": 0
    }
  }
}
```

```json
{
  "replyTo": "msg_...",
  "type": "command.ack",
  "payload": {
    "accepted": true
  }
}
```

```json
{
  "replyTo": "msg_...",
  "type": "command.error",
  "error": {
    "code": "CAPABILITY_UNSUPPORTED",
    "message": "当前 Android 实例不支持该能力"
  }
}
```

Binary frame 仅用于 negotiated screen stream；frame 格式（v2：H.264 或 JPEG，见 stf-retirement/03 §5）封装在
`packages/redroid-contract` 与 Web screen client 中，测试数据来自 LAN 录制的 fixture（STF 时期的 frame 已随 STF 退役）。APK、文件和日志导出不复用 binary screen frame。

#### 7.2.1 画面格式协商（ADR-021，SR-T15）

以下全部是可选字段或枚举扩展，旧客户端与旧 bridge 互通不受影响（zod 契约见
`packages/redroid-contract/`）：

- `session.ready.payload.screenFormats`：bridge 能发的格式，`["video/h264", "image/jpeg"]` 的子集，至少一项。
  **缺省表示只有 `image/jpeg`**（STF 后端，或尚未升级的 bridge）。
- `screen.configure.payload.format`：`"image/jpeg"`（默认，旧客户端只会发这个）或 `"video/h264"`。
  客户端只能请求 `screenFormats` 中出现的格式；ack payload 为 `{ "format": <实际采用的格式> }`。
- `screen.control.payload`：除 `state` 外可带 `width`、`height`（当前画面尺寸，旋转后更新）与
  `mode`（`video` / `degraded`）。`degraded` 表示编码器不可用，画面降级为截图帧。
- `screen.error.payload`：除 `code` 外可带 `retryable`。新增稳定错误码 `SCREEN_ENCODER_UNAVAILABLE`
  （「设备的视频编码器不可用，画面已降级为截图模式」）。
- `adb-key.confirmation-required.payload`：可带 `publicKey`（≤ 1024 字符）与 `remoteAddress`，用于在确认框里预填。
- `shell.command` 的 ack 可带 `exitCode: number | null`。

Binary frame 按首字节分派：

| 首字节 | 含义 |
| --- | --- |
| `0x02` | binary frame v2：一个 H.264 视频包（下表） |
| `0xFF` / `0x89` | JPEG / PNG 图片帧（STF，或降级模式） |
| 其他 | 丢弃并计数 |

binary frame v2（所有整数大端）：

| 偏移 | 长度 | 字段 | 说明 |
| --- | --- | --- | --- |
| 0 | 1 | `version` | 固定 `0x02` |
| 1 | 1 | `flags` | bit0 = 配置包（SPS/PPS），bit1 = 关键帧，其余为 0 |
| 2 | 2 | `reserved` | 0 |
| 4 | 4 | `width` | 当前视频宽 |
| 8 | 4 | `height` | 当前视频高 |
| 12 | 8 | `pts` | 微秒（scrcpy 原值） |
| 20 | n | `payload` | H.264 Annex-B |

### 7.3 命令 allowlist

```text
session.ping
screen.configure
input.touch
input.key
input.text
device.rotate
clipboard.get
clipboard.set
url.open
app.launch
app.stop
app.uninstall
shell.open
shell.input
shell.resize
shell.close
logcat.start
logcat.stop
port-forward.apply
port-forward.remove
device.reboot
```

每个命令有独立 schema、权限和 capability。未知 `type` 返回
`PROTOCOL_MESSAGE_UNSUPPORTED`，不原样传 STF。

### 7.4 心跳与背压

- WS ping/pong 检测连接；
- 远程工作台每 15 秒发送 Platform control heartbeat；Bridge 在活动 WS 的授权复验中也更新
  权威心跳，避免后台标签页计时器节流误回收仍在使用的会话；
- 用户离开工作台但仍停留在已登录的平台页面时，平台继续维持其自有活动会话；浏览器关闭、
  退出登录或失去授权后不再续期，由 90 秒 heartbeat/reconcile 边界安全释放；
- STF provider 使用 24 小时最大兜底租约，不能早于健康的 Platform 会话抢先释放设备；
- 屏幕帧允许丢弃旧帧，输入命令不允许无声丢弃；
- Shell/Logcat 有 bounded buffer，客户端过慢时暂停/截断并发事件；
- 超过限制返回 `BACKPRESSURE_LIMIT`；
- session release 后 Bridge 立即拒绝所有新命令。

## 8. 流式 HTTP

```text
POST /api/v1/control-sessions/{id}/apps:install
GET  /api/v1/control-sessions/{id}/files:download?path=...
GET  /api/v1/control-sessions/{id}/logcat:export
GET  /api/v1/control-sessions/{id}/screenshots/{shotId}
```

要求：

- APK MIME、扩展名、magic、大小和上传时长限制；
- 文件 path 作为 schema 字段传 Bridge，不拼 shell；
- 下载使用安全 Content-Disposition；
- 客户端取消时中止 upstream；
- 传输进度使用 SSE/WS 事件或可查询 operation；
- 文件内容不进入平台 audit/log。

## 9. Catalog、任务与系统 API

```text
GET/POST/PATCH  /api/v1/catalog/images...
GET/POST/PATCH  /api/v1/catalog/specs...
GET/POST/PATCH  /api/v1/catalog/networks...
POST            /api/v1/catalog/image-pulls

GET              /api/v1/operations
GET              /api/v1/operations/{operationId}
POST             /api/v1/operations/{operationId}/cancel
GET              /api/v1/cleanup-records
POST             /api/v1/cleanup-records/{id}/requeue

GET              /api/v1/dashboard
GET              /api/v1/system/health
GET              /api/v1/system/inventory
POST             /api/v1/system/reconcile
GET              /api/v1/audit-events
```

Platform operation DTO 声明 `provider=platform|controller` 和 external operation ID，
Web 可统一展示但不改写两类状态。

## 10. 用户与系统管理 API

```text
GET    /api/v1/users
POST   /api/v1/users/{id}/actions/reset-password
POST   /api/v1/users/{id}/actions/disable
GET    /api/v1/roles
PATCH  /api/v1/roles/{id}
GET    /api/v1/permissions
GET    /api/v1/menus
PATCH  /api/v1/menus/{id}
/api/v1/settings
/api/v1/api-tokens
/api/v1/adb-public-keys
/api/v1/audit-events
/api/v1/login-events
```

Phase 1 只实现上列 user reset/disable 与最小 role/menu mutation；其余路径是后续目标。
管理员重置只返回一次临时密码并强制改密，重置/禁用撤销目标全部 web session；角色授权
变化增加受影响用户 `authz_version`。所有 mutation 使用严格非空 schema、Origin/Host、
session、CSRF、permission 与 audit/outbox，不接受空 body 表示“全部删除”。

登录前同时预占账号哈希与来源 IP 哈希桶以保护 Argon2 容量。凭据失败保留两个计数；登录
成功以同一数据库锁顺序清除账号桶并撤销本次 IP 预占，但不清除该 IP 之前的失败历史或
既有有效封禁。禁用用户时，PostgreSQL transaction advisory lock 串行检查有效
`super_admin` 数量；最后一个可用超级管理员必须以 `LAST_SUPER_ADMIN_REQUIRED`/409 拒绝。
生产 bootstrap seed 交付的管理员口令必须写入 `passwordChangeRequired=true`；首次登录只允许
访问 profile/session 与改密路径，成功改密后撤销全部 bootstrap session。重复 seed 同样视为
凭据重置并重新强制轮换，不得静默留下长期初始口令。

## 11. Bridge 内部合同

仅回环、服务间认证：Platform → Bridge 用 `Authorization: Bearer <REDROID_BRIDGE_SERVICE_KEY>`
（平台侧配置为 `REDROID_CLOUD_BRIDGE_KEY`），Bridge → Platform 用同一把密钥。

Bridge 提供（`apps/redroid-bridge/src/server.ts`）：

```text
GET    /health                                              # 5038 host:version 探活
GET    /internal/v1/capabilities                            # 后端组合、远程 ADB 端口段
GET    /internal/v1/devices
GET    /internal/v1/devices/{serial}
POST   /internal/v1/devices:batch-status
POST   /internal/v1/control-sessions/{controlSessionId}:teardown
GET    /internal/v1/remote-adb/endpoints
PUT    /internal/v1/remote-adb/endpoints/{controlSessionId}
DELETE /internal/v1/remote-adb/endpoints/{controlSessionId}
```

Platform 提供给 Bridge（`apps/platform-api/src/app.ts`）：

```text
POST   /internal/v1/control-tickets:consume
POST   /internal/v1/control-sessions:validate
POST   /internal/v1/control-actions:audit
POST   /internal/v1/remote-adb:keys
POST   /internal/v1/remote-adb:audit
POST   /internal/v1/control-sessions/{controlSessionId}/remote-adb:open
DELETE /internal/v1/control-sessions/{controlSessionId}/remote-adb:open
```

Bridge 不暴露其内部端点给浏览器：LAN 网关只把 `/ws/v1/control/`、`/bridge/v1/control/` 与 `/bridge/v1/service/content/`（仅 GET）转给 Bridge，其余 `/bridge/v1/service/` 返回 403，`/internal/` 不路由。
内部 DTO 由 `packages/redroid-contract` 校验，平台严格解析，因此平台与 Bridge 同版本发布；日志中不出现 token 与内容字段。

（历史，STF 已退役：STF 时期这里还有 `control-sessions` acquire / release / force-release、`identities:ensure`、
`adb-keys`、`groups` 与 `bookings` 路由。分组预约在 2026-08-25 迁到平台，其余在 SR-T37 删除，访问返回 404。）

## 12. 稳定错误码

### 12.1 认证与授权

```text
AUTH_REQUIRED
SESSION_EXPIRED
SESSION_REVOKED
CSRF_INVALID
ORIGIN_NOT_ALLOWED
PERMISSION_DENIED
RESOURCE_NOT_VISIBLE
STEP_UP_REQUIRED
RATE_LIMITED
CURRENT_PASSWORD_INVALID
PASSWORD_REUSE_FORBIDDEN
USER_NOT_FOUND
USER_SELF_DISABLE_FORBIDDEN
LAST_SUPER_ADMIN_REQUIRED
ROLE_NOT_FOUND
ROLE_PROTECTED
MENU_NOT_FOUND
```

### 12.2 实例与 Controller

```text
INSTANCE_NOT_FOUND
INSTANCE_NOT_READY
INSTANCE_BUSY
LIFECYCLE_CONFLICT
CAPACITY_EXHAUSTED
CONTROLLER_UNAVAILABLE
CONTROLLER_OPERATION_FAILED
CONTROL_SESSION_ACTIVE
```

### 12.3 STF、分组与控制

```text
STF_UNAVAILABLE
STF_DEVICE_NOT_PRESENT
STF_DEVICE_NOT_READY
STF_DEVICE_IN_USE
STF_OWNER_MISMATCH
GROUP_NOT_FOUND
GROUP_PROTECTED
GROUP_SCHEDULE_CONFLICT
GROUP_ACTIVE_BOOKING
SHADOW_IDENTITY_UNAVAILABLE
CAPABILITY_UNSUPPORTED
CONTROL_TICKET_INVALID
CONTROL_TICKET_EXPIRED
CONTROL_TICKET_REPLAYED
CONTROL_SESSION_NOT_ACTIVE
BRIDGE_UNAVAILABLE
BACKPRESSURE_LIMIT
PROTOCOL_MESSAGE_UNSUPPORTED
```

### 12.4 通用

```text
VALIDATION_FAILED
IDEMPOTENCY_CONFLICT
RESOURCE_VERSION_CONFLICT
RATE_LIMITED
FEATURE_DISABLED
UPLOAD_INVALID
TRANSFER_TOO_LARGE
TRANSFER_CANCELED
EXTERNAL_STATE_UNKNOWN
RECONCILE_REQUIRED
INTERNAL_ERROR
```

### 12.5 授权

```text
LICENSE_INSTANCE_LIMIT
LICENSE_MOBILE_DEVICE_LIMIT
LICENSE_FEATURE_DISABLED
LICENSE_EXPIRED
LICENSE_SIGNATURE_INVALID
LICENSE_DEPLOYMENT_MISMATCH
MOBILE_TRUST_UNAVAILABLE
MOBILE_PAIRING_INVALID
MOBILE_PAIRING_LIMIT
```

## 13. 超时与重试

| 操作                          |   超时 | 自动重试                |
| ----------------------------- | -----: | ----------------------- |
| Platform 普通查询             |  5–15s | GET 有界重试            |
| Controller lifecycle schedule |    15s | 幂等 key 下可重试       |
| Controller operation          |   异步 | worker/polling          |
| STF device/group query        |     5s | GET 有界重试            |
| STF acquire/release           | 10–30s | 先读 owner 再决定       |
| group write                   |    15s | timeout 后 read-confirm |
| WS handshake                  |    10s | 新 ticket 重连          |
| APK/file                      | 配置化 | 不盲目自动重传 mutation |

重试策略在服务端统一，Web 不对非幂等请求做通用 Axios 自动重试。

## 14. 合同门禁

- 所有 route 从 Zod 生成 OpenAPI；
- Web/Platform/Bridge 使用 shared package，不复制 DTO；
- Controller client 由 `api/openapi.yaml` 生成并有 adapter tests；
- STF v3.7.9 fixture 覆盖成功、404、403、409、503、timeout 和畸形响应；
- WebSocket command schema fuzz/unknown-message test；
- contract breaking change 有版本与迁移窗口；
- 文档示例通过 schema test，不能长期与实现漂移。
