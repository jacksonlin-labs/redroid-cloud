---
name: Redroid Cloud
description: A unified shadcn/ui operations console for reDroid cloud phones — lifecycle, groups, bookings, remote control, automation and licensing.
colors:
  background: "oklch(0.985 0 0)"
  foreground: "oklch(0.145 0 0)"
  primary: "oklch(0.55 0.20 255)"
  primary-foreground: "oklch(0.99 0 0)"
  card: "oklch(1 0 0)"
  muted: "oklch(0.97 0 0)"
  muted-foreground: "oklch(0.50 0 0)"
  border: "oklch(0.90 0 0)"
  destructive: "oklch(0.577 0.245 27.325)"
rounded:
  control: "6px"
  card: "8px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "24px"
---

# Design System: Redroid Cloud

> 详细 UI 合同：docs/platform/02-UI与交互设计.md
>
> 本文是 **Web 控制台**的设计系统。移动端 App（Flutter，Material 3）有独立的 tokens 与组件库，见
> [移动端 UI 与交互设计 2.0](docs/mobile/commercial/02-UI与交互设计.md)。

## Creative North Star

“Calm Cloud Operations Console”：克制、精确、可信。设计继承 shadcn-admin 的
管理效率，用蓝色选择与焦点建立统一品牌；远程工作台把屏幕置于中心，管理面把状态
证据和操作影响置于中心。

已确认组合：

- 实例池：方向 A，高密度列表 + 右侧检查器；
- 实例详情：方向 C，生命周期与任务证据；
- 远程工作台：方向 B，屏幕中心 + 分区工具。

## 视觉

- 默认浅色，支持深色；
- 白色面板、中性底色、1px 边框、小圆角；
- 阴影极弱或不用，Dialog 通过 backdrop 分层；
- 蓝色只用于主要动作、选择、链接和 focus；
- 绿/黄/红只用于语义状态，并始终附带文字；
- 系统无衬线字体；机器 ID、serial、digest、端口用等宽字体；
- 禁止渐变文字、玻璃拟态、宽阴影、彩色侧边条和大圆角。

## shadcn/ui 实现护栏

- 页面先复用 `@/components/ui/*` 和现有共享业务组件，再考虑新增组件；新增封装必须仍以
  shadcn primitive 和主题 token 为基础，不能形成页面私有设计系统。
- 页面布局沿用统一 `PageHeader` 语言：Breadcrumb、`text-2xl font-bold tracking-tight` 标题、
  `text-muted-foreground` 描述，以及右侧标准 Button 操作。
- 数据集合使用统一 DataTable 或 `rounded-md border bg-card` 的 shadcn Table；表单使用
  Dialog/Sheet，危险确认使用 AlertDialog，loading/error/empty 使用 Skeleton/Alert/统一空状态。
- 只使用 `background`、`card`、`primary`、`muted`、`border`、`destructive` 等语义 token。
  业务页面禁止硬编码 hex 色、强制直角控件、黑色分割线和浏览器原生确认框。
- 视觉评审至少对比一个已验收的系统管理页，并覆盖浅色/深色、桌面/平板、loading/empty/error、
  focus 和危险确认。偏离本合同必须先更新 DESIGN/ADR 并获得评审，不能由单页自行决定。

## 信息架构

```text
总览
云手机：云手机管理 / ADB 连接 / 分组管理 / 预约管理（固定展开）
自动化：脚本 / 作业记录 / 定时计划 / Agent 任务 / 模型配置
镜像实例：Android设备 / Redroid镜像 / 硬件配置 / 网络配置 / 设备参数（固定展开）
系统管理：用户管理 / 角色权限 / 菜单管理 / 变更记录 / 登录日志 / 授权 / 移动端
账号菜单：设置 / API Token / 外观
```

控制会话由云手机检查器直接取得并进入工作台；任务、数据清理和操作记录在实例详情中按
实例加载。ADB 公钥、端点与设置合并在「ADB 连接」一页（`apps/web/src/components/layout/navigation-projection.ts`）。
以上隐藏页面保留独立路由用于深链和管理，但不占用主导航。

实体设备资产、账号额度和计费不进入导航。

## 标志性组件

### State Evidence Rail

Desired、Observed、Health、Publish（设备发布到 5038）、Control 和 Booking 分格展示，包含
来源和更新时间。unknown 不折算成正常。

### Instance Inspector

实例池行选择后打开右侧检查器。检查器展示状态、分组、预约、配置和当前会话；
只有条件收敛时提供“打开云手机”，取得会话成功后直接进入远程工作台。

### Remote Workspace

中央为设备屏幕，左侧为控制，右侧为 Apps/Clipboard/Shell/Logcat/File/Info，
底部为事件与错误。退出和释放固定可见。

### Impact Confirmation

reset/rebuild/delete/force release 展示精确目标、活动用户、控制会话影响、数据影响、
可恢复性和 operation。危险按钮使用完整动作名，不只写“确定”。

## 交互原则

- 行选择不直接执行高风险动作；
- 长操作返回并跟踪真实 operation；
- 分组冲突在表单内展示具体设备/时间/分组/owner；
- group delete 永不附带 instance delete；
- 工作台失焦、只读、owner 不匹配或 released 时不发送输入；
- Toast 只承载轻结果；需要决策的错误使用页面内 Panel/Dialog；
- loading、empty、filtered empty、error、forbidden、stale、degraded、reconnecting
  是必备状态。

## Accessibility

目标 WCAG 2.2 AA：

- 键盘可完成核心流程；
- focus 可见且 Dialog 正确归还；
- 状态不只靠颜色；
- 异步任务、断线和强制释放可被辅助技术感知；
- 200% 缩放和常用平板宽度可完成管理；
- 尊重 reduced motion；
- 远程工作台始终保留可访问的释放出口。

## Anti-references

- 通用 SaaS 指标卡片拼盘；
- terminal/cyberpunk 装饰；
- 伪造 telemetry 或静态“成功”；
- 视觉复制已退役的 STF Angular UI；
- 同时挂载所有高成本远程流；
- 用隐藏按钮替代后端授权；
- 为了界面简洁删除设备业务路径（能力删除需 Feature Ledger 与 ADR）；
- 在状态未知时给出乐观成功。
