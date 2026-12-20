import type { RemoteAdbDevice } from "@redroid/shared";

import i18n from "@/i18n";

/**
 * The text an operator pastes into a coding Agent on another machine so it can
 * use this device over plain ADB. Nothing else is installed on that machine:
 * the endpoint, the device's real screen size and the deadline are all in the
 * prompt, so the Agent never has to ask or guess.
 *
 * The deadline is written as an absolute time with its zone as well as a
 * remaining duration. The Agent reads this long after it was copied, and a
 * remaining-only duration is wrong by the time it acts on it.
 */
export interface AgentPromptInput {
  endpoint: string;
  expiresAt: string | null;
  permanent: boolean;
  device: RemoteAdbDevice | null;
  now: Date;
  /** IANA zone the deadline is written in; the operator's own by default. */
  timeZone?: string;
}

const pad = (value: number) => String(value).padStart(2, "0");

const formatDeadline = (iso: string, timeZone: string) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date(iso))
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
};

const formatRemaining = (ms: number) => {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const hours = Math.floor(minutes / 60);
  return hours > 0
    ? i18n.t("workspace.agentPrompt.hoursMinutes", {
        hours,
        minutes: pad(minutes % 60),
      })
    : i18n.t("workspace.agentPrompt.minutesOnly", { minutes });
};

const describeLifetime = (input: AgentPromptInput, timeZone: string) => {
  if (input.permanent) return i18n.t("workspace.agentPrompt.permanent");
  if (!input.expiresAt) return i18n.t("workspace.agentPrompt.unknownExpiry");
  const remaining = new Date(input.expiresAt).valueOf() - input.now.valueOf();
  return i18n.t("workspace.agentPrompt.expires", {
    deadline: formatDeadline(input.expiresAt, timeZone),
    timeZone,
    remaining: formatRemaining(remaining),
  });
};

const describeDevice = (device: RemoteAdbDevice | null) => {
  if (!device) return [i18n.t("workspace.agentPrompt.noDevice")];
  const android = device.androidRelease
    ? device.apiLevel
      ? i18n.t("workspace.agentPrompt.androidWithApi", {
          release: device.androidRelease,
          api: device.apiLevel,
        })
      : `Android ${device.androidRelease}`
    : i18n.t("workspace.agentPrompt.notRecorded");
  const screen =
    device.width && device.height
      ? device.dpi
        ? i18n.t("workspace.agentPrompt.screenWithDpi", {
            width: device.width,
            height: device.height,
            dpi: device.dpi,
          })
        : `${device.width}x${device.height}`
      : i18n.t("workspace.agentPrompt.notRecorded");
  return [
    i18n.t("workspace.agentPrompt.deviceName", { name: device.displayName }),
    i18n.t("workspace.agentPrompt.androidVersion", { android }),
    i18n.t("workspace.agentPrompt.screenSize", { screen }),
  ];
};

export const buildAgentPrompt = (input: AgentPromptInput): string => {
  const timeZone =
    input.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const endpoint = input.endpoint;
  return [
    i18n.t("workspace.agentPrompt.intro"),
    "",
    i18n.t("workspace.agentPrompt.deviceHeading"),
    i18n.t("workspace.agentPrompt.adbAddress", { endpoint }),
    ...describeDevice(input.device),
    i18n.t("workspace.agentPrompt.lifetime", {
      lifetime: describeLifetime(input, timeZone),
    }),
    "",
    i18n.t("workspace.agentPrompt.connectHeading"),
    i18n.t("workspace.agentPrompt.connectIntro"),
    i18n.t("workspace.agentPrompt.step1", { endpoint }),
    i18n.t("workspace.agentPrompt.step2", { endpoint }),
    i18n.t("workspace.agentPrompt.step3"),
    i18n.t("workspace.agentPrompt.step3AuthPending"),
    i18n.t("workspace.agentPrompt.step3Unauthorized", { endpoint }),
    i18n.t("workspace.agentPrompt.step3Refused"),
    i18n.t("workspace.agentPrompt.step4", { endpoint }),
    "",
    i18n.t("workspace.agentPrompt.commandsHeading"),
    i18n.t("workspace.agentPrompt.commandsIntro", { endpoint }),
    i18n.t("workspace.agentPrompt.screenshot"),
    i18n.t("workspace.agentPrompt.uiDump"),
    i18n.t("workspace.agentPrompt.tapSwipe"),
    i18n.t("workspace.agentPrompt.text"),
    i18n.t("workspace.agentPrompt.keys"),
    i18n.t("workspace.agentPrompt.install"),
    i18n.t("workspace.agentPrompt.launch"),
    i18n.t("workspace.agentPrompt.logcat"),
    i18n.t("workspace.agentPrompt.files"),
    "",
    i18n.t("workspace.agentPrompt.rulesHeading"),
    i18n.t("workspace.agentPrompt.noReboot"),
    i18n.t("workspace.agentPrompt.noKillServer"),
    i18n.t("workspace.agentPrompt.disconnect", { endpoint }),
  ].join("\n");
};
