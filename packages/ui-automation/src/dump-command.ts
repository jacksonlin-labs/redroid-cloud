// Same recipe as packages/mcp-tools ui_dump: dump to a file then cat, because
// HTTP DevicePort has shell but not execOut, and root dumps are silently empty.
export const UI_DUMP_COMMAND =
  "uiautomator dump /sdcard/rc-ui.xml >/dev/null 2>&1 && cat /sdcard/rc-ui.xml && rm -f /sdcard/rc-ui.xml";
