import { PERMISSIONS, type BatchAction } from "@redroid/shared";

import type { CapabilityState } from "./types.js";

const GATED_CAPABILITIES = new Set([
  "screenshot",
  "device-reboot",
  "device-settings.ringer",
  "device-settings.wifi",
  "device-settings.bluetooth",
]);

export const capabilityForAction = (action: BatchAction): string => {
  switch (action.type) {
    case "app.install":
      return "apps.install";
    case "app.uninstall":
      return "apps.uninstall";
    case "app.launch":
      return "apps.launch";
    case "app.stop":
      return "apps.stop";
    case "file.push":
      return "files.upload";
    case "screenshot.capture":
      return "screenshot";
    case "device.reboot":
      return "device-reboot";
    case "settings.set":
      if (
        action.key === "ringer" ||
        action.key === "wifi" ||
        action.key === "bluetooth"
      )
        return `device-settings.${action.key}`;
      return "shell";
  }
};

export const permissionForAction = (action: BatchAction): string => {
  switch (action.type) {
    case "app.install":
      return PERMISSIONS.CONTROL_APP_INSTALL;
    case "app.uninstall":
      return PERMISSIONS.CONTROL_APP_UNINSTALL;
    case "app.launch":
      return PERMISSIONS.CONTROL_APP_LAUNCH;
    case "app.stop":
      return PERMISSIONS.CONTROL_APP_STOP;
    case "file.push":
      return PERMISSIONS.CONTROL_FILE_UPLOAD;
    case "screenshot.capture":
      return PERMISSIONS.CONTROL_SCREENSHOT_CAPTURE;
    case "device.reboot":
      return PERMISSIONS.CONTROL_DEVICE_REBOOT;
    case "settings.set":
      return PERMISSIONS.CONTROL_AUTOMATION_DEVICE_SETTINGS;
  }
};

export const isGatedCapability = (capability: string): boolean =>
  GATED_CAPABILITIES.has(capability);

export const classifyCapability = (
  state: CapabilityState,
): "executable" | "inapplicable" | "unknown" => {
  if (state === "supported") return "executable";
  if (state === "unsupported" || state === "disabled") return "inapplicable";
  return "unknown";
};
