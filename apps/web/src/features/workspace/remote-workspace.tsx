import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  PERMISSIONS,
  type AuthContext,
  type WorkspaceCapability,
  type WorkspaceSession,
} from "@redroid/shared";
import { UI_DUMP_COMMAND } from "@redroid/ui-automation/selector";
import {
  ArrowLeft,
  Bug,
  Camera,
  CircleStop,
  CircleDot,
  Command,
  Columns2,
  ExternalLink,
  Eye,
  EyeOff,
  FastForward,
  FolderOpen,
  Globe,
  Home,
  Layers,
  LayoutGrid,
  LoaderCircle,
  Maximize,
  Menu,
  Minimize,
  PanelLeft,
  PanelTop,
  Play,
  Power,
  PowerOff,
  RefreshCw,
  Rewind,
  RotateCcw,
  RotateCw,
  Save,
  Search,
  Send,
  Settings,
  ShieldCheck,
  SkipBack,
  SkipForward,
  Square,
  Store,
  Trash2,
  Unplug,
  Upload,
  Volume1,
  Volume2,
  VolumeX,
  Wifi,
} from "lucide-react";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";

import {
  createAutomationScript,
  getRemoteWorkspace,
  heartbeatControl,
  issueControlTicket,
  releaseControl,
  reprobeWorkspaceCapabilities,
  uploadWorkspaceApk,
} from "@/api";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import i18n from "@/i18n";
import { H264Player } from "./h264-player.js";
import { allocateRemoteContact, mapRemotePointer } from "./remote-pointer.js";
import { fitRemoteCaptureSize } from "./remote-screen.js";
import {
  browserH264Support,
  negotiateScreenFormat,
  parseScreenFrame,
  type ScreenFormat,
} from "./screen-frame.js";
import { APK_UPLOAD_MAX_BYTES } from "./workspace-content.js";
import { Phase5Tools, PHASE5_BASE_OFF_HELP } from "./phase5-tools.js";
import {
  appendWorkspaceMessage,
  isPhase5WorkspaceMessage,
  remoteDebugEndpointAfterAck,
  workspaceFollowupAfterAck,
  type WorkspaceMessageEnvelope,
} from "./workspace-events.js";
import {
  shouldReconnectWorkspaceSocket,
  workspaceCloseReason,
} from "./workspace-connection.js";
import { formatShellNotice } from "./shell-line-editor.js";
import type { ShellMode, ShellTerminalHandle } from "./shell-terminal.js";
import {
  formatScriptDraft,
  materializeSession,
  parseScriptDraft,
  type SessionGesture,
} from "./session-script.js";
import { RecordingSnapshots } from "./recording-snapshots.js";

// xterm and its addons are a few hundred kilobytes that only the Shell tab
// needs, so they stay out of the initial bundle.
const ShellTerminal = lazy(() => import("./shell-terminal.js"));

/** Matches the replay budget the terminal keeps for its own scrollback. */
const SHELL_SCROLLBACK_BYTES = 256 * 1024;

type ConnectionState =
  "connecting" | "ready" | "reconnecting" | "closed" | "error";
type RemoteEvent = {
  id: string;
  at: string;
  level: "info" | "error";
  text: string;
};
type Application = {
  packageName: string;
  name: string;
  system: boolean;
  activities: string[];
};
type ServerMessage = {
  type?: string;
  replyTo?: string;
  error?: { code?: string; message?: string };
  payload?: Record<string, unknown>;
};
/**
 * One APK on its way onto the device. Upload and install are a single job now,
 * so the queue carries a per-file outcome instead of one shared machine state.
 */
type ApkTask = {
  id: string;
  name: string;
  state:
    "queued" | "uploading" | "installing" | "installed" | "error" | "canceled";
  progress: number;
  error: string | null;
};
/** A queued task's payload: a picked file, or a transfer resumed from the bridge. */
type ApkJob = {
  id: string;
  name: string;
  file: File | null;
  uploadRef: string | null;
};

/**
 * A collapsed panel keeps its tab strip and nothing else, and that same height
 * is all the tools panel is asked to reserve when the divider is dragged up.
 */
const TOOLS_COLLAPSED_PX = 36;

/** An install can outlast a big APK's dexopt, but never a dead socket. */
const APK_INSTALL_TIMEOUT_MS = 10 * 60 * 1000;
const UI_DUMP_TIMEOUT_MS = 16_000;
const TAP_MOVE_THRESHOLD_PX = 24;

const capabilityOrder: WorkspaceCapability[] = [
  "screen",
  "input",
  "keyboard-rotation",
  "clipboard.read",
  "clipboard.write",
  "apps.list",
  "apps.install",
  "apps.launch",
  "apps.stop",
  "apps.uninstall",
  "shell",
  "navigation",
  "remote-debug",
  "remote-debug.revoke",
  "logcat",
  "logcat.export",
  "screenshot",
  "screenshot.download",
  "files.list",
  "files.download",
  "files.upload",
  "advanced-input",
  "port-forward",
  "port-forward.list",
  "device-reboot",
  "store-account.list",
  "store-account.remove",
  "store-account.add",
  "device-settings.ringer",
  "device-settings.wifi",
  "device-settings.bluetooth",
  "device-info",
];

const statusLabelKey: Record<ConnectionState, string> = {
  connecting: "workspace.status.connecting",
  ready: "workspace.status.ready",
  reconnecting: "workspace.status.reconnecting",
  closed: "workspace.status.closed",
  error: "workspace.status.error",
};

const keyName = {
  back: "BACK",
  home: "HOME",
  app_switch: "APP_SWITCH",
  menu: "MENU",
} as const;

const settingsShortcuts = [
  { id: "app-store", icon: Store },
  { id: "browser", icon: Globe },
  { id: "files", icon: FolderOpen },
  { id: "system-settings", icon: Settings },
  { id: "developer-options", icon: Bug },
  { id: "app-list", icon: LayoutGrid },
  { id: "permissions", icon: ShieldCheck },
  { id: "wifi", icon: Wifi },
] as const;

const keyboardKey: Record<string, string> = {
  Backspace: "del",
  Tab: "tab",
  Enter: "enter",
  Escape: "escape",
  Delete: "forward_del",
};

