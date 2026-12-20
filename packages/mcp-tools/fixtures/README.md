# 夹具来源

`launcher-dump.xml` 是 2026-08-31 从 `redroid-host` 上一台真实实例
（`redroid-cloud/redroid:14.0.0-identity-r1`，1080×2400）通过
`adb exec-out uiautomator dump` 取得的原始输出，未经修改。

用真实输出而不是手写 XML，是因为手写的夹具只会包含作者已经想到的情况。
这一份里就有一个手写时不会想到的东西：25 个节点里只有 9 个是 Agent 用得上的，
其余全是布局脚手架——剪枝的价值正是由这个比例证明的。

**注意 `uiautomator dump` 必须以 shell 用户（`adb exec-out`）运行。**
以 root 运行（例如 `docker exec`）会静默产出空结果并返回 0，这一点在
2026-08-31 让人先误判过一次工具坏了。
