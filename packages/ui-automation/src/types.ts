export interface Selector {
  text?: string;
  textContains?: string;
  textMatches?: string; // JS 正则源码字符串
  resourceId?: string;
  description?: string;
  descriptionContains?: string;
  descriptionMatches?: string;
  className?: string;
  packageName?: string;
  clickable?: boolean;
  enabled?: boolean;
  checkable?: boolean;
  scrollable?: boolean;
  /** 同时命中多个时取第几个，0 基。默认 0；负数从末尾取。 */
  index?: number;
  /** 在命中节点的子树里继续匹配。 */
  child?: Selector;
  /** 在命中节点的同级里继续匹配。 */
  sibling?: Selector;
  /**
   * OCR 文本来源（ocr:text）。不是 dump 树上的 text；要对截图做 OCR。
   * 与 dump 字段互斥，由 ocr.waitFor / find_ocr 使用。
   */
  ocr?: {
    text?: string;
    textContains?: string;
    textMatches?: string;
  };
}

export interface UiElement {
  text: string;
  resourceId: string;
  contentDesc: string;
  className: string;
  packageName: string;
  bounds: { x1: number; y1: number; x2: number; y2: number };
  centerX: number;
  centerY: number;
  clickable: boolean;
  enabled: boolean;
  checkable: boolean;
  checked: boolean;
  scrollable: boolean;
  selected: boolean;
  /** 从根到该节点的下标路径，用于稳定定位与调试。 */
  path: readonly number[];
}

export interface UiNode extends UiElement {
  children: readonly UiNode[];
}

export interface UiTree {
  rotation: number;
  children: readonly UiNode[];
}

export interface UiDriverOptions {
  timeoutMs?: number; // 默认 10_000
  intervalMs?: number; // 首次间隔，默认 300，指数退避到 2_000
}

export interface ForegroundApp {
  packageName: string;
  activity: string;
}

export interface DeviceUiState {
  screenOn: boolean;
  locked: boolean;
}

export interface NotificationSummary {
  packageName: string;
  key: string;
  title: string;
  text: string;
}

/** dumpsys 里 Toast 文案不是稳定字段；有 message= 就带上，否则 text 为空。 */
export interface LastToast {
  packageName: string;
  text: string;
}
