import type {
  DeviceUiState,
  ForegroundApp,
  LastToast,
  NotificationSummary,
} from "./types.js";

const ACTIVITY_RECORD = /ActivityRecord\{[^\s}]+\s+u\d+\s+([^/\s]+)\/([^\s}]+)/;

const RESUMED_MARKERS = [
  /topResumedActivity=ActivityRecord\{[^\n}]+\}/,
  /mResumedActivity:\s*ActivityRecord\{[^\n}]+\}/,
  /(?:^|\n)\s*ResumedActivity:\s*ActivityRecord\{[^\n}]+\}/,
  /mFocusedActivity:\s*ActivityRecord\{[^\n}]+\}/,
];

const expandActivity = (packageName: string, activity: string): string =>
  activity.startsWith(".") ? `${packageName}${activity}` : activity;

const parseActivityRecord = (chunk: string): ForegroundApp | null => {
  const match = ACTIVITY_RECORD.exec(chunk);
  const packageName = match?.[1];
  const activity = match?.[2];
  if (!packageName || !activity) {
    return null;
  }
  return {
    packageName,
    activity: expandActivity(packageName, activity),
  };
};

export function parseForegroundApp(
  dumpsysActivityOutput: string,
): ForegroundApp | null {
  for (const marker of RESUMED_MARKERS) {
    const line = marker.exec(dumpsysActivityOutput)?.[0];
    if (!line) {
      continue;
    }
    const parsed = parseActivityRecord(line);
    if (parsed) {
      return parsed;
    }
  }
  return null;
}

const hasFlag = (output: string, name: string, value: string): boolean =>
  new RegExp(`(?:^|[\\s])${name}=${value}(?:\\s|$)`, "m").test(output);

export function parseScreenState(dumpsysWindowOutput: string): DeviceUiState {
  const wakefulness = /mWakefulness=(\S+)/.exec(dumpsysWindowOutput)?.[1];
  const screenOn =
    wakefulness === "Asleep" || wakefulness === "Dozing"
      ? false
      : wakefulness === "Awake"
        ? true
        : hasFlag(dumpsysWindowOutput, "mScreenOnFully", "true") ||
          /screenState=SCREEN_STATE_ON\b/.test(dumpsysWindowOutput) ||
          hasFlag(dumpsysWindowOutput, "mScreenState", "ON");

  // KeyguardServiceDelegate reports showingAndNotOccluded=true on these
  // images while showing=false and the launcher is resumed. That flag is not
  // the lock screen.
  const locked =
    hasFlag(dumpsysWindowOutput, "mKeyguardShowing", "true") ||
    hasFlag(dumpsysWindowOutput, "mLockScreenShown", "true") ||
    hasFlag(dumpsysWindowOutput, "showing", "true");

  return { screenOn, locked };
}

const extra = (block: string, name: string): string => {
  const typed = new RegExp(
    `${name}=(?:SpannableString|String) \\(([\\s\\S]*?)\\)`,
  ).exec(block);
  if (typed?.[1] !== undefined) {
    return typed[1].trim();
  }
  const plain = new RegExp(`${name}=([^\\n]+)`).exec(block);
  return plain?.[1]?.trim() ?? "";
};

export function parseNotifications(
  dumpsysNotificationOutput: string,
): NotificationSummary[] {
  const records = dumpsysNotificationOutput.split(/NotificationRecord\(/);
  const summaries: NotificationSummary[] = [];
  for (const record of records.slice(1)) {
    const packageName = /pkg=(\S+)/.exec(record)?.[1];
    const key = /key=([^\s:)]+)/.exec(record)?.[1];
    if (!packageName || !key) {
      continue;
    }
    summaries.push({
      packageName,
      key,
      title: extra(record, "android.title"),
      text: extra(record, "android.text"),
    });
  }
  return summaries;
}

export function parseLastToast(
  dumpsysNotificationOutput: string,
): LastToast | null {
  const records = [
    ...dumpsysNotificationOutput.matchAll(
      /ToastRecord\{[^}]*pkg=([^\s}]+)[^}]*\}([\s\S]*?)(?=ToastRecord\{|$)/g,
    ),
  ];
  const last = records.at(-1);
  const packageName = last?.[1];
  if (!packageName) {
    return null;
  }
  const text = /message=(.+)/.exec(last[2] ?? "")?.[1]?.trim() ?? "";
  return { packageName, text };
}
