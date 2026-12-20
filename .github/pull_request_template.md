## 改了什么 / What changed

<!-- 关联的 Issue / Related issue: #... -->

## 怎么验证的 / How it was verified

<!-- 贴出验收命令与真实输出；涉及设备行为的改动请写明在哪个 Android 版本的 reDroid 上验证。
     Paste the commands you ran and their real output; for device behaviour, name the reDroid Android version. -->

## 检查清单 / Checklist

- [ ] `pnpm run check:platform` / `check:bridge` / `make test` / `mobile/tool/check.sh` 中与本改动相关的已通过
- [ ] 没有破坏 [AGENTS.md](../AGENTS.md) 的架构不变量（单一 ADB 数据面、权限在列表层过滤、设备操作全审计）
- [ ] 用户可见的行为变化已同步到 README / INSTALL / docs
- [ ] 没有提交密钥、证书、内网地址或个人信息
