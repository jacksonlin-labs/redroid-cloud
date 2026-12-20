# 安全策略

## 报告漏洞

请**不要**在公开 Issue 里报告安全问题。使用 GitHub 的
[私密漏洞报告](https://github.com/jacksonlin-labs/redroid-cloud/security/advisories/new)，写明：

- 受影响的版本（平台发布号，例如 `redroid-cloud-1.3.0`，或 App 版本）；
- 复现步骤或概念验证；
- 你判断的影响范围。

我们会在 7 天内确认收到，并在修复发布后致谢（如果你愿意署名）。

## 支持范围

只为最新发布版本提供安全修复。Redroid Cloud 设计为部署在内网或 VPN 后面，
对外只开放 HTTPS（443）、App 串流（UDP 40000）和按需打开的远程 ADB 端口；
把管理后台直接暴露到公网不在支持的部署方式之内。
