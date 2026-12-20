export const errorsZh = {
  controllerError: {
    unknown: "Controller 返回了未知错误。",
    UNAUTHORIZED: "凭据无效或没有访问权限。",
    SESSION_EXPIRED: "管理会话已过期，请重新登录。",
    CSRF_REJECTED: "请求校验失败，请刷新页面后重试。",
    CSRF_INVALID: "请求校验失败，请刷新页面后重试。",
    ORIGIN_REJECTED: "访问来源不受信任。",
    ORIGIN_NOT_ALLOWED: "访问来源不受信任。",
    HOST_NOT_ALLOWED: "请求主机不受信任。",
    PERMISSION_DENIED: "当前账号没有执行该操作的权限。",
    VALIDATION_FAILED: "请求格式不正确，请刷新页面后重试。",
    PASSWORD_CHANGE_REQUIRED: "请先设置管理密码。",
    CURRENT_PASSWORD_INVALID: "当前密码不正确。",
    INVALID_PASSWORD: "密码至少需要 8 个字符，且两次输入必须一致。",
    PASSWORD_ALREADY_CONFIGURED: "管理密码已经设置。",
    CREDENTIAL_STORE_UNAVAILABLE:
      "管理凭据暂时无法保存，请检查 Controller 数据库。",
    INVALID_DISPLAY_NAME: "实例名称无效，请使用 1–80 个字符。",
    CAPACITY_EXHAUSTED: "所选机型超过当前可分配资源，请查看下方逐项计算。",
    INSTANCE_BUSY: "实例正在执行其他操作。",
    INSTANCE_CLEANUP_PENDING:
      "该实例的数据还在清理中，清理完成后才能彻底删除。可在「清理数据」页查看进度，失败的清理可在那里重试。",
    STATE_CONFLICT: "实例当前状态不允许此操作。",
    CONTROL_SESSION_ACTIVE:
      "该实例正在远程使用中。请先在云手机管理或远程工作台点击“结束使用”，再停止实例。",
    AUTOMATION_JOB_ACTIVE:
      "该实例正被自动化作业占用。可以等待作业结束，或中止作业并接管。",
    LIFECYCLE_CONFLICT:
      "当前无法安全执行生命周期操作，请先结束远程使用并刷新状态后重试。",
    OPERATION_NOT_CANCELABLE: "该操作已进入不可取消阶段。",
    PUBLICATION_DISABLED: "设备发布功能当前已禁用。",
    IMAGE_REGISTRY_UNAVAILABLE: "暂时无法检查 Redroid 版本，请稍后重试。",
    IMAGE_DISCOVERY_UNAVAILABLE: "暂时无法读取本机 Docker 镜像。",
    IMAGE_PULL_UNAVAILABLE: "当前 Controller 不支持下载 Docker 镜像。",
    IMAGE_PULL_NOT_RUNNING: "下载任务已经结束，无需再次取消。",
    CONFIGURATION_UNCHANGED: "配置没有变化，无需提交。",
    QUOTA_SHRINK_REJECTED:
      "磁盘和 inode 配额只能扩容。要缩小配额，请改用“重置”并接受数据清理。",
    CATALOG_NOT_APPROVED: "所选网络配置未启用，请先在网络配置页启用后重试。",
    CATALOG_IN_USE: "该条目仍有关联实例，不能删除。",
    CATALOG_NOT_FOUND: "该镜像已不在镜像库中。",
    IMAGE_ALREADY_CATALOGED:
      "该镜像仍被「发布镜像」中的记录引用，请先删除那条记录，再清除本机文件。",
    IMAGE_REMOVE_CONFLICT: "本地镜像正在被容器使用，暂时无法清除。",
    IMAGE_TAG_UNAVAILABLE: "该 Redroid 版本已不可用，请重新检测。",
    INVALID_IMAGE_REFERENCE: "只允许下载检测到的官方 Redroid 镜像。",
    AUDIT_WRITE_FAILED: "操作日志写入失败，镜像下载未启动。",
  },
  // Codes the control channel sends on events without a message (03 §9.2).
  controlError: {
    SCREEN_ENCODER_UNAVAILABLE: "设备的视频编码器不可用，画面已降级为截图模式",
  },
  // Platform REST codes whose server message is Chinese only (03 §9.2).
  platformError: {
    REMOTE_ADB_PORT_EXHAUSTED: "远程 ADB 端口已用完，请联系管理员扩大端口范围",
  },
};

