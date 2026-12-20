import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ArrowUp,
  Bot,
  Bug,
  Camera,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  Download,
  FileText,
  Folder,
  FolderOpen,
  Eye,
  Info,
  LoaderCircle,
  Network,
  Radio,
  RefreshCw,
  Shell,
  Trash2,
  Upload,
  Usb,
  Wrench,
  X,
} from "lucide-react";
import {
  PERMISSIONS,
  type AuthContext,
  type RemoteAdbDevice,
  type WorkspaceCapability,
} from "@redroid/shared";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";

import {
  addAdbPublicKey,
  issueControlTicket,
  listAdbPublicKeys,
  closeRemoteAdb,
  openRemoteAdb,
  readRemoteAdb,
  reprobeWorkspaceCapabilities,
  uploadWorkspaceFile,
} from "@/api";
import i18n from "@/i18n";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  countdownLabel,
  remoteEndpointRemainingMs,
} from "./remote-endpoint.js";
import {
  FILE_BROWSER_ROOT,
  filePathSegments,
  normalizeFilePath,
} from "./file-browser-path.js";
import type { WorkspaceMessageEnvelope } from "./workspace-events.js";
import {
  adbKeyChallengeFrom,
  type AdbKeyChallenge,
} from "./adb-key-challenge.js";
import {
  contentDispositionFileName,
  issueFreshCapabilityTicket,
  triggerBrowserDownload,
} from "./workspace-content.js";

type ServerMessage = {
  type?: string;
  replyTo?: string;
  payload?: Record<string, unknown>;
  error?: { code?: string; message?: string };
};
type Send = (type: string, payload: Record<string, unknown>) => string | false;
type FileEntry = {
  name: string;
  path: string;
  type: "file" | "directory" | "other";
  size: number | null;
  modifiedAt: string | null;
  permission: string | null;
};
type Screenshot = {
  id: string;
  capturedAt: string;
  size: number;
  downloadRef: string;
  width?: number;
  height?: number;
};
type ZoomMode = "fit" | 50 | 100 | 200;
type ScreenshotPreview = { url: string; item: Screenshot };
type LogEntry = {
  sequence: number;
  timestamp: string;
  pid: number;
  tid: number;
  level: string;
  tag: string;
  text: string;
};

type DeviceInfoField = { state: string; value: unknown };

/**
 * Mirrors how the legacy device backend grouped device facts, so an operator
 * reads categories rather than a flat list of probe states. Fields the redroid
 * container has no hardware for stay in their own group instead of looking like
 * a failure.
 */
export const deviceInfoGroups = [
  {
    titleKey: "workspace.deviceInfo.groups.platform",
    fields: [
      ["platform", "workspace.deviceInfo.fields.os"],
      ["version", "workspace.deviceInfo.fields.version"],
      ["sdk", "workspace.deviceInfo.fields.sdk"],
      ["abi", "workspace.deviceInfo.fields.abi"],
    ],
  },
  {
    titleKey: "workspace.deviceInfo.groups.hardware",
    fields: [
      ["manufacturer", "workspace.deviceInfo.fields.manufacturer"],
      ["model", "workspace.deviceInfo.fields.model"],
      ["serial", "workspace.deviceInfo.fields.serial"],
    ],
  },
  {
    titleKey: "workspace.deviceInfo.groups.cpu",
    fields: [
      ["cpuName", "workspace.deviceInfo.fields.cpuName"],
      ["cpuCores", "workspace.deviceInfo.fields.cpuCores"],
      ["cpuFrequency", "workspace.deviceInfo.fields.cpuFrequency"],
    ],
  },
  {
    titleKey: "workspace.deviceInfo.groups.memory",
    fields: [
      ["ramMb", "workspace.deviceInfo.fields.ramMb"],
      ["romMb", "workspace.deviceInfo.fields.romMb"],
    ],
  },
  {
    titleKey: "workspace.deviceInfo.groups.display",
    fields: [
      ["displayWidth", "workspace.deviceInfo.fields.displayWidth"],
      ["displayHeight", "workspace.deviceInfo.fields.displayHeight"],
      ["displayDensity", "workspace.deviceInfo.fields.displayDensity"],
      ["displayFps", "workspace.deviceInfo.fields.displayFps"],
      ["displayInches", "workspace.deviceInfo.fields.displayInches"],
      ["displayXdpi", "workspace.deviceInfo.fields.displayXdpi"],
      ["displayYdpi", "workspace.deviceInfo.fields.displayYdpi"],
      ["displaySecure", "workspace.deviceInfo.fields.displaySecure"],
      ["rotation", "workspace.deviceInfo.fields.rotation"],
    ],
  },
  {
    titleKey: "workspace.deviceInfo.groups.network",
    fields: [
      ["networkConnected", "workspace.deviceInfo.fields.networkConnected"],
      ["networkType", "workspace.deviceInfo.fields.networkType"],
      ["networkSubtype", "workspace.deviceInfo.fields.networkSubtype"],
      ["networkFailover", "workspace.deviceInfo.fields.networkFailover"],
      ["networkRoaming", "workspace.deviceInfo.fields.networkRoaming"],
      ["airplaneMode", "workspace.deviceInfo.fields.airplaneMode"],
    ],
  },
  {
    titleKey: "workspace.deviceInfo.groups.absent",
    fields: [
      ["battery", "workspace.deviceInfo.fields.battery"],
      ["sim", "workspace.deviceInfo.fields.sim"],
      ["physicalDevice", "workspace.deviceInfo.fields.physicalDevice"],
    ],
  },
] as const;

export const deviceInfoText = (field: DeviceInfoField | undefined) => {
  if (!field) return "—";
  if (field.state === "not-applicable")
    return i18n.t("workspace.deviceInfo.notApplicable");
  if (field.value === null || field.value === "") return "—";
  if (typeof field.value === "boolean")
    return field.value
      ? i18n.t("workspace.deviceInfo.yes")
      : i18n.t("workspace.deviceInfo.no");
  return String(field.value);
};

export const uploadPercent = (progress: { loaded: number; total: number }) =>
  progress.total > 0
    ? Math.min(100, Math.round((progress.loaded / progress.total) * 100))
    : 0;

export const screenshotFileSize = (size: number) =>
  size >= 1024 ? `${(size / 1024).toFixed(0)} KB` : `${size} B`;

export const PHASE5_BASE_OFF_HELP = "workspace.tools.baseOffHelp";

/**
 * Explorer-style address bar: crumbs jump to any ancestor, and clicking the
 * empty part of the bar turns it into a text box holding the whole path, so it
 * can be copied out or pasted in without retyping. Focus loss reverts the box,
 * matching Explorer, so an abandoned edit never navigates by surprise.
 */
function FilePathBar({
  path,
  disabled,
  onNavigate,
}: {
  path: string;
  disabled: boolean;
  onNavigate: (path: string) => void;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(path);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const segments = useMemo(() => filePathSegments(path), [path]);

  useEffect(() => {
    if (!editing) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [editing]);

  const startEditing = () => {
    setDraft(path);
    setEditing(true);
  };
  const commit = () => {
    const target = normalizeFilePath(draft);
    if (!target) {
      toast.error(
        i18n.t("workspace.files.pathOutsideRoot", { root: FILE_BROWSER_ROOT }),
      );
      return;
    }
    setEditing(false);
    if (target !== path) onNavigate(target);
  };

  if (editing)
    return (
      <Input
        ref={inputRef}
        className="h-8 min-w-0 flex-1 font-mono text-xs"
        value={draft}
        spellCheck={false}
        autoComplete="off"
        aria-label={t("workspace.files.pathAria")}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => setEditing(false)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          }
          if (event.key === "Escape") {
            event.preventDefault();
            setEditing(false);
          }
        }}
      />
    );

  return (
    <div
      className="flex h-8 min-w-0 flex-1 cursor-text items-center gap-0.5 overflow-x-auto rounded-md border border-input bg-background px-2 text-xs"
      title={t("workspace.files.pathEditHint")}
      onClick={startEditing}
    >
      {segments.map((segment, index) => (
        <Fragment key={segment.path}>
          {index ? (
            <ChevronRight className="size-3 shrink-0 text-muted-foreground" />
          ) : null}
          <button
            type="button"
            className="shrink-0 rounded px-1.5 py-0.5 hover:bg-muted disabled:pointer-events-none disabled:opacity-60"
            disabled={disabled}
            title={segment.path}
            onClick={(event) => {
              event.stopPropagation();
              onNavigate(segment.path);
            }}
          >
            {segment.label}
          </button>
        </Fragment>
      ))}
      {/* Explorer keeps the rest of the bar clickable so the box can be edited. */}
      <span className="h-full min-w-6 flex-1" aria-hidden="true" />
    </div>
  );
}

