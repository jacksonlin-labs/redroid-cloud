/**
 * The two things a tool needs, expressed as interfaces this package never
 * implements.
 *
 * Transports live in `apps/cli` and `apps/platform-api` — and have to, since
 * `packages/` may not depend on `apps/`. Both adapters, plus UiDriver, share
 * this shape so there is still only one device data plane: ADB.
 */

export interface DeviceSummary {
  id: string;
  displayName: string;
  state: string;
  /** Present once the instance has a device profile. */
  model?: string;
  /** The lease this session holds on the device, when it holds one. */
  leased: boolean;
}

export interface DeviceLease {
  instanceId: string;
  displayName: string;
  controlSessionId: string;
  /** `host:port` for `adb connect`. */
  endpoint: string;
  expiresAt: string | null;
}

/** What the platform does: find devices, take one, give it back. */
export interface PlatformPort {
  listDevices(): Promise<DeviceSummary[]>;
  lease(instanceRef: string): Promise<DeviceLease>;
  release(instanceRef: string): Promise<void>;
  /** The leases this process took and has not released. */
  heldLeases(): DeviceLease[];
}

export interface ShellResult {
  stdout: string;
  exitCode: number;
}

/**
 * What a leased device does. Everything here is reachable over plain ADB once
 * the lease is open, which is why the stdio server needs no second data plane:
 * `adb connect` is the data plane, and it already exists.
 */
/**
 * What an adapter can do, not what a device can do.
 *
 * Every method is optional because the two adapters genuinely differ, and the
 * difference is not a bug to paper over. ADB on the operator's machine can
 * move files by path; the HTTP adapter reaches the device through the STF
 * bridge, whose control channel has a 64 KiB ceiling, so screenshots and
 * transfers go on the content routes (content id + download URL) instead.
 * Conversely only the bridge can touch the clipboard - `cmd clipboard` does
 * not exist on reDroid.
 *
 * A tool names the method it needs, and a transport does not offer tools its
 * adapter cannot serve. Same rule as scope filtering: an agent that can read a
 * tool's description will try it.
 */
export interface CapturedScreenshot {
  /** Original PNG, before any downscale the tool applies. */
  png: Buffer;
  /** Short-lived URL for the original; carries its own credential. */
  downloadUrl: string;
  width: number;
  height: number;
  /** Bridge content id when the capture went through the content channel. */
  contentId?: string;
}

export interface ContentTransfer {
  id: string;
  downloadUrl: string;
  size: number;
}

export interface DevicePort {
  /** Runs one command and returns its output. */
  shell?(
    endpoint: string,
    command: string,
    timeoutMs: number,
  ): Promise<ShellResult>;
  /** Raw bytes from `exec-out`, for commands whose output is not text. */
  execOut?(
    endpoint: string,
    args: readonly string[],
    timeoutMs: number,
  ): Promise<Buffer>;
  /** Copies a file onto the device. */
  push?(
    endpoint: string,
    localPath: string,
    remotePath: string,
    timeoutMs: number,
  ): Promise<string>;
  /** Copies a file off the device. */
  pull?(
    endpoint: string,
    remotePath: string,
    localPath: string,
    timeoutMs: number,
  ): Promise<string>;
  /** Installs an APK from the machine running the server. */
  install?(
    endpoint: string,
    apkPath: string,
    timeoutMs: number,
  ): Promise<string>;
  /** Reads the device clipboard. Only the bridge can do this. */
  clipboardGet?(endpoint: string): Promise<string>;
  /** Writes the device clipboard. Only the bridge can do this. */
  clipboardSet?(endpoint: string, text: string): Promise<void>;
  /**
   * Capture via the bridge content channel. The PNG is the original; the tool
   * downsamples before inlining.
   */
  captureScreenshot?(
    endpoint: string,
    timeoutMs: number,
  ): Promise<CapturedScreenshot>;
  /** Pull a device file into the content registry and return a download URL. */
  pullContent?(
    endpoint: string,
    remotePath: string,
    timeoutMs: number,
  ): Promise<ContentTransfer>;
  /** Push a previously uploaded content id onto the device. */
  pushContent?(
    endpoint: string,
    contentId: string,
    remotePath: string,
    timeoutMs: number,
  ): Promise<string>;
  /** Install an APK identified by a content id. */
  installContent?(
    endpoint: string,
    contentId: string,
    timeoutMs: number,
  ): Promise<string>;
}

/** The DevicePort method a tool needs before it can be offered. */
export type DeviceCapability = keyof DevicePort;

/** One record per tool call, for whatever the transport writes audit into. */
export interface ToolCallRecord {
  tool: string;
  instanceId: string | null;
  result: "succeeded" | "failed";
  errorMessage?: string;
  durationMs: number;
}

export type VisionMatchMethod = "template" | "feature";

export type VisionMatchArea = {
  x: number;
  y: number;
  width: number;
  height: number;
};

/**
 * Query the vision-worker. The HTTP contract is content ids; the PNG is how
 * this process seeds the worker so it never has to touch the device or bridge.
 */
export type VisionMatchQuery = {
  screenshotContentId: string;
  screenshotPng: Buffer;
  templateContentId: string;
  templatePng?: Buffer;
  method?: VisionMatchMethod;
  threshold?: number;
  area?: VisionMatchArea;
};

export type VisionMatchResult = {
  matched: boolean;
  /** Present on a miss as well as a hit — never just a boolean. */
  score: number;
  x: number;
  y: number;
  width: number;
  height: number;
  method: VisionMatchMethod;
};

export type VisionOcrQuery = {
  screenshotContentId: string;
  screenshotPng: Buffer;
  text?: string;
  textContains?: string;
  textMatches?: string;
  threshold?: number;
  area?: VisionMatchArea;
};

export type VisionOcrHit = {
  text: string;
  score: number;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type VisionOcrResult = {
  hits: VisionOcrHit[];
};

export interface VisionPort {
  match(query: VisionMatchQuery): Promise<VisionMatchResult>;
  /**
   * Absent unless the admin turned OCR on. find_ocr / click_ocr look at
   * whether this method exists — same list-layer rule as a missing scope.
   */
  ocr?(query: VisionOcrQuery): Promise<VisionOcrResult>;
}

export interface ToolContext {
  platform: PlatformPort;
  /**
   * Absent on a transport with no way to reach the device. The HTTP transport
   * runs on the platform host, where driving a device means going through the
   * STF bridge rather than a local adb, so it serves the lease tools only until
   * that client exists.
   */
  device?: DevicePort;
  /**
   * Image matching. Absent when the vision-worker URL is not configured, and
   * then find_image is not offered — same list-layer rule as a missing scope.
   * OCR tools additionally require vision.ocr to be a function.
   */
  vision?: VisionPort;
  /** Permission codes the session actually holds. */
  scopes: readonly string[];
  /**
   * Called once per tool call, after it finishes either way. A device handed to
   * an agent needs a per-call trail: the control session and the ADB port are
   * too coarse to answer "what did it actually do".
   */
  audit?: (record: ToolCallRecord) => void | Promise<void>;
}