export function RemoteWorkspace({
  context,
  sessionId,
}: {
  context: AuthContext;
  sessionId: string;
}) {
  const { t } = useTranslation();
  const [workspace, setWorkspace] = useState<WorkspaceSession | null>(null);
  const [connection, setConnection] = useState<ConnectionState>("connecting");
  const [events, setEvents] = useState<RemoteEvent[]>([]);
  const [screenUrl, setScreenUrl] = useState<string | null>(null);
  /** The negotiated stream format (01 §5.4); null: this browser can show none. */
  const [screenFormat, setScreenFormat] = useState<ScreenFormat | null>(
    "image/jpeg",
  );
  /** The H.264 player has drawn its first frame. */
  const [videoReady, setVideoReady] = useState(false);
  const [screenFault, setScreenFault] = useState<"decode" | null>(null);
  /** The bridge fell back to snapshots: the encoder does not work (D5). */
  const [degraded, setDegraded] = useState(false);
  const [screenVisible, setScreenVisible] = useState(true);
  const [clipboardText, setClipboardText] = useState("");
  const [apps, setApps] = useState<Application[]>([]);
  const [uninstallTarget, setUninstallTarget] = useState<Application | null>(
    null,
  );
  const [powerAction, setPowerAction] = useState<"reboot" | "power-off" | null>(
    null,
  );
  const [shellId, setShellId] = useState<string | null>(null);
  const [shellSearch, setShellSearch] = useState("");
  const [shellMode, setShellMode] = useState<ShellMode>("oneshot");
  /** Set when the bridge closed the session for good, so the UI can explain it. */
  const [closedCode, setClosedCode] = useState<number | null>(null);
  const [navigationUrl, setNavigationUrl] = useState("");
  const [debugEndpoint, setDebugEndpoint] = useState<string | null>(null);
  const [apkTasks, setApkTasks] = useState<ApkTask[]>([]);
  const [rotation, setRotation] = useState<0 | 90 | 180 | 270>(0);
  const [screenWidth, setScreenWidth] = useState(390);
  const [bottomHeight, setBottomHeight] = useState(230);
  const [bottomCollapsed, setBottomCollapsed] = useState(false);
  const [toolsCollapsed, setToolsCollapsed] = useState(false);
  // Screen left, tools stacked on the right. The phone is portrait, so a wide
  // bottom panel wastes the space beside it on any normal desktop width.
  const [layoutMode, setLayoutMode] = useState<"wide-bottom" | "side-stack">(
    "side-stack",
  );
  const [fullscreen, setFullscreen] = useState(false);
  const [phase5Messages, setPhase5Messages] = useState<
    WorkspaceMessageEnvelope[]
  >([]);
  const socketRef = useRef<WebSocket | null>(null);
  const screenContainerRef = useRef<HTMLElement | null>(null);
  const workspaceGridRef = useRef<HTMLDivElement | null>(null);
  const keyboardInputRef = useRef<HTMLInputElement | null>(null);
  const nativeDisplayRef = useRef({ width: 720, height: 1280 });
  const screenFormatRef = useRef<ScreenFormat>("image/jpeg");
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const playerRef = useRef<H264Player | null>(null);
  const sequenceRef = useRef(0);
  const reconnectRef = useRef(0);
  const reconnectTimerRef = useRef<number | null>(null);
  const apkAbortRef = useRef<AbortController | null>(null);
  /** Jobs wait here so a batch installs one at a time on a single device. */
  const apkJobsRef = useRef<ApkJob[]>([]);
  const apkRunningRef = useRef(false);
  /** Transfers the bridge is still holding, so 清空队列 can release them. */
  const apkPendingRefsRef = useRef(new Set<string>());
  /** Set while an app.install command is in flight, so its reply can be awaited. */
  const apkInstallWaiterRef = useRef<{
    requestId: string;
    settle: (result: { ok: boolean; error: string | null }) => void;
  } | null>(null);
  const dumpWaiterRef = useRef<{
    requestId: string;
    settle: (xml: string | null) => void;
  } | null>(null);
  const pendingRecordRef = useRef<{
    startX: number;
    startY: number;
    xml: string | null;
  } | null>(null);
  const recordingRef = useRef(false);
  const [recording, setRecording] = useState(false);
  // Whether the screen the next tap lands on has been read (see
  // recording-snapshots.ts); the badge asks the operator to wait otherwise.
  const [snapshotReady, setSnapshotReady] = useState(false);
  const requestDumpRef = useRef<() => Promise<string | null>>(async () => null);
  const snapshotsRef = useRef<RecordingSnapshots | null>(null);
  const snapshots = () => {
    snapshotsRef.current ??= new RecordingSnapshots({
      dump: () => requestDumpRef.current(),
      schedule: (callback, delayMs) => {
        const timer = window.setTimeout(callback, delayMs);
        return () => window.clearTimeout(timer);
      },
      now: () => Date.now(),
      onReadyChange: setSnapshotReady,
    });
    return snapshotsRef.current;
  };
  const [recordedGestures, setRecordedGestures] = useState<SessionGesture[]>(
    [],
  );
  const [scriptDraft, setScriptDraft] = useState<string | null>(null);
  const [savingScript, setSavingScript] = useState(false);
  const pendingRef = useRef(new Map<string, string>());
  const intentionalCloseRef = useRef(false);
  /** Every connect attempt supersedes the one before it. */
  const connectGenerationRef = useRef(0);
  const inputEnabledRef = useRef(
    document.visibilityState === "visible" && document.hasFocus(),
  );
  const activePointersRef = useRef(new Set<number>());
  const pointerContactsRef = useRef(new Map<number, number>());
  const shellRef = useRef<ShellTerminalHandle | null>(null);
  // Scrollback and history outlive the terminal: Radix unmounts the Shell tab
  // whenever another tool tab is selected.
  const shellScrollbackRef = useRef("");
  const shellHistoryRef = useRef<string[]>([]);
  const shellGreetedRef = useRef(false);
  // The terminal can ask for the session id inside the same handler that just
  // changed it, so the id is mirrored into a ref rather than read from state.
  const shellIdRef = useRef<string | null>(null);
  /** True while the device is running a command, across terminal unmounts. */
  const shellBusyRef = useRef(false);
  /** `pty` once the bridge reports it dialled adb directly. */
  const shellModeRef = useRef<ShellMode>("oneshot");
  /** Last size sent to the bridge, so an unchanged resize is not re-sent. */
  const shellSizeRef = useRef<{ cols: number; rows: number } | null>(null);

  const setShellSession = useCallback((next: string | null) => {
    shellIdRef.current = next;
    setShellId(next);
  }, []);

  /**
   * Terminal output keeps arriving while another tool tab is selected and the
   * terminal is unmounted, so it goes straight to the scrollback that the next
   * mount replays.
   */
  const emitShell = useCallback((data: string) => {
    if (shellRef.current) {
      shellRef.current.write(data);
      return;
    }
    shellScrollbackRef.current = `${shellScrollbackRef.current}${data}`.slice(
      -SHELL_SCROLLBACK_BYTES,
    );
  }, []);

  const noticeShell = useCallback(
    (text: string, tone: "info" | "error" = "info") =>
      emitShell(formatShellNotice(text, tone)),
    [emitShell],
  );

  /** Re-arms the prompt unless a command is still running on the device. */
  const settleShell = useCallback(() => {
    shellBusyRef.current = false;
    shellRef.current?.prompt();
  }, []);

  const appendEvent = useCallback((level: "info" | "error", text: string) => {
    setEvents((current) =>
      [
        { id: crypto.randomUUID(), at: new Date().toISOString(), level, text },
        ...current,
      ].slice(0, 80),
    );
  }, []);

  // Fullscreen targets the document element, not the workspace: dialogs,
  // tooltips and toasts portal to body, and a fullscreen subtree would hide
  // every one of them. The shell chrome is hidden by CSS instead.
  const toggleFullscreen = useCallback(async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      toast.error(i18n.t("workspace.toast.fullscreenDenied"));
    }
  }, []);

  // Esc and F11 also leave fullscreen, so the flag follows the document
  // rather than the button.
  useEffect(() => {
    const sync = () => {
      const active = document.fullscreenElement !== null;
      setFullscreen(active);
      document.documentElement.toggleAttribute(
        "data-workspace-fullscreen",
        active,
      );
    };
    sync();
    document.addEventListener("fullscreenchange", sync);
    return () => {
      document.removeEventListener("fullscreenchange", sync);
      document.documentElement.removeAttribute("data-workspace-fullscreen");
    };
  }, []);

  const send = useCallback((type: string, payload: Record<string, unknown>) => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    sequenceRef.current += 1;
    const id = `msg_${crypto.randomUUID().replaceAll("-", "")}`;
    pendingRef.current.set(id, type);
    socket.send(
      JSON.stringify({
        version: 1,
        id,
        sequence: sequenceRef.current,
        type,
        payload,
      }),
    );
    return id;
  }, []);

  const has = useCallback(
    (capability: WorkspaceCapability) =>
      workspace?.capabilities[capability] === "supported",
    [workspace],
  );

  const requestDump = useCallback(
    () =>
      new Promise<string | null>((resolve) => {
        if (!has("shell") || dumpWaiterRef.current) {
          resolve(null);
          return;
        }
        const requestId = send("shell.command", {
          command: UI_DUMP_COMMAND,
          timeoutMs: 15_000,
        });
        if (!requestId) {
          resolve(null);
          return;
        }
        const timer = window.setTimeout(() => {
          if (dumpWaiterRef.current?.requestId !== requestId) return;
          dumpWaiterRef.current = null;
          resolve(null);
        }, UI_DUMP_TIMEOUT_MS);
        dumpWaiterRef.current = {
          requestId,
          settle: (xml) => {
            window.clearTimeout(timer);
            resolve(xml);
          },
        };
      }),
    [has, send],
  );

  requestDumpRef.current = requestDump;
  // Stop background snapshots when the workspace goes away.
  useEffect(() => () => snapshotsRef.current?.stop(), []);

  const appendGesture = (gesture: SessionGesture) => {
    setRecordedGestures((current) => [...current, gesture]);
  };

  /**
   * Opens the shell at the terminal's real size. Sending the actual geometry
   * up front avoids a follow-up `shell.resize`, which would otherwise land
   * inside the bridge's 250ms sensitive-command window and be rejected.
   */
  const openShell = useCallback(() => {
    const size = shellRef.current?.size() ?? { cols: 120, rows: 36 };
    shellSizeRef.current = size;
    send("shell.open", size);
  }, [send]);

  const connect = useCallback(async () => {
    // The ticket exchange below is several awaits long. Without this guard a
    // slow attempt could install its socket behind a newer one, leaving two
    // live sockets on one control session — which the bridge resolves by
    // evicting one with 4009, and the evicted side reconnects, forever.
    const generation = (connectGenerationRef.current += 1);
    const superseded = () => connectGenerationRef.current !== generation;
    setConnection(reconnectRef.current > 0 ? "reconnecting" : "connecting");
    try {
      let current = await getRemoteWorkspace(sessionId);
      if (superseded()) return;
      if (
        [
          "clipboard.read",
          "screenshot",
          "screenshot.download",
          "store-account.list",
          "store-account.remove",
          "store-account.add",
          "device-settings.ringer",
          "device-settings.wifi",
          "device-settings.bluetooth",
          "device-info",
        ].some((capability) =>
          // An absent key means this API build has no such capability at all,
          // which a reprobe cannot change.
          ["unknown", "stale"].includes(
            current.capabilities[capability as WorkspaceCapability] ?? "",
          ),
        )
      )
        current = await reprobeWorkspaceCapabilities(
          sessionId,
          context.csrfToken,
        );
      if (superseded()) return;
      setWorkspace(current);
      if (current.status !== "active" && current.status !== "reconnecting") {
        setConnection("closed");
        appendEvent(
          "error",
          i18n.t("workspace.events.sessionStopped", { status: current.status }),
        );
        return;
      }
      const capabilities = capabilityOrder.filter(
        (capability) => current.capabilities[capability] === "supported",
      );
      if (capabilities.length === 0) {
        setConnection("error");
        appendEvent("error", i18n.t("workspace.events.noCapabilities"));
        return;
      }
      const ticket = await issueControlTicket(
        sessionId,
        context.csrfToken,
        capabilities,
      );
      if (superseded()) return;
      // Retire a socket that is somehow still open before installing the new
      // one; nulling the ref first stops its close handler from reconnecting.
      const stale = socketRef.current;
      if (stale) {
        socketRef.current = null;
        stale.close(1000, "superseded_by_reconnect");
      }
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const target = new URL(
        ticket.websocketPath,
        `${protocol}//${window.location.host}`,
      );
      const socket = new WebSocket(target, [
        ticket.protocol,
        `redroid-ticket.${ticket.value}`,
      ]);
      // 03 §5: the first byte of a binary frame says what it carries.
      socket.binaryType = "arraybuffer";
      socketRef.current = socket;
      socket.onmessage = (message) => {
        if (message.data instanceof ArrayBuffer) {
          const frame = parseScreenFrame(message.data);
          if (frame.kind === "h264") playerRef.current?.push(frame);
          else if (frame.kind === "image") {
            const next = URL.createObjectURL(
              new Blob([message.data], { type: frame.mime }),
            );
            setScreenUrl((previous) => {
              if (previous) URL.revokeObjectURL(previous);
              return next;
            });
          }
          return;
        }
        let value: ServerMessage;
        try {
          value = JSON.parse(String(message.data)) as ServerMessage;
        } catch {
          appendEvent("error", i18n.t("workspace.events.unrecognizedMessage"));
          return;
        }
        if (isPhase5WorkspaceMessage(value.type))
          setPhase5Messages((currentMessages) =>
            appendWorkspaceMessage(currentMessages, value),
          );
        if (value.type === "session.ready") {
          reconnectRef.current = 0;
          setClosedCode(null);
          setShellSession(null);
          shellBusyRef.current = false;
          shellRef.current?.lock();
          setConnection("ready");
          appendEvent("info", i18n.t("workspace.events.bound"));
          const readyScreen = value.payload?.screen as
            | { width?: unknown; height?: unknown; rotation?: unknown }
            | undefined;
          if (
            Number.isFinite(Number(readyScreen?.width)) &&
            Number(readyScreen?.width) > 0 &&
            Number.isFinite(Number(readyScreen?.height)) &&
            Number(readyScreen?.height) > 0
          )
            nativeDisplayRef.current = {
              width: Number(readyScreen?.width),
              height: Number(readyScreen?.height),
            };
          if ([0, 90, 180, 270].includes(Number(readyScreen?.rotation)))
            setRotation(Number(readyScreen?.rotation) as 0 | 90 | 180 | 270);
          const width = Math.min(window.innerWidth, 1280);
          const capture = fitRemoteCaptureSize(
            width,
            Math.round(width * 1.6),
            nativeDisplayRef.current.width,
            nativeDisplayRef.current.height,
          );
          // H.264 when the bridge offers it and this browser decodes it. The
          // player exists before the configure goes out: the config packet
          // comes once, ahead of the first keyframe.
          void negotiateScreenFormat(
            value.payload?.screenFormats,
            browserH264Support(),
          )
            .then((format) => {
              if (socketRef.current !== socket) return;
              setScreenFault(null);
              setVideoReady(false);
              setDegraded(false);
              setScreenFormat(format);
              playerRef.current?.close();
              playerRef.current = null;
              if (!format) return;
              screenFormatRef.current = format;
              if (format === "video/h264" && canvasRef.current)
                playerRef.current = new H264Player({
                  canvas: canvasRef.current,
                  onFirstFrame: () => setVideoReady(true),
                  onError: () => setScreenFault("decode"),
                });
              send("screen.configure", { enabled: true, ...capture, format });
            })
            .catch(() => setScreenFormat(null));
          // The terminal opens with the session instead of behind a button;
          // the bridge reaps an idle shell after 15 minutes and the input path
          // reopens it on demand.
          if (current.capabilities.shell === "supported") openShell();
          if (current.capabilities["apps.install"] === "supported")
            send("app.install.status", {});
          if (current.capabilities["apps.list"] === "supported")
            send("apps.list", { cursor: 0, limit: 200 });
          if (current.capabilities["files.list"] === "supported")
            send("file.list", { path: "/storage/emulated/0" });
          if (current.capabilities.screenshot === "supported")
            send("screenshot.list", {});
        } else if (value.type === "command.error") {
          if (
            value.replyTo &&
            apkInstallWaiterRef.current?.requestId === value.replyTo
          ) {
            const waiter = apkInstallWaiterRef.current;
            apkInstallWaiterRef.current = null;
            waiter.settle({
              ok: false,
              error:
                value.error?.message ??
                value.error?.code ??
                i18n.t("workspace.toast.apkInstallFailed"),
            });
          }
          if (
            value.replyTo &&
            dumpWaiterRef.current?.requestId === value.replyTo
          ) {
            const waiter = dumpWaiterRef.current;
            dumpWaiterRef.current = null;
            waiter.settle(null);
          }
          if (
            value.replyTo &&
            pendingRef.current.get(value.replyTo) === "app.launch"
          )
            toast.error(
              value.error?.message ?? i18n.t("workspace.toast.appLaunchFailed"),
            );
          const failed = value.replyTo
            ? pendingRef.current.get(value.replyTo)
            : undefined;
          if (failed === "shell.open") {
            setShellSession(null);
            noticeShell(
              i18n.t("workspace.shell.cannotOpen", {
                code: value.error?.code ?? "STF_COMMAND_FAILED",
              }),
              "error",
            );
          }
          if (failed === "shell.input") {
            // The bridge reaps an idle shell after 15 minutes; reopening is the
            // recovery, not an error the operator has to act on.
            if (value.error?.code === "SHELL_TIMEOUT") {
              setShellSession(null);
              noticeShell(i18n.t("workspace.shell.timedOut"));
              openShell();
            } else {
              noticeShell(
                i18n.t("workspace.shell.notExecuted", {
                  code: value.error?.code ?? "STF_COMMAND_FAILED",
                }),
                "error",
              );
              settleShell();
            }
          }
          if (value.replyTo) pendingRef.current.delete(value.replyTo);
          appendEvent(
            "error",
            `${value.error?.code ?? "STF_COMMAND_FAILED"} · ${value.error?.message ?? i18n.t("workspace.events.remoteCommandFailed")}`,
          );
        } else if (value.type === "screen.control") {
          // Snapshot mode and back (01 §5.3). On the way back the keyframe
          // has already reached the player, so it is not reset here.
          if (value.payload?.mode === "degraded") setDegraded(true);
          else if (value.payload?.mode === "video") setDegraded(false);
        } else if (
          value.type === "screen.error" &&
          value.payload?.code === "SCREEN_ENCODER_UNAVAILABLE"
        ) {
          // Snapshots keep coming; an automatic re-configure here would ask
          // the bridge to retry video every second.
          setDegraded(true);
          appendEvent("error", i18n.t("workspace.screen.degradedBanner"));
        } else if (
          value.type === "screen.disconnected" ||
          value.type === "screen.error"
        ) {
          appendEvent("error", i18n.t("workspace.events.screenDisconnected"));
          playerRef.current?.reset();
          window.setTimeout(() => {
            const width = Math.min(window.innerWidth, 1280);
            send("screen.configure", {
              enabled: true,
              ...fitRemoteCaptureSize(
                width,
                Math.min(Math.round(window.innerWidth * 1.6), 2048),
                nativeDisplayRef.current.width,
                nativeDisplayRef.current.height,
              ),
              format: screenFormatRef.current,
            });
          }, 1_000);
        } else if (value.type === "shell.output") {
          emitShell(String(value.payload?.data ?? ""));
        } else if (value.type === "shell.exit") {
          const exitCode = Number(value.payload?.exitCode);
          appendEvent(
            "info",
            i18n.t("workspace.events.shellExitCode", {
              code: String(value.payload?.exitCode ?? "unknown"),
            }),
          );
          if (shellModeRef.current === "pty") {
            // The device shell itself exited, so the bridge has torn the
            // session down; there is nothing left to prompt on.
            noticeShell(i18n.t("workspace.shell.exited", { code: exitCode }));
            shellBusyRef.current = false;
            setShellSession(null);
            shellRef.current?.lock();
          } else {
            // A zero exit is the normal case and needs no annotation.
            if (exitCode !== 0)
              noticeShell(
                i18n.t("workspace.shell.exitCode", { code: exitCode }),
                "error",
              );
            settleShell();
          }
        } else if (value.type === "shell.error") {
          const code = String(value.payload?.code ?? "STF_COMMAND_FAILED");
          appendEvent(
            "error",
            i18n.t("workspace.events.shellFailed", { code }),
          );
          noticeShell(i18n.t("workspace.shell.execFailed", { code }), "error");
          if (shellModeRef.current === "pty") {
            shellBusyRef.current = false;
            setShellSession(null);
            shellRef.current?.lock();
          } else settleShell();
        } else if (value.type === "app.install.progress") {
          const progress = value.payload?.progress;
          if (typeof progress === "number")
            setApkTasks((tasks) =>
              tasks.map((task) =>
                task.state === "installing" ? { ...task, progress } : task,
              ),
            );
        } else if (value.type === "command.ack") {
          const commandType = value.replyTo
            ? pendingRef.current.get(value.replyTo)
            : undefined;
          if (value.replyTo) pendingRef.current.delete(value.replyTo);
          const payload = value.payload ?? {};
          if (
            value.replyTo &&
            apkInstallWaiterRef.current?.requestId === value.replyTo
          ) {
            const waiter = apkInstallWaiterRef.current;
            apkInstallWaiterRef.current = null;
            waiter.settle({ ok: true, error: null });
          }
          if (
            value.replyTo &&
            dumpWaiterRef.current?.requestId === value.replyTo
          ) {
            const waiter = dumpWaiterRef.current;
            dumpWaiterRef.current = null;
            const output =
              typeof payload.output === "string" ? payload.output : "";
            waiter.settle(
              payload.truncated === true || !output.includes("<hierarchy")
                ? null
                : output,
            );
          }
          if (commandType === "app.uninstall")
            toast.success(i18n.t("workspace.toast.appUninstalled"));
          if (commandType === "settings.shortcut")
            toast[payload.fallback === "device-info" ? "info" : "success"](
              payload.fallback === "device-info"
                ? i18n.t("workspace.toast.developerFallback")
                : i18n.t("workspace.toast.shortcutOpened"),
            );
          if (commandType === "app.launch")
            toast.success(i18n.t("workspace.toast.appLaunched"));
          if (commandType === "app.stop")
            toast.success(i18n.t("workspace.toast.appStopped"));
          for (const followup of workspaceFollowupAfterAck(commandType))
            send(followup, { cursor: 0, limit: 200 });
          setDebugEndpoint((currentEndpoint) =>
            remoteDebugEndpointAfterAck(currentEndpoint, commandType, payload),
          );
          if (commandType === "app.install.status") {
            // A transfer left in "uploaded" means the upload survived a reload
            // that the install did not. Finishing it is the whole intent.
            const transfers = Array.isArray(payload.transfers)
              ? (payload.transfers as Array<{
                  uploadRef: string;
                  fileName?: string;
                  state: string;
                  errorCode: string | null;
                }>)
              : [];
            for (const transfer of transfers) {
              if (transfer.errorCode)
                appendEvent(
                  "error",
                  i18n.t("workspace.events.apkResumeStatus", {
                    code: transfer.errorCode,
                  }),
                );
              if (transfer.state !== "uploaded") continue;
              if (apkPendingRefsRef.current.has(transfer.uploadRef)) continue;
              apkPendingRefsRef.current.add(transfer.uploadRef);
              const id = `apk_${crypto.randomUUID().replaceAll("-", "")}`;
              const name =
                transfer.fileName ?? i18n.t("workspace.apk.uploadedName");
              apkJobsRef.current.push({
                id,
                name,
                file: null,
                uploadRef: transfer.uploadRef,
              });
              setApkTasks((tasks) => [
                ...tasks,
                { id, name, state: "queued", progress: 0, error: null },
              ]);
            }
            void drainApkQueue();
          }
          if (Array.isArray(payload.applications))
            setApps(payload.applications as Application[]);
          if (typeof payload.shellSessionId === "string") {
            setShellSession(payload.shellSessionId);
            if (commandType === "shell.open") {
              const mode: ShellMode =
                payload.mode === "pty" ? "pty" : "oneshot";
              shellModeRef.current = mode;
              setShellMode(mode);
              shellRef.current?.setMode(mode);
              if (!shellGreetedRef.current) {
                shellGreetedRef.current = true;
                noticeShell(
                  mode === "pty"
                    ? i18n.t("workspace.shell.ptyGreeting")
                    : i18n.t("workspace.shell.oneshotGreeting"),
                );
              }
              settleShell();
            }
          }
          if (typeof payload.text === "string") setClipboardText(payload.text);
        }
      };
      socket.onerror = () => setConnection("error");
      socket.onclose = (event) => {
        const terminal = workspaceCloseReason(event.code);
        if (
          !shouldReconnectWorkspaceSocket(
            socketRef.current,
            socket,
            intentionalCloseRef.current,
            event.code,
          )
        ) {
          // A superseded socket stays quiet, but a session that was taken over
          // has to say so instead of looking like a stalled reconnect.
          if (terminal && socketRef.current === socket) {
            socketRef.current = null;
            setShellSession(null);
            shellBusyRef.current = false;
            shellRef.current?.lock();
            shellRef.current?.notice(`[${terminal}]`, "error");
            setConnection("closed");
            setClosedCode(event.code);
            appendEvent(
              "error",
              i18n.t("workspace.events.closedWithCode", {
                reason: terminal,
                code: event.code,
              }),
            );
          }
          return;
        }
        socketRef.current = null;
        setShellSession(null);
        shellBusyRef.current = false;
        shellRef.current?.lock();
        noticeShell(i18n.t("workspace.shell.controlClosed"), "error");
        setConnection("reconnecting");
        appendEvent(
          "error",
          i18n.t("workspace.events.controlClosed", { code: event.code }),
        );
        reconnectRef.current += 1;
        const delay = Math.min(
          10_000,
          500 * 2 ** Math.min(reconnectRef.current, 5),
        );
        reconnectTimerRef.current = window.setTimeout(
          () => void connect(),
          delay,
        );
      };
    } catch (error) {
      if (superseded()) return;
      setConnection("error");
      appendEvent(
        "error",
        error instanceof Error
          ? error.message
          : i18n.t("workspace.events.connectFailed"),
      );
      reconnectRef.current += 1;
      reconnectTimerRef.current = window.setTimeout(
        () => void connect(),
        Math.min(10_000, reconnectRef.current * 1_000),
      );
    }
  }, [
    appendEvent,
    context.csrfToken,
    emitShell,
    noticeShell,
    openShell,
    send,
    sessionId,
    setShellSession,
    settleShell,
  ]);

  useEffect(() => {
    intentionalCloseRef.current = false;
    void connect();
    const heartbeat = window.setInterval(() => {
      void heartbeatControl(sessionId, context.csrfToken).catch(() => {
        inputEnabledRef.current = false;
        socketRef.current?.close(4003, "heartbeat_rejected");
      });
      send("session.ping", {});
    }, 15_000);
    const inputBoundary = () => {
      const enabled =
        document.visibilityState === "visible" && document.hasFocus();
      if (!enabled && inputEnabledRef.current) {
        for (const contact of activePointersRef.current)
          send("input.touch", {
            action: "cancel",
            contact,
            x: 0,
            y: 0,
            pressure: 0,
          });
        activePointersRef.current.clear();
        pointerContactsRef.current.clear();
      }
      inputEnabledRef.current = enabled;
    };
    window.addEventListener("focus", inputBoundary);
    window.addEventListener("blur", inputBoundary);
    document.addEventListener("visibilitychange", inputBoundary);
    return () => {
      intentionalCloseRef.current = true;
      for (const contact of activePointersRef.current)
        send("input.touch", {
          action: "cancel",
          contact,
          x: 0,
          y: 0,
          pressure: 0,
        });
      activePointersRef.current.clear();
      pointerContactsRef.current.clear();
      window.clearInterval(heartbeat);
      if (reconnectTimerRef.current !== null)
        window.clearTimeout(reconnectTimerRef.current);
      window.removeEventListener("focus", inputBoundary);
      window.removeEventListener("blur", inputBoundary);
      document.removeEventListener("visibilitychange", inputBoundary);
      apkAbortRef.current?.abort();
      socketRef.current?.close(1000, "workspace_unmounted");
      setScreenUrl((value) => {
        if (value) URL.revokeObjectURL(value);
        return null;
      });
      playerRef.current?.close();
      playerRef.current = null;
    };
  }, [connect, context.csrfToken, send, sessionId]);

  useEffect(() => {
    const target = screenContainerRef.current;
    if (!target || !screenVisible || typeof ResizeObserver === "undefined")
      return;
    let timer: number | null = null;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const capture = fitRemoteCaptureSize(
          entry.contentRect.width * devicePixelRatio,
          entry.contentRect.height * devicePixelRatio,
          nativeDisplayRef.current.width,
          nativeDisplayRef.current.height,
        );
        send("screen.configure", {
          enabled: true,
          ...capture,
          format: screenFormatRef.current,
        });
      }, 150);
    });
    observer.observe(target);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [screenVisible, send]);

  /**
   * Where a pointer lands on the visible screen, normalized. `device` is in
   * the frame the bridge maps onto: H.264 frames arrive already rotated,
   * JPEG frames are rotated here by CSS. `natural` is the unrotated device
   * space that recordings use, the same for both formats.
   */
  const pointerPoints = (event: ReactPointerEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const natural = mapRemotePointer(
      rect,
      event.clientX,
      event.clientY,
      rotation,
    );
    const device =
      screenFormatRef.current === "video/h264"
        ? mapRemotePointer(rect, event.clientX, event.clientY, 0)
        : natural;
    return { device, natural };
  };
  const pointerPayload = (
    event: ReactPointerEvent<HTMLElement>,
    contact: number,
  ) => ({
    contact,
    ...pointerPoints(event).device,
    pressure: event.pressure || 0.5,
  });
  const touch = (
    action: "down" | "move" | "up" | "cancel",
    event: ReactPointerEvent<HTMLElement>,
  ) => {
    if (!inputEnabledRef.current || !has("input")) return;
    if (action === "down") {
      if (pointerContactsRef.current.has(event.pointerId)) return;
      const contact = allocateRemoteContact(activePointersRef.current);
      if (contact === null) return;
      const payload = pointerPayload(event, contact);
      event.preventDefault();
      keyboardInputRef.current?.focus({ preventScroll: true });
      event.currentTarget.setPointerCapture(event.pointerId);
      if (send("input.touch", { action, ...payload })) {
        activePointersRef.current.add(contact);
        pointerContactsRef.current.set(event.pointerId, contact);
        if (recordingRef.current) {
          const natural = pointerPoints(event).natural;
          pendingRecordRef.current = {
            startX: natural.x,
            startY: natural.y,
            xml: snapshots().snapshotForTap(),
          };
          snapshots().noteInput();
        }
      }
      return;
    }
    const contact = pointerContactsRef.current.get(event.pointerId);
    if (contact === undefined || !activePointersRef.current.has(contact))
      return;
    const payload = pointerPayload(event, contact);
    event.preventDefault();
    if (!send("input.touch", { action, ...payload })) return;
    if (action === "up" || action === "cancel") {
      activePointersRef.current.delete(contact);
      pointerContactsRef.current.delete(event.pointerId);
    }
    if (action === "up" && recordingRef.current && pendingRecordRef.current) {
      const pending = pendingRecordRef.current;
      pendingRecordRef.current = null;
      const width = nativeDisplayRef.current.width;
      const height = nativeDisplayRef.current.height;
      {
        const xml = pending.xml;
        const start = {
          x: Math.round(pending.startX * width),
          y: Math.round(pending.startY * height),
        };
        const natural = pointerPoints(event).natural;
        const end = {
          x: Math.round(natural.x * width),
          y: Math.round(natural.y * height),
        };
        const travel = Math.hypot(end.x - start.x, end.y - start.y);
        if (travel >= TAP_MOVE_THRESHOLD_PX) {
          appendGesture({
            type: "swipe",
            x1: start.x,
            y1: start.y,
            x2: end.x,
            y2: end.y,
          });
          return;
        }
        if (snapshots().isRepeatTap(end.x, end.y, xml !== null)) return;
        appendGesture({ type: "tap", x: end.x, y: end.y, xml });
      }
    }
  };
  const navigationKey = (key: keyof typeof keyName) => {
    if (inputEnabledRef.current && has("input")) {
      send("input.key", { key, action: "press" });
      if (recordingRef.current) {
        appendGesture({ type: "key", key });
        snapshots().noteInput();
      }
    }
  };
  const rotate = () => {
    const next = ((rotation + 90) % 360) as 0 | 90 | 180 | 270;
    if (send("device.rotate", { rotation: next })) setRotation(next);
  };
  const toggleScreen = () => {
    const enabled = !screenVisible;
    const capture = fitRemoteCaptureSize(
      1280,
      2048,
      nativeDisplayRef.current.width,
      nativeDisplayRef.current.height,
    );
    if (
      send("screen.configure", {
        enabled,
        ...capture,
        format: screenFormatRef.current,
      })
    )
      setScreenVisible(enabled);
  };
  /**
   * The JPEG / PNG screen. Frames from the legacy device backend are unrotated
   * and turned here by CSS; snapshot-mode PNGs are already in the device's
   * current orientation.
   */
  const screenImage = (turn: 0 | 90 | 180 | 270) => (
    <img
      src={screenUrl ?? undefined}
      alt={t("workspace.screen.alt", {
        name: workspace?.displayName ?? sessionId,
      })}
      className={`touch-none origin-center select-none object-contain shadow-sm ${
        turn === 90 || turn === 270
          ? "max-h-[100cqw] max-w-full"
          : "max-h-full max-w-full"
      }`}
      style={{ transform: `rotate(${-turn}deg)` }}
      onLoad={() => {
        // The same mark as the H.264 player, for the first-frame bench.
        if (performance.getEntriesByName("redroid:first-frame").length === 0)
          performance.mark("redroid:first-frame");
      }}
      tabIndex={0}
      onPointerDown={(event) => touch("down", event)}
      onPointerMove={(event) => touch("move", event)}
      onPointerUp={(event) => touch("up", event)}
      onPointerCancel={(event) => touch("cancel", event)}
      onLostPointerCapture={(event) => touch("cancel", event)}
      onFocus={() => keyboardInputRef.current?.focus()}
    />
  );
  /** Snapshot mode: ask the bridge to try the video encoder again now. */
  const retryVideo = () => {
    send("screen.configure", {
      enabled: true,
      ...fitRemoteCaptureSize(
        1280,
        2048,
        nativeDisplayRef.current.width,
        nativeDisplayRef.current.height,
      ),
      format: screenFormatRef.current,
    });
  };
  /** After a decode error: a fresh keyframe into a fresh decoder. */
  const retryScreen = () => {
    setScreenFault(null);
    playerRef.current?.reset();
    const capture = fitRemoteCaptureSize(
      1280,
      2048,
      nativeDisplayRef.current.width,
      nativeDisplayRef.current.height,
    );
    // Off then on: the bridge asks the encoder for a keyframe on resume.
    send("screen.configure", {
      enabled: false,
      ...capture,
      format: screenFormatRef.current,
    });
    send("screen.configure", {
      enabled: true,
      ...capture,
      format: screenFormatRef.current,
    });
  };
  const enterFullscreen = async () => {
    if (!screenContainerRef.current || !has("screen")) return;
    try {
      await screenContainerRef.current.requestFullscreen();
    } catch {
      appendEvent("error", i18n.t("workspace.events.fullscreenDenied"));
    }
  };
  const release = async () => {
    intentionalCloseRef.current = true;
    inputEnabledRef.current = false;
    socketRef.current?.close(1000, "released_by_owner");
    await releaseControl(sessionId, context.csrfToken);
    setConnection("closed");
    window.location.assign("/cloud/pool");
  };

  const patchApkTask = (id: string, patch: Partial<ApkTask>) =>
    setApkTasks((tasks) =>
      tasks.map((task) => (task.id === id ? { ...task, ...patch } : task)),
    );

  /**
   * Resolves when the bridge answers this install, so the queue can hold the
   * next APK back: two concurrent `pm install` runs on one device race.
   */
  const awaitApkInstall = (uploadRef: string) =>
    new Promise<{ ok: boolean; error: string | null }>((resolve) => {
      const requestId = send("app.install", { uploadRef });
      if (!requestId) {
        resolve({ ok: false, error: i18n.t("workspace.apk.disconnected") });
        return;
      }
      const timer = window.setTimeout(() => {
        if (apkInstallWaiterRef.current?.requestId !== requestId) return;
        apkInstallWaiterRef.current = null;
        resolve({ ok: false, error: i18n.t("workspace.apk.timeout") });
      }, APK_INSTALL_TIMEOUT_MS);
      apkInstallWaiterRef.current = {
        requestId,
        settle: (result) => {
          window.clearTimeout(timer);
          resolve(result);
        },
      };
    });

  const runApkJob = async (job: ApkJob) => {
    const { name } = job;
    const aborter = new AbortController();
    apkAbortRef.current = aborter;
    let uploadRef = job.uploadRef;
    try {
      if (job.file) {
        patchApkTask(job.id, { state: "uploading", progress: 0, error: null });
        const ticket = await issueControlTicket(sessionId, context.csrfToken, [
          "apps.install",
        ]);
        const uploaded = await uploadWorkspaceApk(
          sessionId,
          ticket,
          job.file,
          false,
          (loaded, total) =>
            patchApkTask(job.id, {
              progress: Math.round((loaded / total) * 100),
            }),
          aborter.signal,
        );
        uploadRef = uploaded.uploadRef;
        apkPendingRefsRef.current.add(uploadRef);
        appendEvent(
          "info",
          i18n.t("workspace.apk.uploadedInstalling", { name }),
        );
      }
      if (!uploadRef) throw new Error(i18n.t("workspace.apk.missingUploadRef"));
      if (aborter.signal.aborted) {
        patchApkTask(job.id, { state: "canceled" });
        return;
      }
      // The upload is only half the errand; installing without a second click
      // is what the operator asked for in the first place.
      patchApkTask(job.id, { state: "installing", progress: 0 });
      const result = await awaitApkInstall(uploadRef);
      apkPendingRefsRef.current.delete(uploadRef);
      // 清空队列 settles the waiter itself, and a cancel is not a failure.
      if (aborter.signal.aborted) {
        patchApkTask(job.id, { state: "canceled" });
        return;
      }
      if (result.ok) {
        patchApkTask(job.id, { state: "installed", progress: 100 });
        toast.success(i18n.t("workspace.apk.installSuccess", { name }));
      } else {
        patchApkTask(job.id, { state: "error", error: result.error });
        const error = result.error ?? i18n.t("workspace.apk.unknownReason");
        toast.error(i18n.t("workspace.apk.installFailed", { name, error }));
        appendEvent(
          "error",
          i18n.t("workspace.apk.installFailed", { name, error }),
        );
      }
    } catch (error) {
      if (aborter.signal.aborted) {
        patchApkTask(job.id, { state: "canceled" });
        return;
      }
      const reason =
        error instanceof Error
          ? error.message
          : i18n.t("workspace.apk.uploadFailed");
      patchApkTask(job.id, { state: "error", error: reason });
      toast.error(i18n.t("workspace.apk.namedError", { name, reason }));
      appendEvent(
        "error",
        i18n.t("workspace.apk.namedError", { name, reason }),
      );
    } finally {
      if (apkAbortRef.current === aborter) apkAbortRef.current = null;
    }
  };

  const drainApkQueue = async () => {
    if (apkRunningRef.current) return;
    apkRunningRef.current = true;
    try {
      for (
        let job = apkJobsRef.current.shift();
        job;
        job = apkJobsRef.current.shift()
      )
        await runApkJob(job);
    } finally {
      apkRunningRef.current = false;
    }
  };

  const enqueueApks = (files: readonly File[]) => {
    if (!has("apps.install")) return;
    const accepted: ApkTask[] = [];
    let rejected = 0;
    for (const file of files) {
      if (file.size > APK_UPLOAD_MAX_BYTES || !/\.apk$/i.test(file.name)) {
        rejected += 1;
        continue;
      }
      const id = `apk_${crypto.randomUUID().replaceAll("-", "")}`;
      apkJobsRef.current.push({ id, name: file.name, file, uploadRef: null });
      accepted.push({
        id,
        name: file.name,
        state: "queued",
        progress: 0,
        error: null,
      });
    }
    if (rejected > 0)
      toast.error(i18n.t("workspace.apk.skipped", { count: rejected }));
    if (accepted.length === 0) return;
    setApkTasks((tasks) => [...tasks, ...accepted]);
    void drainApkQueue();
  };

  const cancelApk = () => {
    // Drop what has not started, abort what has, and let the bridge release
    // the transfer it is still holding for anything already uploaded.
    apkJobsRef.current = [];
    apkAbortRef.current?.abort();
    apkInstallWaiterRef.current?.settle({
      ok: false,
      error: i18n.t("workspace.apk.canceled"),
    });
    apkInstallWaiterRef.current = null;
    for (const uploadRef of apkPendingRefsRef.current)
      send("app.install.cancel", { uploadRef });
    apkPendingRefsRef.current.clear();
    setApkTasks([]);
  };

  const canRelease = context.profile.permissions.includes(
    PERMISSIONS.CONTROL_SESSION_RELEASE_OWN,
  );
  const canSaveScript = context.profile.permissions.includes(
    PERMISSIONS.AUTOMATION_SCRIPT_CREATE,
  );

  const setRecordingMode = (value: boolean) => {
    recordingRef.current = value;
    setRecording(value);
    if (value) snapshots().start();
    else snapshots().stop();
  };

  const openScriptDraft = () => {
    try {
      const { definition, coordinateStepIds } = materializeSession({
        name: "workspace-recording",
        gestures: recordedGestures,
      });
      setScriptDraft(formatScriptDraft(definition, coordinateStepIds));
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : i18n.t("workspace.script.saveFailed"),
      );
    }
  };

  const saveScriptDraft = async () => {
    if (!scriptDraft) return;
    setSavingScript(true);
    try {
      const definition = parseScriptDraft(scriptDraft);
      const script = await createAutomationScript(
        definition,
        context.csrfToken,
      );
      toast.success(i18n.t("workspace.script.saved"));
      setScriptDraft(null);
      setRecordedGestures([]);
      setRecordingMode(false);
      window.location.assign(`/automation/scripts/${script.id}`);
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : i18n.t("workspace.script.saveFailed"),
      );
    } finally {
      setSavingScript(false);
    }
  };

  const startResize = (
    axis: "vertical" | "horizontal",
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    const grid = workspaceGridRef.current;
    if (!grid) return;
    event.preventDefault();
    const bounds = grid.getBoundingClientRect();
    const startX = event.clientX;
    const startY = event.clientY;
    const startScreenWidth = screenWidth;
    const startBottomHeight = bottomHeight;
    if (axis === "horizontal" && bottomCollapsed) setBottomCollapsed(false);
    if (axis === "horizontal" && toolsCollapsed) setToolsCollapsed(false);
    const previousCursor = document.body.style.cursor;
    const previousSelection = document.body.style.userSelect;
    document.body.style.cursor =
      axis === "vertical" ? "col-resize" : "row-resize";
    document.body.style.userSelect = "none";

    const move = (pointer: PointerEvent) => {
      if (axis === "vertical") {
        const maximum = Math.max(320, bounds.width - 500);
        setScreenWidth(
          Math.min(
            maximum,
            Math.max(300, startScreenWidth + pointer.clientX - startX),
          ),
        );
      } else {
        // The tools panel only has to keep its own tab strip reachable; the
        // old 340px floor stopped the divider halfway up for no reason the
        // operator could see.
        const maximum = Math.max(150, bounds.height - TOOLS_COLLAPSED_PX);
        setBottomHeight(
          Math.min(
            maximum,
            Math.max(140, startBottomHeight + startY - pointer.clientY),
          ),
        );
      }
    };
    const stop = () => {
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousSelection;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  };

  const compactSectionClass =
    "min-w-0 border bg-card [&>header]:flex [&>header]:h-9 [&>header]:items-center [&>header]:justify-between [&>header]:gap-2 [&>header]:border-b [&>header]:bg-muted/30 [&>header]:px-2.5 [&>header]:text-xs [&>header]:font-medium";

  const deviceControls = [
    {
      id: "back",
      icon: <ArrowLeft />,
      disabled: !has("input"),
      action: () => navigationKey("back"),
    },
    {
      id: "home",
      icon: <Home />,
      disabled: !has("input"),
      action: () => navigationKey("home"),
    },
    {
      id: "recents",
      icon: <Square />,
      disabled: !has("input"),
      action: () => navigationKey("app_switch"),
    },
    {
      id: "menu",
      icon: <Menu />,
      disabled: !has("input"),
      action: () => navigationKey("menu"),
    },
    {
      id: "rotate",
      icon: <RotateCw />,
      disabled: !has("keyboard-rotation"),
      action: rotate,
    },
    {
      id: "screenshot",
      icon: <Camera />,
      disabled: !has("screenshot"),
      action: () => send("screenshot.capture", {}),
    },
    {
      id: "power",
      icon: <Power />,
      disabled: !has("advanced-input"),
      action: () => send("advanced-input.key", { key: "power" }),
    },
    {
      id: "camera",
      icon: <Camera />,
      disabled: !has("advanced-input"),
      action: () => send("advanced-input.key", { key: "camera" }),
    },
    {
      id: "mute",
      icon: <VolumeX />,
      disabled: !has("advanced-input"),
      action: () => send("advanced-input.key", { key: "mute" }),
    },
    {
      id: "volumeUp",
      icon: <Volume2 />,
      disabled: !has("advanced-input"),
      action: () => send("advanced-input.key", { key: "volume_up" }),
    },
    {
      id: "volumeDown",
      icon: <Volume1 />,
      disabled: !has("advanced-input"),
      action: () => send("advanced-input.key", { key: "volume_down" }),
    },
    {
      id: "search",
      icon: <Search />,
      disabled: !has("advanced-input"),
      action: () => send("advanced-input.key", { key: "search" }),
    },
    {
      id: "reboot",
      icon: <RotateCcw />,
      disabled: !has("device-reboot"),
      action: () => setPowerAction("reboot"),
    },
    {
      id: "powerOff",
      icon: <PowerOff />,
      disabled: !has("device-reboot"),
      action: () => setPowerAction("power-off"),
    },
    {
      id: "previousTrack",
      icon: <SkipBack />,
      disabled: !has("advanced-input"),
      action: () => send("advanced-input.key", { key: "media_previous" }),
    },
    {
      id: "playPause",
      icon: <Play />,
      disabled: !has("advanced-input"),
      action: () => send("advanced-input.key", { key: "media_play_pause" }),
    },
    {
      id: "nextTrack",
      icon: <SkipForward />,
      disabled: !has("advanced-input"),
      action: () => send("advanced-input.key", { key: "media_next" }),
    },
    {
      id: "rewind",
      icon: <Rewind />,
      disabled: !has("advanced-input"),
      action: () => send("advanced-input.key", { key: "media_rewind" }),
    },
    {
      id: "stopPlayback",
      icon: <Square />,
      disabled: !has("advanced-input"),
      action: () => send("advanced-input.key", { key: "media_stop" }),
    },
    {
      id: "fastForward",
      icon: <FastForward />,
      disabled: !has("advanced-input"),
      action: () => send("advanced-input.key", { key: "media_fast_forward" }),
    },
  ];

  /**
   * A single install speaks for itself, but a batch finishes as a set: without
   * a tally the operator has to scroll the queue to find the one that failed.
   */
  const apkSummary = {
    total: apkTasks.length,
    installed: apkTasks.filter((task) => task.state === "installed").length,
    failed: apkTasks.filter((task) => task.state === "error").length,
    running: apkTasks.filter((task) =>
      ["queued", "uploading", "installing"].includes(task.state),
    ).length,
  };

  const apkTaskLabel = (task: ApkTask) =>
    ({
      queued: t("workspace.apk.queued"),
      uploading: t("workspace.apk.uploading", { progress: task.progress }),
      installing:
        task.progress > 0
          ? t("workspace.apk.installingProgress", { progress: task.progress })
          : t("workspace.apk.installing"),
      installed: t("workspace.apk.installed"),
      error: t("workspace.apk.failed"),
      canceled: t("workspace.apk.canceled"),
    })[task.state];

  const toolboxPanel = (
    <div className="grid min-w-0 items-stretch gap-2 xl:grid-cols-[minmax(18rem,0.8fr)_minmax(22rem,1.2fr)]">
      <section className={`${compactSectionClass} flex flex-col`}>
        <header>
          <span>{t("workspace.controls.section")}</span>
        </header>
        <div className="grid grid-cols-4 gap-1.5 p-2">
          {deviceControls.map((control) => (
            <Button
              key={control.id}
              variant="outline"
              className="h-14 min-w-0 flex-col gap-1 px-1 text-[10px]"
              disabled={control.disabled}
              onClick={control.action}
            >
              <span className="[&_svg]:size-4">{control.icon}</span>
              <span className="max-w-full truncate">
                {t(`workspace.controls.${control.id}`)}
              </span>
            </Button>
          ))}
        </div>
        <div className="grid gap-1.5 border-t p-2">
          <div className="flex gap-1.5">
            <Input
              id="navigation-url"
              className="h-8 min-w-0 text-xs"
              type="url"
              aria-label={t("workspace.url.aria")}
              placeholder={t("workspace.url.placeholder")}
              value={navigationUrl}
              onChange={(event) => setNavigationUrl(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && navigationUrl)
                  send("url.open", { url: navigationUrl, browser: null });
              }}
            />
            <Button
              size="sm"
              className="h-8 shrink-0 px-2 text-xs"
              disabled={!has("navigation") || !navigationUrl}
              onClick={() =>
                send("url.open", { url: navigationUrl, browser: null })
              }
            >
              <ExternalLink /> {t("workspace.url.open")}
            </Button>
          </div>
          <div className="flex gap-1.5">
            <Input
              id="clipboard-content"
              value={clipboardText}
              aria-label={t("workspace.clipboard.aria")}
              placeholder={t("workspace.clipboard.placeholder")}
              onChange={(event) => setClipboardText(event.target.value)}
              maxLength={65_536}
              className="h-8 min-w-0 text-xs"
            />
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  size="icon"
                  variant="outline"
                  className="size-8 shrink-0"
                  aria-label={t("workspace.clipboard.read")}
                  disabled={!has("clipboard.read")}
                  onClick={() => send("clipboard.get", {})}
                >
                  <RefreshCw />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t("workspace.clipboard.read")}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  size="icon"
                  className="size-8 shrink-0"
                  aria-label={t("workspace.clipboard.write")}
                  disabled={!has("clipboard.write")}
                  onClick={() => send("clipboard.set", { text: clipboardText })}
                >
                  <Send />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t("workspace.clipboard.write")}</TooltipContent>
            </Tooltip>
          </div>
          <p className="text-[10px] leading-4 text-muted-foreground">
            {t(PHASE5_BASE_OFF_HELP)}
          </p>
        </div>
      </section>

      <section className={`${compactSectionClass} flex min-h-0 flex-col`}>
        <header>
          <span>{t("workspace.apps.section")}</span>
          <div className="flex items-center gap-1.5">
            <Badge variant="outline" className="h-5 text-[10px]">
              {t("workspace.apps.count", { count: apps.length })}
            </Badge>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  size="icon"
                  variant="ghost"
                  className="size-6"
                  aria-label={t("workspace.apps.refresh")}
                  disabled={!has("apps.list")}
                  onClick={() => send("apps.list", {})}
                >
                  <RefreshCw />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t("workspace.apps.refresh")}</TooltipContent>
            </Tooltip>
          </div>
        </header>
        {/* Picking a file is the whole instruction: the upload rolls straight
            into the install, and a batch runs one APK at a time. */}
        <div className="flex flex-wrap items-center gap-1.5 border-b p-2">
          <Button size="sm" className="h-8 text-xs" asChild>
            <Label
              htmlFor="apk"
              className={
                has("apps.install") ? "" : "pointer-events-none opacity-50"
              }
            >
              <Upload /> {t("workspace.apk.pickFile")}
            </Label>
          </Button>
          <input
            id="apk"
            className="sr-only"
            type="file"
            aria-label={t("workspace.apk.pickFileAria")}
            accept=".apk,application/vnd.android.package-archive"
            disabled={!has("apps.install")}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) enqueueApks([file]);
            }}
          />
          <Button size="sm" variant="outline" className="h-8 text-xs" asChild>
            <Label
              htmlFor="apk-batch"
              className={
                has("apps.install") ? "" : "pointer-events-none opacity-50"
              }
            >
              <Layers /> {t("workspace.apk.batch")}
            </Label>
          </Button>
          <input
            id="apk-batch"
            className="sr-only"
            type="file"
            multiple
            aria-label={t("workspace.apk.batchAria")}
            accept=".apk,application/vnd.android.package-archive"
            disabled={!has("apps.install")}
            onChange={(event) => {
              const files = [...(event.currentTarget.files ?? [])];
              event.currentTarget.value = "";
              if (files.length > 0) enqueueApks(files);
            }}
          />
          <Button
            size="sm"
            variant="outline"
            className="h-8 text-xs"
            disabled={apkTasks.length === 0}
            onClick={cancelApk}
          >
            <Trash2 /> {t("workspace.apk.clearQueue")}
          </Button>
          <span className="ml-auto text-[10px] text-muted-foreground">
            {t("workspace.apk.maxSize")}
          </span>
        </div>
        {apkTasks.length > 0 ? (
          <div className="shrink-0 border-b bg-muted/15">
            <div className="flex items-center justify-between gap-2 px-2.5 py-1 text-[10px] text-muted-foreground">
              <span>
                {t("workspace.apk.queue", { total: apkSummary.total })}
              </span>
              <span className="flex items-center gap-2">
                {apkSummary.running > 0 ? (
                  <span>
                    {t("workspace.apk.running", { count: apkSummary.running })}
                  </span>
                ) : null}
                <span className="text-emerald-600 dark:text-emerald-400">
                  {t("workspace.apk.succeeded", {
                    count: apkSummary.installed,
                  })}
                </span>
                {apkSummary.failed > 0 ? (
                  <span className="text-destructive">
                    {t("workspace.apk.failedCount", {
                      count: apkSummary.failed,
                    })}
                  </span>
                ) : null}
              </span>
            </div>
            <div className="max-h-44 divide-y overflow-y-auto border-t">
              {apkTasks.map((task) => (
                <div
                  key={task.id}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-2.5 py-1.5 text-xs"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    {task.state === "uploading" ||
                    task.state === "installing" ? (
                      <LoaderCircle className="size-3 shrink-0 animate-spin" />
                    ) : null}
                    <p className="truncate font-medium" title={task.name}>
                      {task.name}
                    </p>
                  </div>
                  <Badge
                    variant={task.state === "error" ? "destructive" : "outline"}
                    className="text-[10px] whitespace-nowrap"
                  >
                    {apkTaskLabel(task)}
                  </Badge>
                  {task.state === "error" && task.error ? (
                    <p className="col-span-2 text-[11px] leading-4 break-words text-destructive">
                      {task.error}
                    </p>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        ) : null}
        {/* 类型 and 操作 are sized to what they actually hold — a two-glyph
            badge and three icon buttons — so the package name keeps the rest. */}
        <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_2.75rem_5.75rem] gap-2 border-b bg-muted/30 px-2.5 py-1.5 text-[10px] font-medium text-muted-foreground">
          <span className="truncate">{t("workspace.apps.nameAndPackage")}</span>
          <span className="truncate">{t("workspace.apps.type")}</span>
          <span className="text-right">{t("workspace.apps.actions")}</span>
        </div>
        <ScrollArea className="min-h-[10rem] flex-1">
          <div className="divide-y">
            {apps.map((app) => (
              <div
                key={app.packageName}
                className="grid grid-cols-[minmax(0,1fr)_2.75rem_5.75rem] items-center gap-2 px-2.5 py-2 hover:bg-muted/30"
              >
                <div className="min-w-0">
                  <p className="truncate text-xs font-medium">{app.name}</p>
                  <p className="truncate font-mono text-[10px] text-muted-foreground">
                    {app.packageName}
                  </p>
                </div>
                <Badge
                  variant="outline"
                  className="w-full justify-center px-1 text-[9px]"
                >
                  {app.system
                    ? t("workspace.apps.system")
                    : t("workspace.apps.user")}
                </Badge>
                <div className="flex justify-end gap-1">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="size-7"
                        aria-label={t("workspace.apps.launchNamed", {
                          name: app.name,
                        })}
                        disabled={!has("apps.launch")}
                        onClick={() => {
                          send("app.launch", {
                            packageName: app.packageName,
                            activity: app.activities[0] ?? null,
                          });
                          if (recordingRef.current) {
                            appendGesture({
                              type: "app.launch",
                              packageName: app.packageName,
                            });
                            snapshots().noteInput();
                          }
                        }}
                      >
                        <Play />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>
                      {t("workspace.apps.launch")}
                    </TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="size-7"
                        aria-label={t("workspace.apps.stopNamed", {
                          name: app.name,
                        })}
                        disabled={!has("apps.stop")}
                        onClick={() => {
                          send("app.stop", { packageName: app.packageName });
                          if (recordingRef.current) {
                            appendGesture({
                              type: "app.stop",
                              packageName: app.packageName,
                            });
                            snapshots().noteInput();
                          }
                        }}
                      >
                        <CircleStop />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>{t("workspace.apps.stop")}</TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="size-7 text-destructive"
                        aria-label={t("workspace.apps.uninstallNamed", {
                          name: app.name,
                        })}
                        disabled={!has("apps.uninstall")}
                        onClick={() => setUninstallTarget(app)}
                      >
                        <Trash2 />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>
                      {t("workspace.apps.uninstall")}
                    </TooltipContent>
                  </Tooltip>
                </div>
              </div>
            ))}
            {apps.length === 0 ? (
              <p className="p-8 text-center text-xs text-muted-foreground">
                {t("workspace.apps.waiting")}
              </p>
            ) : null}
          </div>
        </ScrollArea>
        <div className="mt-auto flex shrink-0 flex-wrap gap-1.5 border-t bg-muted/15 p-2">
          {settingsShortcuts.map((shortcut) => (
            <Tooltip key={shortcut.id}>
              <TooltipTrigger asChild>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-12 min-w-0 flex-1 basis-[4.5rem] flex-col gap-1 px-1 text-[10px]"
                  disabled={!has("apps.launch")}
                  onClick={() => {
                    send("settings.shortcut", { shortcut: shortcut.id });
                    // Recorded, or a script saved from here starts on
                    // whatever was in front (LAN: 「系统设置」 left no step).
                    if (recordingRef.current)
                      appendGesture({
                        type: "system.open",
                        target: shortcut.id,
                      });
                  }}
                >
                  <shortcut.icon className="size-4" />
                  <span className="truncate">
                    {t(`workspace.shortcuts.${shortcut.id}.label`)}
                  </span>
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {t(`workspace.shortcuts.${shortcut.id}.hint`)}
              </TooltipContent>
            </Tooltip>
          ))}
        </div>
      </section>
    </div>
  );
  const shellPanel = (
    <div className="flex h-full min-h-0 flex-col border bg-card">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b bg-muted/20 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          <span
            className={`size-2 shrink-0 rounded-full ${shellId ? "bg-emerald-500" : "bg-muted-foreground/40"}`}
          />
          <span className="shrink-0">
            {shellId
              ? t("workspace.shell.connected")
              : t("workspace.shell.disconnected")}
          </span>
          {shellId && shellMode === "pty" ? (
            <Badge variant="outline" className="shrink-0 text-[10px]">
              PTY
            </Badge>
          ) : null}
          {shellId ? (
            <code className="truncate text-muted-foreground">{shellId}</code>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={shellSearch}
              className="h-7 w-40 pl-7 text-xs"
              placeholder={t("workspace.shell.searchPlaceholder")}
              aria-label={t("workspace.shell.searchAria")}
              onChange={(event) => setShellSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                shellRef.current?.search(
                  shellSearch,
                  event.shiftKey ? "previous" : "next",
                );
              }}
            />
          </div>
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            onClick={() => shellRef.current?.clear()}
          >
            {t("workspace.shell.clear")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            disabled={!has("shell") || shellId !== null}
            onClick={() => openShell()}
          >
            <Command />
            {t("workspace.shell.reconnect")}
          </Button>
        </div>
      </div>
      {has("shell") ? (
        <Suspense
          fallback={
            <div className="flex min-h-0 flex-1 items-center justify-center bg-slate-950 text-xs text-slate-400">
              <LoaderCircle className="mr-2 size-4 animate-spin" />
              {t("workspace.shell.loading")}
            </div>
          }
        >
          <ShellTerminal
            ref={shellRef}
            scrollbackRef={shellScrollbackRef}
            historyRef={shellHistoryRef}
            onCommand={(command) => {
              const session = shellIdRef.current;
              if (!session) {
                noticeShell(i18n.t("workspace.shell.notConnected"), "error");
                return;
              }
              shellBusyRef.current = true;
              send("shell.input", {
                shellSessionId: session,
                data: `${command}\n`,
              });
            }}
            onInput={(data) => {
              const session = shellIdRef.current;
              if (!session) return;
              // A PTY has no command boundary, so nothing is marked busy here.
              send("shell.input", { shellSessionId: session, data });
            }}
            onInterrupt={(busy) => {
              // Under a PTY, Ctrl-C is a signal byte the device handles.
              if (shellModeRef.current === "pty") return;
              const session = shellIdRef.current;
              // An idle Ctrl-C only drops the half-typed line, which the
              // terminal has already done for itself.
              if (!busy || !session) return;
              // `shell.close` is the bridge's only abort path, so the session
              // is torn down and reopened right away.
              shellBusyRef.current = false;
              send("shell.close", { shellSessionId: session });
              setShellSession(null);
              openShell();
            }}
            onEof={() => {
              if (shellModeRef.current === "pty") return;
              const session = shellIdRef.current;
              if (!session) return;
              shellBusyRef.current = false;
              send("shell.close", { shellSessionId: session });
              setShellSession(null);
              shellRef.current?.lock();
              noticeShell(i18n.t("workspace.shell.closed"));
            }}
            onResize={({ cols, rows }) => {
              const session = shellIdRef.current;
              if (!session) return;
              // The one-shot path ignores resize server-side, and every
              // shell.* message competes for the same sensitive-command
              // budget, so only a real PTY geometry change is worth sending.
              if (shellModeRef.current !== "pty") return;
              const last = shellSizeRef.current;
              if (last && last.cols === cols && last.rows === rows) return;
              shellSizeRef.current = { cols, rows };
              send("shell.resize", { shellSessionId: session, cols, rows });
            }}
            onReady={() => {
              // A remounted terminal starts in oneshot mode and has no idea a
              // PTY is already attached.
              shellRef.current?.setMode(shellModeRef.current);
              // Pick the prompt back up unless the device is still working on
              // the last command.
              if (shellIdRef.current && !shellBusyRef.current)
                shellRef.current?.prompt();
            }}
          />
        </Suspense>
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center bg-slate-950 p-4 text-center text-xs text-slate-400">
          {t("workspace.shell.noCapability")}
        </div>
      )}
    </div>
  );

  const eventsPanel = (
    <ScrollArea className="h-full">
      <div className="min-w-[42rem] divide-y">
        <div className="grid grid-cols-[6rem_5rem_1fr] gap-3 bg-muted/30 px-3 py-1.5 text-[10px] font-medium text-muted-foreground">
          <span>{t("workspace.events.time")}</span>
          <span>{t("workspace.events.level")}</span>
          <span>{t("workspace.events.event")}</span>
        </div>
        {events.map((item) => (
          <div
            key={item.id}
            className="grid grid-cols-[6rem_5rem_1fr] gap-3 px-3 py-1.5 text-xs"
          >
            <time className="tabular-nums text-muted-foreground">
              {new Date(item.at).toLocaleTimeString([], { hour12: false })}
            </time>
            <span
              className={
                item.level === "error"
                  ? "text-destructive"
                  : "text-muted-foreground"
              }
            >
              {item.level === "error"
                ? t("workspace.events.error")
                : t("workspace.events.info")}
            </span>
            <p
              className={
                item.level === "error" ? "text-destructive" : "text-foreground"
              }
            >
              {item.text}
            </p>
          </div>
        ))}
        {events.length === 0 ? (
          <p className="p-5 text-center text-xs text-muted-foreground">
            {t("workspace.events.empty")}
          </p>
        ) : null}
      </div>
    </ScrollArea>
  );

  const infoPanel = (
    <div className="border-b bg-muted/15">
      <dl className="grid grid-cols-[5rem_1fr] gap-x-2 gap-y-1.5 p-3 text-xs sm:grid-cols-[5rem_1fr_5rem_1fr]">
        <dt className="text-muted-foreground">
          {t("workspace.info.instance")}
        </dt>
        <dd className="truncate font-mono">{workspace?.instanceId ?? "—"}</dd>
        <dt className="text-muted-foreground">{t("workspace.info.serial")}</dt>
        <dd className="truncate font-mono">{workspace?.serial ?? "—"}</dd>
        <dt className="text-muted-foreground">{t("workspace.info.session")}</dt>
        <dd className="truncate font-mono">{sessionId}</dd>
        <dt className="text-muted-foreground">
          {t("workspace.info.connection")}
        </dt>
        <dd>{t(statusLabelKey[connection])}</dd>
      </dl>
    </div>
  );

  const workspaceGridStyle = {
    "--workspace-screen-width": `${screenWidth}px`,
    // Whichever panel is still open absorbs the slack the other one gave up.
    "--workspace-tools-height": toolsCollapsed
      ? `${TOOLS_COLLAPSED_PX}px`
      : "minmax(0, 1fr)",
    "--workspace-bottom-height": bottomCollapsed
      ? "2.25rem"
      : toolsCollapsed
        ? "minmax(0, 1fr)"
        : `${bottomHeight}px`,
  } as CSSProperties;
  const screenVisibilityLabel = screenVisible
    ? t("workspace.screen.hide")
    : t("workspace.screen.show");

  return (
    <main
      id="content"
      className="flex h-[calc(100svh-4.5rem)] max-h-[calc(100svh-4.5rem)] min-h-[44rem] flex-1 flex-col gap-2 overflow-hidden p-2 max-lg:h-auto max-lg:max-h-none max-lg:min-h-0 max-lg:overflow-visible sm:p-3"
    >
      <header className="flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-2 border-b pb-2">
        <div className="flex min-w-0 items-center gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="truncate text-lg font-semibold tracking-tight">
                {workspace?.displayName ?? t("workspace.title")}
              </h1>
              <Badge variant={connection === "ready" ? "default" : "secondary"}>
                {t(statusLabelKey[connection])}
              </Badge>
            </div>
            <p className="truncate font-mono text-[11px] text-muted-foreground">
              {workspace?.serial ?? sessionId}
            </p>
          </div>
          <Separator orientation="vertical" className="hidden h-7 sm:block" />
          <div className="hidden items-center gap-3 text-[11px] text-muted-foreground lg:flex">
            <span>
              {t("workspace.header.screenWidth", {
                width: Math.round(screenWidth),
              })}
            </span>
            <span>
              {bottomCollapsed
                ? t("workspace.header.logCollapsed")
                : t("workspace.header.logHeight", {
                    height: Math.round(bottomHeight),
                  })}
            </span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                size="sm"
                variant="outline"
                className="h-8 text-xs"
                aria-label={t("workspace.header.switchLayoutAria")}
                onClick={() =>
                  setLayoutMode((value) =>
                    value === "wide-bottom" ? "side-stack" : "wide-bottom",
                  )
                }
              >
                {layoutMode === "wide-bottom" ? <PanelTop /> : <Columns2 />}
                {t("workspace.header.switchLayout")}
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {layoutMode === "wide-bottom"
                ? t("workspace.header.layoutSideStack")
                : t("workspace.header.layoutWideBottom")}
            </TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                size="sm"
                variant="outline"
                className="h-8 text-xs"
                aria-label={
                  fullscreen
                    ? t("workspace.header.exitFullscreenAria")
                    : t("workspace.header.fullscreenAria")
                }
                onClick={() => void toggleFullscreen()}
              >
                {fullscreen ? <Minimize /> : <Maximize />}
                {fullscreen
                  ? t("workspace.header.exitFullscreen")
                  : t("workspace.header.fullscreen")}
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {fullscreen
                ? t("workspace.header.exitFullscreenHint")
                : t("workspace.header.fullscreenHint")}
            </TooltipContent>
          </Tooltip>
          {canSaveScript ? (
            <>
              <Button
                size="sm"
                variant={recording ? "default" : "outline"}
                className="h-8 text-xs"
                disabled={connection !== "ready"}
                onClick={() => setRecordingMode(!recording)}
              >
                <CircleDot />
                {recording
                  ? snapshotReady
                    ? t("workspace.script.recording")
                    : t("workspace.script.recordingReading")
                  : t("workspace.script.record")}
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-8 text-xs"
                disabled={recordedGestures.length === 0}
                onClick={openScriptDraft}
              >
                <Save />
                {t("workspace.script.save", { count: recordedGestures.length })}
              </Button>
            </>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            className="h-8 text-xs"
            onClick={() => window.location.assign("/cloud/pool")}
          >
            <ArrowLeft /> {t("workspace.header.backToPool")}
          </Button>
          <Button
            size="sm"
            variant="destructive"
            className="h-8 text-xs"
            disabled={!canRelease || connection === "closed"}
            onClick={() => void release()}
          >
            <Unplug /> {t("workspace.header.endSession")}
          </Button>
        </div>
      </header>

      {connection !== "ready" ? (
        <Alert className="shrink-0 py-2">
          {connection === "connecting" || connection === "reconnecting" ? (
            <LoaderCircle className="size-4 animate-spin" />
          ) : (
            <Unplug className="size-4" />
          )}
          <AlertTitle>{t(statusLabelKey[connection])}</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span>{events[0]?.text ?? t("workspace.connectingHint")}</span>
            {closedCode === 4009 ? (
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                onClick={() => {
                  // Reconnecting is only safe on purpose here: an automatic
                  // retry is what makes two windows evict each other forever.
                  reconnectRef.current = 0;
                  setClosedCode(null);
                  void connect();
                }}
              >
                {t("workspace.header.takeOver")}
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      <div
        ref={workspaceGridRef}
        className={`workspace-grid min-h-0 flex-1 ${layoutMode === "side-stack" ? "workspace-grid-side-stack" : ""}`}
        style={workspaceGridStyle}
      >
        <section
          ref={screenContainerRef}
          className="workspace-screen relative flex min-h-0 items-center justify-center overflow-hidden border bg-muted/30 p-2 pt-10 pb-8 [container-type:inline-size]"
          aria-label={t("workspace.screen.aria")}
        >
          <div className="absolute inset-x-0 top-0 flex h-8 items-center justify-between border-b bg-card/95 px-2 text-[11px]">
            <div className="flex min-w-0 items-center gap-2">
              <span
                className={`size-2 shrink-0 rounded-full ${connection === "ready" ? "bg-emerald-500" : "bg-amber-500"}`}
              />
              <span className="truncate font-medium">
                {t("workspace.screen.title")}
              </span>
            </div>
            <div className="flex items-center gap-0.5">
              <span className="mr-1 font-mono tabular-nums text-muted-foreground">
                {nativeDisplayRef.current.width} ×{" "}
                {nativeDisplayRef.current.height} · {rotation}°
              </span>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="size-6"
                    aria-label={t("workspace.screen.refresh")}
                    disabled={!has("screen")}
                    onClick={() =>
                      send("screen.configure", {
                        enabled: true,
                        ...fitRemoteCaptureSize(
                          1280,
                          2048,
                          nativeDisplayRef.current.width,
                          nativeDisplayRef.current.height,
                        ),
                        format: screenFormatRef.current,
                      })
                    }
                  >
                    <RefreshCw />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t("workspace.screen.refresh")}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="size-6"
                    aria-label={screenVisibilityLabel}
                    disabled={!has("screen")}
                    onClick={toggleScreen}
                  >
                    {screenVisible ? <EyeOff /> : <Eye />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{screenVisibilityLabel}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="size-6"
                    aria-label={t("workspace.screen.fullscreen")}
                    disabled={!has("screen") || !screenVisible}
                    onClick={() => void enterFullscreen()}
                  >
                    <Maximize />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {t("workspace.screen.fullscreen")}
                </TooltipContent>
              </Tooltip>
            </div>
          </div>
          {degraded ? (
            <div
              role="status"
              className="absolute inset-x-0 top-8 z-10 flex items-center gap-2 border-b border-amber-300 bg-amber-100 px-2 py-1 text-[11px] text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100"
            >
              <span className="min-w-0 flex-1">
                {t("workspace.screen.degradedBanner")}
              </span>
              <Button
                size="sm"
                variant="outline"
                className="h-6 shrink-0 text-[11px]"
                onClick={retryVideo}
              >
                {t("workspace.screen.retryVideo")}
              </Button>
            </div>
          ) : null}
          <input
            ref={keyboardInputRef}
            type="text"
            className="sr-only"
            aria-label={t("workspace.screen.keyboardAria")}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            onKeyDown={(event) => {
              if (!has("keyboard-rotation") || !inputEnabledRef.current) return;
              const mapped = keyboardKey[event.key];
              if (mapped) {
                event.preventDefault();
                send("input.keyboard", { key: mapped, action: "press" });
              }
            }}
            onInput={(event) => {
              if (!has("keyboard-rotation") || !inputEnabledRef.current) return;
              const text = event.currentTarget.value;
              event.currentTarget.value = "";
              if (text) send("input.text", { text });
            }}
            onPaste={(event) => {
              if (!has("clipboard.write") || !inputEnabledRef.current) return;
              event.preventDefault();
              const text = event.clipboardData.getData("text/plain");
              if (text) send("clipboard.set", { text });
            }}
          />
          {/* Always mounted, so the H.264 player has its canvas before the
              first frame arrives; shown once it has drawn one. */}
          <canvas
            ref={canvasRef}
            role="img"
            aria-label={t("workspace.screen.alt", {
              name: workspace?.displayName ?? sessionId,
            })}
            className={`touch-none select-none shadow-sm max-h-full max-w-full ${
              screenVisible &&
              screenFormat === "video/h264" &&
              videoReady &&
              !screenFault &&
              !degraded
                ? ""
                : "hidden"
            }`}
            tabIndex={0}
            onPointerDown={(event) => touch("down", event)}
            onPointerMove={(event) => touch("move", event)}
            onPointerUp={(event) => touch("up", event)}
            onPointerCancel={(event) => touch("cancel", event)}
            onLostPointerCapture={(event) => touch("cancel", event)}
            onFocus={() => keyboardInputRef.current?.focus()}
          />
          {screenFormat === null ? (
            <div className="max-w-xs text-center">
              <EyeOff className="mx-auto mb-2 size-5 text-muted-foreground" />
              <p className="text-sm font-medium">
                {t("workspace.screen.unsupportedBrowser")}
              </p>
            </div>
          ) : screenVisible && screenFault === "decode" ? (
            <div className="max-w-xs text-center">
              <p className="text-sm font-medium">
                {t("workspace.screen.decodeFailed")}
              </p>
              <Button
                size="sm"
                variant="outline"
                className="mt-2 h-7 text-xs"
                onClick={retryScreen}
              >
                {t("workspace.screen.retry")}
              </Button>
            </div>
          ) : screenVisible && screenFormat === "video/h264" ? (
            degraded && screenUrl ? (
              screenImage(0)
            ) : videoReady && !degraded ? null : (
              <div className="max-w-xs text-center">
                <LoaderCircle className="mx-auto mb-2 size-5 animate-spin text-muted-foreground" />
                <p className="text-sm font-medium">
                  {t("workspace.screen.waitingFrame")}
                </p>
              </div>
            )
          ) : screenVisible && screenUrl ? (
            screenImage(rotation)
          ) : screenVisible ? (
            <div className="max-w-xs text-center">
              <LoaderCircle className="mx-auto mb-2 size-5 animate-spin text-muted-foreground" />
              <p className="text-sm font-medium">
                {t("workspace.screen.waitingFrame")}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {t("workspace.screen.binaryHint")}
              </p>
            </div>
          ) : (
            <div className="max-w-xs text-center">
              <EyeOff className="mx-auto mb-2 size-5 text-muted-foreground" />
              <p className="text-sm font-medium">
                {t("workspace.screen.hidden")}
              </p>
              <Button
                size="sm"
                variant="outline"
                className="mt-2 h-7 text-xs"
                onClick={toggleScreen}
              >
                {t("workspace.screen.showAgain")}
              </Button>
            </div>
          )}
          <p className="absolute inset-x-2 bottom-2 truncate text-center text-[10px] text-muted-foreground">
            {t("workspace.screen.keyboardHint")}
          </p>
        </section>

        <div
          role="separator"
          aria-label={t("workspace.resize.screenWidth")}
          aria-orientation="vertical"
          tabIndex={0}
          className="workspace-resizer workspace-resizer-vertical"
          onDoubleClick={() => setScreenWidth(390)}
          onPointerDown={(event) => startResize("vertical", event)}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft")
              setScreenWidth((value) => Math.max(300, value - 20));
            if (event.key === "ArrowRight")
              setScreenWidth((value) => value + 20);
          }}
        >
          <span className="sr-only">
            {t("workspace.resize.screenWidthHint")}
          </span>
        </div>

        <div
          role="separator"
          aria-label={t("workspace.resize.logHeight")}
          aria-orientation="horizontal"
          tabIndex={0}
          className="workspace-resizer workspace-resizer-horizontal"
          onDoubleClick={() => {
            setBottomHeight(230);
            setBottomCollapsed(false);
          }}
          onPointerDown={(event) => startResize("horizontal", event)}
          onKeyDown={(event) => {
            if (event.key === "ArrowUp") {
              setBottomCollapsed(false);
              setToolsCollapsed(false);
              setBottomHeight((value) => value + 20);
            }
            if (event.key === "ArrowDown")
              setBottomHeight((value) => Math.max(140, value - 20));
          }}
        >
          <span className="sr-only">{t("workspace.resize.logHeightHint")}</span>
        </div>

        <Phase5Tools
          context={context}
          sessionId={sessionId}
          send={send}
          has={has}
          messages={phase5Messages}
          workspaceSlots={{
            toolbox: toolboxPanel,
            shell: shellPanel,
            events: eventsPanel,
            info: infoPanel,
            bottomCollapsed,
            onToggleBottom: () => setBottomCollapsed((value) => !value),
            toolsCollapsed,
            onToggleTools: () => setToolsCollapsed((value) => !value),
          }}
        />
      </div>

      <AlertDialog
        open={uninstallTarget !== null}
        onOpenChange={(open) => {
          if (!open) setUninstallTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("workspace.dialog.uninstallTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("workspace.dialog.uninstallBody", {
                target: workspace?.displayName ?? sessionId,
                packageName: uninstallTarget?.packageName ?? "—",
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (!uninstallTarget) return;
                send("app.uninstall", {
                  packageName: uninstallTarget.packageName,
                });
                setUninstallTarget(null);
              }}
            >
              {t("workspace.dialog.confirmUninstall")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog
        open={powerAction !== null}
        onOpenChange={(open) => {
          if (!open) setPowerAction(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {powerAction === "reboot"
                ? t("workspace.dialog.rebootTitle")
                : t("workspace.dialog.powerOffTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("workspace.dialog.powerTarget", {
                target: workspace?.displayName ?? sessionId,
              })}
              {powerAction === "reboot"
                ? t("workspace.dialog.rebootBody")
                : t("workspace.dialog.powerOffBody")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (powerAction === "reboot")
                  send("device.reboot", { confirm: "ANDROID_REBOOT" });
                else if (powerAction === "power-off")
                  send("device.power-off", { confirm: "ANDROID_POWER_OFF" });
                setPowerAction(null);
              }}
            >
              {powerAction === "reboot"
                ? t("workspace.dialog.confirmReboot")
                : t("workspace.dialog.confirmPowerOff")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog
        open={scriptDraft !== null}
        onOpenChange={(open) => {
          if (!open && !savingScript) setScriptDraft(null);
        }}
      >
        {/* The draft can be long: the shared Textarea grows with its content
            (field-sizing-content), which pushed this centred dialog's buttons
            off screen. Cap the dialog at the viewport and scroll the draft. */}
        <AlertDialogContent className="flex max-h-[90dvh] max-w-2xl flex-col">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("workspace.script.title")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("workspace.script.description")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Textarea
            value={scriptDraft ?? ""}
            onChange={(event) => setScriptDraft(event.target.value)}
            rows={16}
            className="min-h-40 flex-1 resize-none overflow-auto font-mono text-xs [field-sizing:fixed]"
            aria-label={t("workspace.script.draftAria")}
          />
          <AlertDialogFooter className="shrink-0">
            <AlertDialogCancel disabled={savingScript}>
              {t("common.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={savingScript || !scriptDraft}
              onClick={(event) => {
                event.preventDefault();
                void saveScriptDraft();
              }}
            >
              {t("workspace.script.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  );
}