export function Phase5Tools({
  context,
  sessionId,
  send,
  has,
  messages,
  workspaceSlots,
}: {
  context: AuthContext;
  sessionId: string;
  send: Send;
  has: (capability: WorkspaceCapability) => boolean;
  messages: WorkspaceMessageEnvelope[];
  workspaceSlots: {
    toolbox: ReactNode;
    shell: ReactNode;
    events: ReactNode;
    info: ReactNode;
    bottomCollapsed: boolean;
    onToggleBottom: () => void;
    toolsCollapsed: boolean;
    onToggleTools: () => void;
  };
}) {
  const { t } = useTranslation();
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [logRunning, setLogRunning] = useState(false);
  const [logLevel, setLogLevel] = useState("verbose");
  const [logTag, setLogTag] = useState("");
  const [logText, setLogText] = useState("");
  const [logPid, setLogPid] = useState("");
  const [logTid, setLogTid] = useState("");
  const [logSince, setLogSince] = useState("");
  const [screenshots, setScreenshots] = useState<Screenshot[]>([]);
  const [screenshotPreview, setScreenshotPreview] =
    useState<ScreenshotPreview | null>(null);
  const [screenshotZoom, setScreenshotZoom] = useState<ZoomMode>("fit");
  const [screenshotCaptureRequestId, setScreenshotCaptureRequestId] = useState<
    string | null
  >(null);
  const [path, setPath] = useState(FILE_BROWSER_ROOT);
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [parent, setParent] = useState<string | null>(null);
  const [targetHost, setTargetHost] = useState<"localhost" | "127.0.0.1">(
    "localhost",
  );
  const [targetPort, setTargetPort] = useState("8080");
  const [devicePort, setDevicePort] = useState("8080");
  const [forwards, setForwards] = useState<
    Array<{ id: string; host: string; port: number }>
  >([]);
  const [remoteEndpoint, setRemoteEndpoint] = useState<{
    endpoint: string;
    /** Null when nothing recorded a deadline; the panel then shows no clock. */
    expiresAt: string | null;
    /** Pinned open from 「ADB 连接」: no clock, and the deadline is not enforced. */
    permanent: boolean;
    device: RemoteAdbDevice | null;
  } | null>(null);
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [remoteRemainingMs, setRemoteRemainingMs] = useState(0);
  const [storeListRequestId, setStoreListRequestId] = useState<string | null>(
    null,
  );
  const [storeAccounts, setStoreAccounts] = useState<string[]>([]);
  const [deviceInfo, setDeviceInfo] = useState<
    Record<string, { state: string; value: unknown }>
  >({});
  const [deviceInfoReading, setDeviceInfoReading] = useState(false);
  const [deviceInfoAt, setDeviceInfoAt] = useState<string | null>(null);
  const [activeDownloadRef, setActiveDownloadRef] = useState<string | null>(
    null,
  );
  const [upload, setUpload] = useState<{
    name: string;
    loaded: number;
    total: number;
  } | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const [adbKeyState, setAdbKeyState] = useState<
    "loading" | "missing" | "synced" | "error"
  >("loading");
  const [adbKeyChallenge, setAdbKeyChallenge] =
    useState<AdbKeyChallenge | null>(null);
  const [challengedPublicKey, setChallengedPublicKey] = useState("");
  const [adbKeySubmitting, setAdbKeySubmitting] = useState(false);
  const processedMessageIdRef = useRef(0);
  const screenshotCaptureRequestRef = useRef<string | null>(null);
  const deviceInfoRequestRef = useRef<string | null>(null);

  const refreshAdbKeyState = async () => {
    setAdbKeyState("loading");
    try {
      const keys = await listAdbPublicKeys();
      const state = keys.some((key) => key.syncStatus === "synced")
        ? "synced"
        : "missing";
      setAdbKeyState(state);
      return state;
    } catch {
      setAdbKeyState("error");
      return "error" as const;
    }
  };

  const download = async (
    ref: string,
    capability: WorkspaceCapability,
    previewItem?: Screenshot,
  ) => {
    const open = previewItem !== undefined;
    setActiveDownloadRef(ref);
    const ticket = await issueFreshCapabilityTicket(
      () => issueControlTicket(sessionId, context.csrfToken, [capability]),
      () => reprobeWorkspaceCapabilities(sessionId, context.csrfToken),
    );
    const response = await fetch(
      `/bridge/v1/control/${encodeURIComponent(sessionId)}/content/${encodeURIComponent(ref)}`,
      {
        headers: { Authorization: `Redroid-Ticket ${ticket.value}` },
        credentials: "same-origin",
      },
    );
    if (!response.ok)
      throw new Error(
        i18n.t("workspace.files.downloadFailedStatus", {
          status: response.status,
        }),
      );
    const blob = await response.blob();
    if (blob.size === 0)
      throw new Error(i18n.t("workspace.files.emptyContent"));
    const url = URL.createObjectURL(blob);
    if (previewItem) {
      if (!blob.type.startsWith("image/")) {
        URL.revokeObjectURL(url);
        throw new Error(i18n.t("workspace.screenshot.invalidType"));
      }
      setScreenshotZoom("fit");
      setScreenshotPreview((previous) => {
        if (previous) URL.revokeObjectURL(previous.url);
        return { url, item: previewItem };
      });
    } else {
      triggerBrowserDownload(
        url,
        contentDispositionFileName(
          response.headers.get("content-disposition"),
          `redroid-${ref}.bin`,
        ),
      );
    }
    if (!open) window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  /**
   * Uploads into the directory the browser is currently showing, then refreshes
   * that listing so the new file appears without a manual reload.
   */
  const runUpload = async (file: File) => {
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    setUpload({ name: file.name, loaded: 0, total: file.size });
    try {
      const ticket = await issueFreshCapabilityTicket(
        () =>
          issueControlTicket(sessionId, context.csrfToken, ["files.upload"]),
        () => reprobeWorkspaceCapabilities(sessionId, context.csrfToken),
      );
      await uploadWorkspaceFile(
        sessionId,
        ticket,
        path,
        file,
        (loaded, total) => setUpload({ name: file.name, loaded, total }),
        controller.signal,
      );
      toast.success(i18n.t("workspace.files.uploaded", { name: file.name }));
      send("file.list", { path });
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : i18n.t("workspace.files.uploadFailed"),
      );
    } finally {
      uploadAbortRef.current = null;
      setUpload(null);
    }
  };

  const runDownload = async (
    ref: string,
    capability: WorkspaceCapability,
    previewItem?: Screenshot,
  ) => {
    try {
      await download(ref, capability, previewItem);
      if (!previewItem)
        toast.success(i18n.t("workspace.files.downloadStarted"));
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : i18n.t("workspace.files.downloadFailed"),
      );
    } finally {
      setActiveDownloadRef(null);
    }
  };

  useEffect(() => {
    void refreshAdbKeyState();
  }, []);

  useEffect(() => {
    for (const envelope of messages) {
      if (envelope.id <= processedMessageIdRef.current) continue;
      processedMessageIdRef.current = envelope.id;
      const message = envelope.message as ServerMessage;
      if (!message.type) continue;
      if (message.type === "logcat.entry")
        setLogs((current) =>
          [...current, message.payload as unknown as LogEntry].slice(-10_000),
        );
      if (message.type === "logcat.state")
        setLogRunning(message.payload?.running === true);
      if (message.type === "screenshot.list")
        setScreenshots(
          Array.isArray(message.payload?.items)
            ? (message.payload.items as Screenshot[])
            : [],
        );
      if (
        message.replyTo === screenshotCaptureRequestRef.current &&
        (message.type === "command.ack" || message.type === "command.error")
      ) {
        screenshotCaptureRequestRef.current = null;
        setScreenshotCaptureRequestId(null);
        if (message.type === "command.ack")
          toast.success(i18n.t("workspace.screenshot.saved"));
        else
          toast.error(
            i18n.t("workspace.screenshot.failed", {
              error:
                message.error?.message ??
                message.error?.code ??
                i18n.t("workspace.events.remoteCommandFailed"),
            }),
          );
      }
      if (message.type === "file.list") {
        setPath(String(message.payload?.path ?? FILE_BROWSER_ROOT));
        setParent(
          typeof message.payload?.parent === "string"
            ? message.payload.parent
            : null,
        );
        setFiles(
          Array.isArray(message.payload?.entries)
            ? (message.payload.entries as FileEntry[])
            : [],
        );
      }
      if (message.type === "port-forward.list")
        setForwards(
          Array.isArray(message.payload?.items)
            ? (message.payload.items as Array<{
                id: string;
                host: string;
                port: number;
              }>)
            : [],
        );
      if (
        message.type === "command.ack" &&
        message.replyTo === storeListRequestId &&
        Array.isArray(message.payload?.accounts)
      )
        setStoreAccounts(
          message.payload.accounts
            .filter((value): value is string => typeof value === "string")
            .slice(0, 100),
        );
      if (
        message.replyTo === deviceInfoRequestRef.current &&
        (message.type === "command.ack" || message.type === "command.error")
      ) {
        deviceInfoRequestRef.current = null;
        setDeviceInfoReading(false);
        if (message.type === "command.error")
          toast.error(
            i18n.t("workspace.deviceInfo.readFailed", {
              error:
                message.error?.message ??
                message.error?.code ??
                i18n.t("workspace.events.remoteCommandFailed"),
            }),
          );
      }
      if (message.type === "device-info") {
        setDeviceInfo(
          message.payload?.fields && typeof message.payload.fields === "object"
            ? (message.payload.fields as Record<
                string,
                { state: string; value: unknown }
              >)
            : {},
        );
        setDeviceInfoAt(
          typeof message.payload?.observedAt === "string"
            ? message.payload.observedAt
            : null,
        );
        setDeviceInfoReading(false);
      }
      const challenge =
        message.type === "adb-key.confirmation-required"
          ? adbKeyChallengeFrom(message.payload)
          : null;
      if (challenge) {
        if (
          context.profile.permissions.includes(
            PERMISSIONS.SYSTEM_ADB_KEY_CREATE,
          )
        ) {
          setAdbKeyChallenge(challenge);
          // The native relay sends the key itself (SR-T26): prefilled.
          setChallengedPublicKey(challenge.publicKey ?? "");
        } else toast.error(i18n.t("workspace.adbKey.noPermission"));
      }
      if (
        message.type === "transfer.ready" &&
        typeof message.payload?.ref === "string"
      ) {
        const capability =
          message.payload.kind === "file"
            ? "files.download"
            : message.payload.kind === "screenshot"
              ? "screenshot.download"
              : "logcat.export";
        void runDownload(message.payload.ref, capability);
      }
    }
  }, [context.profile.permissions, messages, storeListRequestId]);

  const acceptAdbKeyChallenge = async () => {
    if (!adbKeyChallenge || !challengedPublicKey.trim()) return;
    setAdbKeySubmitting(true);
    try {
      await addAdbPublicKey(
        {
          title: adbKeyChallenge.title,
          publicKey: challengedPublicKey,
          expectedStfFingerprint: adbKeyChallenge.fingerprint,
        },
        context.csrfToken,
      );
      await refreshAdbKeyState();
      setAdbKeyChallenge(null);
      setChallengedPublicKey("");
      toast.success(i18n.t("workspace.adbKey.synced"));
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : i18n.t("workspace.adbKey.syncFailed"),
      );
    } finally {
      setAdbKeySubmitting(false);
    }
  };
  useEffect(
    () => () => {
      if (screenshotPreview) URL.revokeObjectURL(screenshotPreview.url);
    },
    [screenshotPreview],
  );

  const closeScreenshotPreview = () =>
    setScreenshotPreview((previous) => {
      if (previous) URL.revokeObjectURL(previous.url);
      return null;
    });

  useEffect(() => {
    if (!screenshotCaptureRequestId) return;
    const requestId = screenshotCaptureRequestId;
    const timeout = window.setTimeout(() => {
      if (screenshotCaptureRequestRef.current !== requestId) return;
      screenshotCaptureRequestRef.current = null;
      setScreenshotCaptureRequestId(null);
      toast.error(i18n.t("workspace.screenshot.timeout"));
    }, 30_000);
    return () => window.clearTimeout(timeout);
  }, [screenshotCaptureRequestId]);

  // The legacy device backend closes the endpoint on its own 300s timer and
  // sends nothing, so the panel expires it locally rather than leaving a dead
  // command on screen.
  useEffect(() => {
    if (!remoteEndpoint?.expiresAt || remoteEndpoint.permanent) {
      setRemoteRemainingMs(0);
      return;
    }
    const expiresAt = remoteEndpoint.expiresAt;
    const tick = () => {
      const remaining = remoteEndpointRemainingMs(expiresAt, Date.now());
      setRemoteRemainingMs(remaining);
      if (remaining <= 0) {
        setRemoteEndpoint(null);
        toast.info(i18n.t("workspace.debug.expired"));
      }
    };
    tick();
    const timer = window.setInterval(tick, 1_000);
    return () => window.clearInterval(timer);
  }, [remoteEndpoint]);

  // A probe that never answers must not leave the button spinning forever;
  // the reply clears this first, so the timeout only fires on a dead socket.
  useEffect(() => {
    if (!deviceInfoReading) return;
    const timeout = window.setTimeout(() => {
      deviceInfoRequestRef.current = null;
      setDeviceInfoReading(false);
      toast.error(i18n.t("workspace.deviceInfo.timeout"));
    }, 45_000);
    return () => window.clearTimeout(timeout);
  }, [deviceInfoReading]);

  const readDeviceInfo = () => {
    if (!has("device-info") || deviceInfoRequestRef.current) return;
    const requestId = send("device-info.get", { reprobe: true });
    if (!requestId) return;
    deviceInfoRequestRef.current = requestId;
    setDeviceInfoReading(true);
  };

  /*
   * The endpoint outlives this tab, so its state cannot be inferred from what
   * this panel did — it has to be read back. Reopening the workspace used to
   * claim "no endpoint" while scrcpy was still attached through one.
   */
  useEffect(() => {
    if (!has("remote-debug")) return;
    let cancelled = false;
    void (async () => {
      try {
        const state = await readRemoteAdb(sessionId);
        if (cancelled || !state.open) return;
        // An endpoint nothing recorded a deadline for is still an endpoint:
        // showing "当前没有开启的调试端点" while adb is attached through it was
        // the bug this read exists to fix, and a missing clock is no reason to
        // fall back into it.
        setRemoteEndpoint({
          endpoint: state.endpoint,
          expiresAt: state.expiresAt,
          permanent: state.permanent,
          device: state.device,
        });
      } catch {
        // A failed read leaves the panel saying nothing rather than asserting
        // there is no endpoint, which is the mistake this effect exists to fix.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [has, sessionId]);

  const runRemoteAdb = async (action: "open" | "close") => {
    setRemoteBusy(true);
    try {
      if (action === "open") {
        const opened = await openRemoteAdb(sessionId, context.csrfToken);
        // The open reply is the CLI's contract and carries no device facts;
        // the read does, and the Agent prompt needs them.
        const state = await readRemoteAdb(sessionId).catch(() => null);
        setRemoteEndpoint(
          state?.open
            ? {
                endpoint: state.endpoint,
                expiresAt: state.expiresAt ?? opened.expiresAt,
                permanent: state.permanent,
                device: state.device,
              }
            : { ...opened, permanent: false, device: null },
        );
        toast.success(i18n.t("workspace.debug.opened"));
      } else {
        await closeRemoteAdb(sessionId, context.csrfToken);
        setRemoteEndpoint(null);
        toast.success(i18n.t("workspace.debug.revoked"));
      }
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : action === "open"
            ? i18n.t("workspace.debug.openFailed")
            : i18n.t("workspace.debug.revokeFailed"),
      );
    } finally {
      setRemoteBusy(false);
    }
  };

  const captureScreenshot = () => {
    if (screenshotCaptureRequestRef.current) return;
    const requestId = send("screenshot.capture", {});
    if (!requestId) {
      toast.error(i18n.t("workspace.screenshot.notSent"));
      return;
    }
    screenshotCaptureRequestRef.current = requestId;
    setScreenshotCaptureRequestId(requestId);
  };

  const logFilter = useMemo(
    () => ({
      pid: logPid ? Number(logPid) : null,
      tid: logTid ? Number(logTid) : null,
      tag: logTag,
      text: logText,
      since: logSince ? new Date(logSince).toISOString() : null,
    }),
    [logPid, logSince, logTag, logText, logTid],
  );

  const toolSectionClass =
    "min-w-0 border bg-card [&>header]:flex [&>header]:h-9 [&>header]:items-center [&>header]:justify-between [&>header]:gap-2 [&>header]:border-b [&>header]:bg-muted/30 [&>header]:px-2.5 [&>header]:text-xs [&>header]:font-medium";

  return (
    <div className="contents">
      <section
        className="workspace-tools min-h-0 overflow-hidden border bg-card"
        aria-label={t("workspace.tools.workspaceAria")}
      >
        <Tabs defaultValue="tools" className="flex h-full min-h-0 flex-col">
          <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b bg-muted/20 px-2">
            <TabsList className="h-8 justify-start bg-transparent p-0">
              <TabsTrigger value="tools" className="h-8 px-3 text-xs">
                <Wrench className="size-3.5" />
                {t("workspace.tools.toolbox")}
              </TabsTrigger>
              <TabsTrigger value="shell" className="h-8 px-3 text-xs">
                <Shell className="size-3.5" />
                Shell
              </TabsTrigger>
              <TabsTrigger value="files" className="h-8 px-3 text-xs">
                <FolderOpen className="size-3.5" />
                {t("workspace.tools.files")}
              </TabsTrigger>
              <TabsTrigger value="debug" className="h-8 px-3 text-xs">
                <Bug className="size-3.5" />
                {t("workspace.tools.debug")}
              </TabsTrigger>
              <TabsTrigger value="automation" className="h-8 px-3 text-xs">
                <Bot className="size-3.5" />
                {t("workspace.tools.automation")}
              </TabsTrigger>
            </TabsList>
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
              aria-label={
                workspaceSlots.toolsCollapsed
                  ? t("workspace.tools.expandPanel")
                  : t("workspace.tools.collapsePanel")
              }
              onClick={workspaceSlots.onToggleTools}
            >
              {workspaceSlots.toolsCollapsed ? <ChevronDown /> : <ChevronUp />}
              {workspaceSlots.toolsCollapsed
                ? t("workspace.tools.expand")
                : t("workspace.tools.collapse")}
            </Button>
          </div>

          {workspaceSlots.toolsCollapsed ? null : (
            <>
              <TabsContent
                value="tools"
                className="m-0 min-h-0 flex-1 overflow-auto p-2"
              >
                <div className="grid items-stretch gap-2 2xl:grid-cols-3">
                  <div className="min-w-0 2xl:col-span-2">
                    {workspaceSlots.toolbox}
                  </div>
                  <div className="flex min-w-0 flex-col gap-2">
                    <section
                      className={`${toolSectionClass} flex flex-1 flex-col`}
                    >
                      <header>
                        <span className="flex items-center gap-1.5">
                          <Camera className="size-3.5" />{" "}
                          {t("workspace.screenshot.title")}
                        </span>
                        <Badge variant="outline" className="h-5 text-[10px]">
                          {t("workspace.screenshot.count", {
                            count: screenshots.length,
                          })}
                        </Badge>
                      </header>
                      <div className="flex flex-wrap gap-1.5 border-b p-2">
                        <Button
                          size="sm"
                          className="h-8 text-xs"
                          disabled={
                            !has("screenshot") ||
                            Boolean(screenshotCaptureRequestId)
                          }
                          onClick={captureScreenshot}
                        >
                          {screenshotCaptureRequestId ? (
                            <LoaderCircle className="animate-spin" />
                          ) : (
                            <Camera />
                          )}
                          {screenshotCaptureRequestId
                            ? t("workspace.screenshot.capturing")
                            : t("workspace.screenshot.captureNow")}
                        </Button>
                        <Button
                          size="sm"
                          className="h-8 text-xs"
                          variant="outline"
                          disabled={!has("screenshot")}
                          onClick={() => send("screenshot.list", {})}
                        >
                          <RefreshCw /> {t("workspace.screenshot.refreshList")}
                        </Button>
                        <Button
                          size="sm"
                          className="h-8 text-xs"
                          variant="outline"
                          disabled={!has("screenshot")}
                          onClick={() => {
                            send("screenshot.clear", {});
                            closeScreenshotPreview();
                          }}
                        >
                          <Trash2 /> {t("workspace.screenshot.clear")}
                        </Button>
                      </div>
                      {/* The two icon buttons are the point of the row, so their
                      column is fixed and the timestamp is the one that gives
                      way: it truncates instead of pushing 操作 out of view. */}
                      <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_4rem_4rem] gap-2 border-b bg-muted/30 px-2.5 py-1.5 text-[10px] font-medium text-muted-foreground">
                        <span className="truncate">
                          {t("workspace.screenshot.time")}
                        </span>
                        <span className="truncate text-right">
                          {t("workspace.screenshot.size")}
                        </span>
                        <span className="text-right">
                          {t("workspace.screenshot.actions")}
                        </span>
                      </div>
                      <ScrollArea className="min-h-52 flex-1">
                        <div className="divide-y">
                          {screenshots.map((item) => (
                            <div
                              key={item.id}
                              className="grid grid-cols-[minmax(0,1fr)_4rem_4rem] items-center gap-2 px-2.5 py-2 text-[11px] hover:bg-muted/30"
                            >
                              <time
                                className="truncate tabular-nums"
                                title={new Date(
                                  item.capturedAt,
                                ).toLocaleString()}
                              >
                                {new Date(item.capturedAt).toLocaleString()}
                              </time>
                              <span className="truncate text-right tabular-nums text-muted-foreground">
                                {screenshotFileSize(item.size)}
                              </span>
                              <div className="flex justify-end gap-1">
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  className="size-7"
                                  aria-label={t("workspace.screenshot.preview")}
                                  title={t("workspace.screenshot.preview")}
                                  disabled={!has("screenshot.download")}
                                  onClick={() =>
                                    void runDownload(
                                      item.downloadRef,
                                      "screenshot.download",
                                      item,
                                    )
                                  }
                                >
                                  <Eye />
                                </Button>
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  className="size-7"
                                  aria-label={t(
                                    "workspace.screenshot.download",
                                  )}
                                  title={t("workspace.screenshot.download")}
                                  disabled={!has("screenshot.download")}
                                  onClick={() =>
                                    void runDownload(
                                      item.downloadRef,
                                      "screenshot.download",
                                    )
                                  }
                                >
                                  <Download />
                                </Button>
                              </div>
                            </div>
                          ))}
                          {screenshots.length === 0 ? (
                            <p className="p-8 text-center text-xs text-muted-foreground">
                              {t("workspace.screenshot.empty")}
                            </p>
                          ) : null}
                        </div>
                      </ScrollArea>
                    </section>
                  </div>
                </div>
              </TabsContent>

              <TabsContent
                value="shell"
                className="m-0 min-h-0 flex-1 overflow-hidden p-2"
              >
                {workspaceSlots.shell}
              </TabsContent>

              <TabsContent
                value="files"
                className="m-0 min-h-0 flex-1 overflow-hidden p-2"
              >
                <div className="flex h-full min-h-0 flex-col border bg-card">
                  <div className="flex shrink-0 items-center gap-1.5 border-b bg-muted/20 p-2">
                    <FilePathBar
                      path={path}
                      disabled={!has("files.list")}
                      onNavigate={(target) => {
                        setPath(target);
                        send("file.list", { path: target });
                      }}
                    />
                    <Button
                      size="sm"
                      className="h-8 text-xs"
                      variant="outline"
                      disabled={!has("files.list") || !parent}
                      onClick={() =>
                        parent && send("file.list", { path: parent })
                      }
                    >
                      <ArrowUp /> {t("workspace.files.up")}
                    </Button>
                    <Button
                      size="sm"
                      className="h-8 text-xs"
                      disabled={!has("files.list")}
                      onClick={() => send("file.list", { path })}
                    >
                      <RefreshCw /> {t("workspace.files.refresh")}
                    </Button>
                    <Button
                      size="sm"
                      className="h-8 text-xs"
                      variant="outline"
                      disabled={!has("files.upload") || upload !== null}
                      onClick={() => uploadInputRef.current?.click()}
                    >
                      <Upload /> {t("workspace.files.upload")}
                    </Button>
                    <input
                      ref={uploadInputRef}
                      type="file"
                      className="hidden"
                      aria-label={t("workspace.files.pickFileAria")}
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        // Clearing the value lets the same file be picked again
                        // after a failed upload.
                        event.target.value = "";
                        if (file) void runUpload(file);
                      }}
                    />
                  </div>
                  {upload ? (
                    <div className="flex shrink-0 items-center gap-2 border-b bg-muted/10 px-3 py-1.5 text-[11px]">
                      <LoaderCircle className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
                      <span className="truncate font-medium">
                        {upload.name}
                      </span>
                      <div
                        className="h-1.5 min-w-24 flex-1 overflow-hidden rounded-full bg-muted"
                        role="progressbar"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={uploadPercent(upload)}
                        aria-label={t("workspace.files.uploadProgressAria")}
                      >
                        <div
                          className="h-full bg-primary transition-[width]"
                          style={{ width: `${uploadPercent(upload)}%` }}
                        />
                      </div>
                      <span className="shrink-0 tabular-nums text-muted-foreground">
                        {uploadPercent(upload)}%
                      </span>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="size-6 shrink-0"
                        aria-label={t("workspace.files.cancelUpload")}
                        onClick={() => uploadAbortRef.current?.abort()}
                      >
                        <X />
                      </Button>
                    </div>
                  ) : null}
                  <ScrollArea className="min-h-0 flex-1">
                    <div className="min-w-[42rem] divide-y">
                      <div className="grid grid-cols-[minmax(16rem,1fr)_7rem_8rem_10rem_3rem] gap-3 bg-muted/30 px-3 py-2 text-[11px] font-medium text-muted-foreground">
                        <span>{t("workspace.files.name")}</span>
                        <span>{t("workspace.files.size")}</span>
                        <span>{t("workspace.files.permission")}</span>
                        <span>{t("workspace.files.modified")}</span>
                        <span />
                      </div>
                      {files.map((file) => (
                        <div
                          key={file.path}
                          className="grid grid-cols-[minmax(16rem,1fr)_7rem_8rem_10rem_3rem] items-center gap-3 px-3 py-2 text-xs hover:bg-muted/30"
                        >
                          <button
                            className="flex min-w-0 items-center gap-2 text-left font-medium"
                            onClick={() =>
                              file.type === "directory" &&
                              send("file.list", { path: file.path })
                            }
                          >
                            {file.type === "directory" ? (
                              <Folder className="size-4 shrink-0 text-primary" />
                            ) : (
                              <FileText className="size-4 shrink-0 text-muted-foreground" />
                            )}
                            <span className="truncate">{file.name}</span>
                          </button>
                          <span className="tabular-nums text-muted-foreground">
                            {file.size ?? "—"}
                          </span>
                          <span className="font-mono text-muted-foreground">
                            {file.permission ?? "—"}
                          </span>
                          <span className="truncate tabular-nums text-muted-foreground">
                            {file.modifiedAt ?? "—"}
                          </span>
                          {file.type === "file" ? (
                            <Button
                              size="icon"
                              variant="ghost"
                              className="size-7"
                              aria-label={t("workspace.files.downloadNamed", {
                                name: file.name,
                              })}
                              disabled={!has("files.download")}
                              onClick={() =>
                                send("file.download", { path: file.path })
                              }
                            >
                              <Download />
                            </Button>
                          ) : (
                            <span />
                          )}
                        </div>
                      ))}
                      {files.length === 0 ? (
                        <p className="p-8 text-center text-sm text-muted-foreground">
                          {t("workspace.files.empty")}
                        </p>
                      ) : null}
                    </div>
                  </ScrollArea>
                  <p className="shrink-0 border-t px-3 py-2 text-[11px] text-muted-foreground">
                    {t("workspace.files.rootOnly", { root: FILE_BROWSER_ROOT })}
                  </p>
                </div>
              </TabsContent>

              {/* Remote ADB and port forwarding are separate jobs that happen to
              share the adb transport: one hands a laptop a temporary endpoint,
              the other exposes a port of a service running on the device. They
              get their own blocks rather than one mixed grid of buttons. */}
              <TabsContent
                value="debug"
                className="m-0 min-h-0 flex-1 overflow-auto p-2"
              >
                <div className="grid items-start gap-2 xl:grid-cols-2">
                  <section className={toolSectionClass}>
                    <header>
                      <span className="flex items-center gap-1.5">
                        <Usb className="size-3.5" /> {t("workspace.debug.adb")}
                      </span>
                      <Badge
                        variant={
                          adbKeyState === "synced" ? "outline" : "secondary"
                        }
                        className="h-5 text-[10px]"
                      >
                        {adbKeyState === "loading"
                          ? t("workspace.debug.readingKey")
                          : adbKeyState === "synced"
                            ? t("workspace.debug.keySynced")
                            : t("workspace.debug.keyNotReady")}
                      </Badge>
                    </header>
                    <div className="space-y-2 p-2">
                      <p className="text-[11px] leading-4 text-muted-foreground">
                        {t("workspace.debug.intro")}
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        <Button
                          size="sm"
                          className="h-8 text-xs"
                          disabled={!has("remote-debug") || remoteBusy}
                          onClick={() => void runRemoteAdb("open")}
                        >
                          {remoteBusy ? (
                            <LoaderCircle className="animate-spin" />
                          ) : (
                            <Radio />
                          )}
                          {t("workspace.debug.openEndpoint")}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-8 text-xs"
                          disabled={
                            !has("remote-debug.revoke") ||
                            !remoteEndpoint ||
                            remoteBusy
                          }
                          onClick={() => void runRemoteAdb("close")}
                        >
                          {t("workspace.debug.revokeEndpoint")}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-8 text-xs"
                          asChild
                        >
                          {/* The standalone ADB key page was retired: keys,
                              endpoints and their lifetime settings are one page
                              now. Linking to the old path opened a blank
                              screen. */}
                          <a href="/cloud/adb">
                            {t("workspace.debug.manageKeys")}
                          </a>
                        </Button>
                      </div>
                      {remoteEndpoint ? (
                        <div className="space-y-1.5 border bg-muted/20 p-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[10px] font-medium text-muted-foreground">
                              {t("workspace.debug.connectCommand")}
                            </span>
                            {remoteEndpoint.permanent ? (
                              <span
                                className="text-[10px] font-medium text-muted-foreground"
                                title={t("workspace.debug.permanentHint")}
                              >
                                {t("workspace.debug.permanent")}
                              </span>
                            ) : remoteEndpoint.expiresAt ? (
                              <span
                                className={`text-[10px] tabular-nums ${
                                  remoteRemainingMs <= 60_000
                                    ? "font-medium text-destructive"
                                    : "text-muted-foreground"
                                }`}
                                title={t("workspace.debug.expiresAt", {
                                  time: new Date(
                                    remoteEndpoint.expiresAt,
                                  ).toLocaleTimeString([], {
                                    hour12: false,
                                  }),
                                })}
                              >
                                {t("workspace.debug.remaining", {
                                  time: countdownLabel(remoteRemainingMs),
                                })}
                              </span>
                            ) : (
                              <span
                                className="text-[10px] text-muted-foreground"
                                title={t("workspace.debug.unknownLifetimeHint")}
                              >
                                {t("workspace.debug.unknownLifetime")}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5">
                            <code className="min-w-0 flex-1 truncate font-mono text-[11px]">
                              adb connect {remoteEndpoint.endpoint}
                            </code>
                            <Button
                              size="icon"
                              variant="ghost"
                              className="size-7 shrink-0"
                              aria-label={t("workspace.debug.copyCommand")}
                              title={t("workspace.debug.copyCommand")}
                              onClick={() => {
                                void navigator.clipboard
                                  .writeText(
                                    `adb connect ${remoteEndpoint.endpoint}`,
                                  )
                                  .then(() =>
                                    toast.success(
                                      i18n.t("workspace.debug.commandCopied"),
                                    ),
                                  )
                                  .catch(() =>
                                    toast.error(
                                      i18n.t(
                                        "workspace.debug.copyFailedManual",
                                      ),
                                    ),
                                  );
                              }}
                            >
                              <Copy />
                            </Button>
                          </div>
                          <p className="text-[10px] leading-4 text-muted-foreground">
                            {t("workspace.debug.agentPromptHint")}
                          </p>
                          <code className="block truncate font-mono text-[11px]">
                            prompts/get operate-device
                          </code>
                        </div>
                      ) : (
                        <p className="border border-dashed p-3 text-center text-[11px] text-muted-foreground">
                          {t("workspace.debug.noEndpoint")}
                        </p>
                      )}
                    </div>
                  </section>

                  <section className={toolSectionClass}>
                    <header>
                      <span className="flex items-center gap-1.5">
                        <Network className="size-3.5" />{" "}
                        {t("workspace.portForward.title")}
                      </span>
                      <Badge variant="outline" className="h-5 text-[10px]">
                        {t("workspace.portForward.count", {
                          count: forwards.length,
                        })}
                      </Badge>
                    </header>
                    <div className="space-y-2 p-2">
                      <p className="text-[11px] leading-4 text-muted-foreground">
                        {t("workspace.portForward.intro")}
                      </p>
                      <div className="grid grid-cols-[5rem_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5">
                        <Label
                          htmlFor="forward-device-port"
                          className="text-[11px] font-normal"
                        >
                          {t("workspace.portForward.devicePort")}
                        </Label>
                        <Input
                          id="forward-device-port"
                          className="h-8 px-2 text-xs"
                          inputMode="numeric"
                          value={devicePort}
                          onChange={(event) =>
                            setDevicePort(event.target.value.replace(/\D/g, ""))
                          }
                        />
                        <Label
                          htmlFor="forward-target-host"
                          className="text-[11px] font-normal"
                        >
                          {t("workspace.portForward.targetHost")}
                        </Label>
                        <select
                          id="forward-target-host"
                          className="h-8 min-w-0 rounded-md border bg-background px-2 text-xs"
                          value={targetHost}
                          onChange={(event) =>
                            setTargetHost(
                              event.target.value as typeof targetHost,
                            )
                          }
                        >
                          <option>localhost</option>
                          <option>127.0.0.1</option>
                        </select>
                        <Label
                          htmlFor="forward-target-port"
                          className="text-[11px] font-normal"
                        >
                          {t("workspace.portForward.targetPort")}
                        </Label>
                        <Input
                          id="forward-target-port"
                          className="h-8 px-2 text-xs"
                          inputMode="numeric"
                          value={targetPort}
                          onChange={(event) =>
                            setTargetPort(event.target.value.replace(/\D/g, ""))
                          }
                        />
                      </div>
                      <Button
                        size="sm"
                        className="h-8 w-full text-xs"
                        disabled={
                          !has("port-forward") || !devicePort || !targetPort
                        }
                        onClick={() =>
                          send("port-forward.create", {
                            host: targetHost,
                            targetPort: Number(targetPort),
                            devicePort: Number(devicePort),
                          })
                        }
                      >
                        {t("workspace.portForward.add")}
                      </Button>
                      <div className="flex items-center justify-between border-t pt-2">
                        <span className="text-[10px] font-medium text-muted-foreground">
                          {t("workspace.portForward.active")}
                        </span>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 px-1.5 text-[10px]"
                          disabled={!has("port-forward.list")}
                          onClick={() => send("port-forward.list", {})}
                        >
                          <RefreshCw /> {t("workspace.portForward.refresh")}
                        </Button>
                      </div>
                      {forwards.length ? (
                        <div className="divide-y border">
                          {forwards.map((forward) => (
                            <div
                              key={forward.id}
                              className="flex items-center justify-between gap-2 px-2 py-1.5"
                            >
                              <span className="min-w-0 truncate font-mono text-[11px]">
                                {forward.host}:{forward.port}
                              </span>
                              <Button
                                size="sm"
                                variant="ghost"
                                className="h-6 shrink-0 px-1.5 text-[10px]"
                                disabled={!has("port-forward")}
                                onClick={() =>
                                  send("port-forward.remove", {
                                    id: forward.id,
                                  })
                                }
                              >
                                {t("workspace.portForward.remove")}
                              </Button>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="border border-dashed p-3 text-center text-[11px] text-muted-foreground">
                          {t("workspace.portForward.empty")}
                        </p>
                      )}
                    </div>
                  </section>
                </div>
              </TabsContent>

              <TabsContent
                value="automation"
                className="m-0 min-h-0 flex-1 overflow-auto p-2"
              >
                <div className="grid items-start gap-2 xl:grid-cols-2">
                  <section className={toolSectionClass}>
                    <header>
                      <span translate="no">Store Account</span>
                      <Badge variant="outline" className="h-5 text-[10px]">
                        {t("workspace.store.accountCount", {
                          count: storeAccounts.length,
                        })}
                      </Badge>
                    </header>
                    <div className="space-y-2 p-2">
                      <div className="flex flex-wrap gap-1.5">
                        <Button
                          size="sm"
                          className="h-8 text-xs"
                          disabled={!has("store-account.list")}
                          onClick={() => {
                            const id = send("store-account.list", {});
                            if (id) setStoreListRequestId(id);
                          }}
                        >
                          <RefreshCw /> {t("workspace.store.readList")}
                        </Button>
                      </div>
                      <div className="border">
                        <div className="grid grid-cols-[1fr_5rem] gap-2 border-b bg-muted/30 px-2.5 py-1.5 text-[10px] font-medium text-muted-foreground">
                          <span>{t("workspace.store.account")}</span>
                          <span className="text-right">
                            {t("workspace.store.actions")}
                          </span>
                        </div>
                        <div className="divide-y">
                          {storeAccounts.map((account) => (
                            <div
                              key={account}
                              className="grid grid-cols-[1fr_5rem] items-center gap-2 px-2.5 py-2 text-xs"
                            >
                              <span className="truncate font-mono text-[11px]">
                                {account}
                              </span>
                              <div className="flex justify-end">
                                <Button
                                  size="sm"
                                  variant="destructive"
                                  className="h-7 px-2 text-[10px]"
                                  disabled={!has("store-account.remove")}
                                  onClick={() => {
                                    send("store-account.remove", {
                                      type: "com.google",
                                      account,
                                    });
                                    setStoreAccounts((current) =>
                                      current.filter(
                                        (value) => value !== account,
                                      ),
                                    );
                                  }}
                                >
                                  {t("workspace.store.remove")}
                                </Button>
                              </div>
                            </div>
                          ))}
                          {storeAccounts.length === 0 ? (
                            <p className="p-6 text-center text-xs text-muted-foreground">
                              {t("workspace.store.empty")}
                            </p>
                          ) : null}
                        </div>
                      </div>
                      <p className="text-[10px] leading-4 text-muted-foreground">
                        {t("workspace.store.vaultHelp")}
                      </p>
                    </div>
                  </section>
                </div>
              </TabsContent>
            </>
          )}
        </Tabs>
      </section>

      <section
        className="workspace-bottom min-h-0 overflow-hidden border bg-card"
        aria-label={t("workspace.tools.bottomAria")}
      >
        {/* Device facts go stale the moment the device changes, and an
            operator opening the tab is asking for them now — so the switch
            itself reprobes rather than waiting for a second click. */}
        <Tabs
          defaultValue="events"
          className="flex h-full min-h-0 flex-col"
          onValueChange={(value) => {
            if (value === "info") readDeviceInfo();
          }}
        >
          <div className="flex h-9 shrink-0 items-center justify-between border-b bg-muted/20 px-2">
            <TabsList className="h-8 justify-start bg-transparent p-0">
              <TabsTrigger value="events" className="h-8 px-3 text-xs">
                {t("workspace.tools.events")}
              </TabsTrigger>
              <TabsTrigger value="logcat" className="h-8 px-3 text-xs">
                <span translate="no">Logcat</span>
                <span className="ml-1 tabular-nums text-muted-foreground">
                  {logs.length}
                </span>
              </TabsTrigger>
              <TabsTrigger value="info" className="h-8 px-3 text-xs">
                <Info className="size-3.5" /> {t("workspace.tools.deviceInfo")}
              </TabsTrigger>
            </TabsList>
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
              aria-label={
                workspaceSlots.bottomCollapsed
                  ? t("workspace.tools.expandBottom")
                  : t("workspace.tools.collapseBottom")
              }
              onClick={workspaceSlots.onToggleBottom}
            >
              {workspaceSlots.bottomCollapsed ? <ChevronUp /> : <ChevronDown />}
              {workspaceSlots.bottomCollapsed
                ? t("workspace.tools.expand")
                : t("workspace.tools.collapse")}
            </Button>
          </div>
          {workspaceSlots.bottomCollapsed ? null : (
            <>
              <TabsContent
                value="events"
                className="m-0 min-h-0 flex-1 overflow-hidden"
              >
                {workspaceSlots.events}
              </TabsContent>
              <TabsContent
                value="logcat"
                className="m-0 min-h-0 flex-1 overflow-hidden"
              >
                <div className="flex h-full min-h-0 flex-col">
                  <div className="flex shrink-0 flex-wrap items-end gap-1.5 border-b p-2">
                    <Button
                      size="sm"
                      className="h-7 text-xs"
                      disabled={!has("logcat")}
                      onClick={() => {
                        send(
                          logRunning ? "logcat.stop" : "logcat.start",
                          logRunning
                            ? {}
                            : { level: logLevel, filters: logFilter },
                        );
                        setLogRunning(!logRunning);
                      }}
                    >
                      <Radio />
                      {logRunning
                        ? t("workspace.logcat.stop")
                        : t("workspace.logcat.start")}
                    </Button>
                    <Label className="grid gap-1 text-[10px]">
                      Level
                      <select
                        className="h-7 border bg-background px-2 text-xs"
                        value={logLevel}
                        onChange={(event) => setLogLevel(event.target.value)}
                      >
                        {[
                          "verbose",
                          "debug",
                          "info",
                          "warn",
                          "error",
                          "fatal",
                        ].map((value) => (
                          <option key={value}>{value}</option>
                        ))}
                      </select>
                    </Label>
                    <Label className="grid w-16 gap-1 text-[10px]">
                      PID
                      <Input
                        className="h-7 px-2 text-xs"
                        inputMode="numeric"
                        value={logPid}
                        onChange={(event) =>
                          setLogPid(event.target.value.replace(/\D/g, ""))
                        }
                      />
                    </Label>
                    <Label className="grid w-16 gap-1 text-[10px]">
                      TID
                      <Input
                        className="h-7 px-2 text-xs"
                        inputMode="numeric"
                        value={logTid}
                        onChange={(event) =>
                          setLogTid(event.target.value.replace(/\D/g, ""))
                        }
                      />
                    </Label>
                    <Label className="grid w-40 gap-1 text-[10px]">
                      Time
                      <Input
                        type="datetime-local"
                        className="h-7 px-2 text-xs"
                        value={logSince}
                        onChange={(event) => setLogSince(event.target.value)}
                      />
                    </Label>
                    <Label className="grid min-w-28 flex-1 gap-1 text-[10px]">
                      Tag
                      <Input
                        className="h-7 px-2 text-xs"
                        value={logTag}
                        onChange={(event) => setLogTag(event.target.value)}
                      />
                    </Label>
                    <Label className="grid min-w-36 flex-[2] gap-1 text-[10px]">
                      Text
                      <Input
                        className="h-7 px-2 text-xs"
                        value={logText}
                        onChange={(event) => setLogText(event.target.value)}
                      />
                    </Label>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs"
                      disabled={!has("logcat")}
                      onClick={() => {
                        setLogs([]);
                        send("logcat.clear-view", {});
                      }}
                    >
                      {t("workspace.logcat.clearLocalView")}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs"
                      disabled={!has("logcat.export") || logs.length === 0}
                      onClick={() => send("logcat.export", { format: "text" })}
                    >
                      <Download />
                      {t("workspace.logcat.export")}
                    </Button>
                  </div>
                  <ScrollArea className="min-h-0 flex-1 bg-muted/10">
                    <pre className="min-w-[60rem] whitespace-pre-wrap break-all p-2 font-mono text-[11px] leading-5">
                      {logs
                        .map(
                          (entry) =>
                            `${entry.timestamp} ${entry.pid}:${entry.tid} ${entry.level}/${entry.tag}: ${entry.text}`,
                        )
                        .join("\n") || t("workspace.logcat.waiting")}
                    </pre>
                  </ScrollArea>
                </div>
              </TabsContent>
              <TabsContent
                value="info"
                className="m-0 min-h-0 flex-1 overflow-hidden"
              >
                <div className="flex h-full min-h-0 flex-col">
                  <div className="flex shrink-0 items-center justify-between gap-2 border-b px-2 py-1.5">
                    <span className="text-[11px] text-muted-foreground">
                      {deviceInfoReading
                        ? t("workspace.deviceInfo.reading")
                        : Object.keys(deviceInfo).length === 0
                          ? t("workspace.deviceInfo.unread")
                          : deviceInfoAt
                            ? t("workspace.deviceInfo.readCountAt", {
                                count: Object.keys(deviceInfo).length,
                                time: new Date(
                                  deviceInfoAt,
                                ).toLocaleTimeString(),
                              })
                            : t("workspace.deviceInfo.readCount", {
                                count: Object.keys(deviceInfo).length,
                              })}
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs"
                      disabled={!has("device-info") || deviceInfoReading}
                      onClick={readDeviceInfo}
                    >
                      {deviceInfoReading ? (
                        <LoaderCircle className="animate-spin" />
                      ) : (
                        <RefreshCw />
                      )}
                      {t("workspace.deviceInfo.reread")}
                    </Button>
                  </div>
                  <ScrollArea className="min-h-0 flex-1">
                    {workspaceSlots.info}
                    <div className="grid gap-2 p-2 sm:grid-cols-2 xl:grid-cols-3">
                      {deviceInfoGroups.map((group) => (
                        <section
                          key={group.titleKey}
                          className={toolSectionClass}
                        >
                          <header>
                            <span>{t(group.titleKey)}</span>
                          </header>
                          <dl className="grid grid-cols-[8rem_1fr] gap-x-2 gap-y-1 p-2 text-[11px]">
                            {group.fields.map(([name, label]) => (
                              <Fragment key={name}>
                                <dt className="truncate text-muted-foreground">
                                  {t(label)}
                                </dt>
                                <dd className="truncate">
                                  {deviceInfoText(deviceInfo[name])}
                                </dd>
                              </Fragment>
                            ))}
                          </dl>
                        </section>
                      ))}
                    </div>
                  </ScrollArea>
                </div>
              </TabsContent>
            </>
          )}
        </Tabs>
      </section>

      <AlertDialog
        open={adbKeyChallenge !== null}
        onOpenChange={(open) => {
          if (!open && !adbKeySubmitting) {
            setAdbKeyChallenge(null);
            setChallengedPublicKey("");
          }
        }}
      >
        {/* The pasted key is several lines tall, so the body scrolls and the
            footer stays pinned; otherwise "添加公钥" is pushed off-screen. */}
        <AlertDialogContent className="flex max-h-[90svh] flex-col">
          <AlertDialogHeader className="shrink-0">
            <AlertDialogTitle>
              {adbKeyChallenge?.publicKey
                ? t("workspace.adbKey.confirmTitle")
                : t("workspace.adbKey.title")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {adbKeyChallenge?.publicKey
                ? t("workspace.adbKey.confirmBody")
                : t("workspace.adbKey.body")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto">
            {adbKeyChallenge?.remoteAddress ? (
              <div>
                <Label>{t("workspace.adbKey.sourceIp")}</Label>
                <pre className="mt-1 overflow-x-auto border bg-muted/30 p-2 text-xs">
                  {adbKeyChallenge.remoteAddress}
                </pre>
              </div>
            ) : null}
            <div>
              <Label>
                {adbKeyChallenge?.publicKey
                  ? t("workspace.adbKey.titleLabel")
                  : t("workspace.adbKey.device")}
              </Label>
              <pre className="mt-1 overflow-x-auto border bg-muted/30 p-2 text-xs">
                {adbKeyChallenge?.title}
              </pre>
            </div>
            <div>
              <Label>{t("workspace.adbKey.fingerprint")}</Label>
              <pre className="mt-1 overflow-x-auto border bg-muted/30 p-2 text-xs">
                {adbKeyChallenge?.fingerprint}
              </pre>
            </div>
            <div className="space-y-1">
              <Label htmlFor="challenged-adb-public-key-workspace">
                {adbKeyChallenge?.publicKey
                  ? t("workspace.adbKey.publicKeyPlain")
                  : t("workspace.adbKey.publicKey")}
              </Label>
              <Textarea
                id="challenged-adb-public-key-workspace"
                rows={4}
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                readOnly={Boolean(adbKeyChallenge?.publicKey)}
                value={challengedPublicKey}
                onChange={(event) => setChallengedPublicKey(event.target.value)}
                placeholder={t("workspace.adbKey.placeholder")}
              />
            </div>
          </div>
          <AlertDialogFooter className="shrink-0">
            <AlertDialogCancel disabled={adbKeySubmitting}>
              {adbKeyChallenge?.publicKey
                ? t("workspace.adbKey.deny")
                : t("common.cancel")}
            </AlertDialogCancel>
            <Button
              disabled={adbKeySubmitting || !challengedPublicKey.trim()}
              onClick={() => void acceptAdbKeyChallenge()}
            >
              {adbKeySubmitting
                ? t("workspace.adbKey.submitting")
                : adbKeyChallenge?.publicKey
                  ? t("workspace.adbKey.allow")
                  : t("workspace.adbKey.add")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <Dialog
        open={screenshotPreview !== null}
        onOpenChange={(open) => {
          if (!open) closeScreenshotPreview();
        }}
      >
        <DialogContent className="flex max-h-[90svh] flex-col gap-3 sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>{t("workspace.screenshot.previewTitle")}</DialogTitle>
            <DialogDescription>
              {screenshotPreview
                ? `${new Date(screenshotPreview.item.capturedAt).toLocaleString()} · ${
                    screenshotPreview.item.width &&
                    screenshotPreview.item.height
                      ? `${screenshotPreview.item.width}×${screenshotPreview.item.height}`
                      : t("workspace.screenshot.unknownResolution")
                  } · ${screenshotFileSize(screenshotPreview.item.size)}`
                : ""}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-wrap items-center gap-1.5">
            {(["fit", 50, 100, 200] as const).map((zoom) => (
              <Button
                key={zoom}
                size="sm"
                variant={screenshotZoom === zoom ? "secondary" : "ghost"}
                className="h-7 px-2 text-[11px]"
                onClick={() => setScreenshotZoom(zoom)}
              >
                {zoom === "fit" ? t("workspace.screenshot.fit") : `${zoom}%`}
              </Button>
            ))}
            <Button
              size="sm"
              variant="outline"
              className="ml-auto h-7 px-2 text-[11px]"
              disabled={!has("screenshot.download")}
              onClick={() => {
                if (screenshotPreview)
                  void runDownload(
                    screenshotPreview.item.downloadRef,
                    "screenshot.download",
                  );
              }}
            >
              <Download /> {t("workspace.screenshot.downloadAction")}
            </Button>
          </div>
          <ScrollArea className="min-h-0 flex-1 rounded-md border bg-muted/20">
            {screenshotPreview ? (
              <div
                className="flex min-h-[16rem] cursor-zoom-out justify-center p-2"
                onClick={closeScreenshotPreview}
              >
                <img
                  src={screenshotPreview.url}
                  alt={t("workspace.screenshot.previewAlt")}
                  className={
                    screenshotZoom === "fit"
                      ? "max-h-[60svh] w-auto max-w-full object-contain"
                      : "h-auto max-w-none"
                  }
                  style={
                    screenshotZoom === "fit"
                      ? undefined
                      : { width: `${screenshotZoom}%` }
                  }
                />
              </div>
            ) : null}
          </ScrollArea>
        </DialogContent>
      </Dialog>
    </div>
  );
}