export const errorsEn = {
  controllerError: {
    unknown: "Controller returned an unknown error.",
    UNAUTHORIZED: "Invalid credentials or insufficient access.",
    SESSION_EXPIRED: "The admin session expired. Sign in again.",
    CSRF_REJECTED: "Request validation failed. Refresh the page and retry.",
    CSRF_INVALID: "Request validation failed. Refresh the page and retry.",
    ORIGIN_REJECTED: "The request origin is not trusted.",
    ORIGIN_NOT_ALLOWED: "The request origin is not trusted.",
    HOST_NOT_ALLOWED: "The request host is not trusted.",
    PERMISSION_DENIED: "This account cannot perform that action.",
    VALIDATION_FAILED: "The request format is invalid. Refresh and retry.",
    PASSWORD_CHANGE_REQUIRED: "Set an admin password first.",
    CURRENT_PASSWORD_INVALID: "The current password is incorrect.",
    INVALID_PASSWORD:
      "Use at least 8 characters, and make sure both entries match.",
    PASSWORD_ALREADY_CONFIGURED: "The admin password is already set.",
    CREDENTIAL_STORE_UNAVAILABLE:
      "Admin credentials could not be saved. Check the Controller database.",
    INVALID_DISPLAY_NAME: "Instance name is invalid. Use 1–80 characters.",
    CAPACITY_EXHAUSTED:
      "The selected profile exceeds allocatable capacity. See the per-resource estimate below.",
    INSTANCE_BUSY: "The instance is already running another operation.",
    INSTANCE_CLEANUP_PENDING:
      "This instance's data is still being cleaned up. Purge it after cleanup finishes. Check progress on the cleanup page; failed cleanups can be retried there.",
    STATE_CONFLICT: "The instance's current state does not allow this action.",
    CONTROL_SESSION_ACTIVE:
      "This instance is in remote use. End the session from Cloud phones or the workspace before stopping it.",
    AUTOMATION_JOB_ACTIVE:
      "An automation job holds this instance. Wait for it to finish, or abort the job and take control.",
    LIFECYCLE_CONFLICT:
      "A lifecycle action cannot run safely. End remote use, refresh status, then retry.",
    OPERATION_NOT_CANCELABLE: "This operation can no longer be canceled.",
    PUBLICATION_DISABLED: "Device publishing is currently disabled.",
    IMAGE_REGISTRY_UNAVAILABLE:
      "Redroid versions cannot be checked right now. Try again later.",
    IMAGE_DISCOVERY_UNAVAILABLE:
      "Local Docker images cannot be read right now.",
    IMAGE_PULL_UNAVAILABLE:
      "This Controller does not support pulling Docker images.",
    IMAGE_PULL_NOT_RUNNING: "The download already finished; nothing to cancel.",
    CONFIGURATION_UNCHANGED: "Configuration is unchanged; nothing to submit.",
    QUOTA_SHRINK_REJECTED:
      "Disk and inode quotas can only grow. To shrink them, reset the instance and accept data cleanup.",
    CATALOG_NOT_APPROVED:
      "The selected network profile is not enabled. Enable it on the networks page, then retry.",
    CATALOG_IN_USE:
      "This catalog entry still has linked instances and cannot be deleted.",
    CATALOG_NOT_FOUND: "This image is no longer in the library.",
    IMAGE_ALREADY_CATALOGED:
      "This image is still referenced by a published image record. Delete that record first, then remove the local files.",
    IMAGE_REMOVE_CONFLICT:
      "The local image is in use by a container and cannot be removed yet.",
    IMAGE_TAG_UNAVAILABLE:
      "This Redroid version is no longer available. Detect again.",
    INVALID_IMAGE_REFERENCE:
      "Only detected official Redroid images can be downloaded.",
    AUDIT_WRITE_FAILED:
      "The operation log could not be written, so the image download did not start.",
  },
  controlError: {
    SCREEN_ENCODER_UNAVAILABLE:
      "The device video encoder is unavailable; the screen fell back to snapshot mode",
  },
  platformError: {
    REMOTE_ADB_PORT_EXHAUSTED:
      "No remote ADB port is left; ask an administrator to widen the port range",
  },
};
