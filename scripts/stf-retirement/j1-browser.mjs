#!/usr/bin/env node
/**
 * SR-T23 · J1 in a real headless browser against the LAN console: Google
 * Chrome, Firefox or WebKit (Playwright). The web session comes from the
 * parity API token (no password is typed); every step is checked on the
 * device through adb exec-out. Launcher-independent: Settings is opened from
 * the app drawer when it is not on the home screen, and rotation is checked
 * in Settings (a launcher may be portrait-only).
 *
 *   node scripts/stf-retirement/j1-browser.mjs <serial> <outdir> [--quick] \
 *     [--browser chromium|firefox|webkit]
 *
 * --quick: only open and measure. chromium means Google Chrome (Playwright's
 * bundled Chromium has no H.264). RC_J1_PROXY=socks5://127.0.0.1:1080 routes a
 * browser that macOS has not granted Local Network access (WebKit), which
 * otherwise sees the LAN as offline: `ssh -N -D 127.0.0.1:1080 <host>`.
 */
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import {
  api,
  baseUrl,
  deviceText,
  env,
  http,
  resumedPackage,
  setControlSessionId,
  setSerial,
  setSessionToken,
  sleep,
} from "./lib/client.mjs";

const require = createRequire(
  new URL("../../apps/web/package.json", import.meta.url),
);
const playwright = require("@playwright/test");
const browserIndex = process.argv.indexOf("--browser");
const browserName =
  browserIndex > 0 ? process.argv[browserIndex + 1] : "chromium";
if (!["chromium", "firefox", "webkit"].includes(browserName))
  throw new Error(`unknown browser ${browserName}`);

const [serialArg, outDir] = process.argv.slice(2);
const quick = process.argv.includes("--quick");
mkdirSync(outDir, { recursive: true });
const results = [];
const step = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name} — ${detail}`);
};

// RC_J1_TOKEN_VAR names another token in parity.env (SR-T28: a user created
// after the lease switch); the parity token by default.
const tokenVar = process.env.RC_J1_TOKEN_VAR ?? "RC_PARITY_TOKEN";
if (!/^RC_[A-Z0-9_]+$/.test(tokenVar) || !env[tokenVar])
  throw new Error(`${tokenVar} is not set in parity.env`);
const exchanged = await http("POST", "/api/v1/auth/api-token-session", {
  headers: { authorization: `Bearer ${env[tokenVar]}` },
});
const sessionToken = JSON.parse(exchanged.body.toString()).data.sessionToken;
setSessionToken(sessionToken);
/** Runs `read` with the parity token's session, then switches back. */
const asParityUser = async (read) => {
  if (tokenVar === "RC_PARITY_TOKEN") return read();
  const parity = await http("POST", "/api/v1/auth/api-token-session", {
    headers: { authorization: `Bearer ${env.RC_PARITY_TOKEN}` },
  });
  setSessionToken(JSON.parse(parity.body.toString()).data.sessionToken);
  try {
    return await read();
  } finally {
    setSessionToken(sessionToken);
  }
};
const instance = (await api("GET", "/api/v1/pool/instances")).instances.find(
  (item) => item.stf?.serial === serialArg,
);
setSerial(serialArg);
await deviceText("input keyevent KEYCODE_WAKEUP");
// Settings reopens where the last run left it; the scroll step needs the top.
await deviceText("am force-stop com.android.settings");
await deviceText("input keyevent KEYCODE_HOME");
const session = await api("POST", "/api/v1/control-sessions", {
  instanceId: instance.id,
  mode: "control",
  requestedCapabilities: [],
});
setControlSessionId(session.id);

const browser = await playwright[browserName].launch({
  headless: true,
  ...(browserName === "chromium" ? { channel: "chrome" } : {}),
  ...(process.env.RC_J1_PROXY
    ? { proxy: { server: process.env.RC_J1_PROXY } }
    : {}),
});
console.log(`browser ${browserName} ${browser.version()}`);
try {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 900 },
  });
  await context.addCookies([
    {
      name: "__Host-redroid_session",
      value: sessionToken,
      url: baseUrl.origin,
      secure: true,
      httpOnly: true,
      sameSite: "Strict",
    },
  ]);
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto(`${baseUrl.origin}/workspace/${session.id}`);
  const screen = page.locator('section[aria-label="设备屏幕"]');
  const canvas = screen.locator("canvas");
  const img = screen.locator("img");
  await page.waitForFunction(
    () => {
      const section = document.querySelector('section[aria-label="设备屏幕"]');
      const c = section?.querySelector("canvas");
      return (
        (c && !c.classList.contains("hidden")) || section?.querySelector("img")
      );
    },
    undefined,
    { timeout: 20_000 },
  );
  const format = (await canvas.isVisible()) ? "video/h264" : "image/jpeg";
  const firstFrame = await page.evaluate(
    () =>
      performance.getEntriesByName("redroid:first-frame")[0]?.startTime ?? null,
  );
  const element = format === "video/h264" ? canvas : img;
  await sleep(1_000);
  const box = await element.boundingBox();
  await screen.screenshot({
    path: `${outDir}/screen-${format.replace("/", "-")}.png`,
  });
  step(
    "open",
    Boolean(box),
    `${format}; browser first frame ${firstFrame === null ? "n/a (jpeg has no mark)" : `${Math.round(firstFrame)} ms after navigation start`}; element ${Math.round(box?.width)}×${Math.round(box?.height)} at viewport 1440×900`,
  );
  if (quick) {
    console.log(JSON.stringify({ format, firstFrame, box }));
  } else {
    // a. Settings from the launcher: find the icon on the device, tap the
    // same normalized point on the canvas.
    // The label follows the device language (en / zh-CN instances).
    const findSettings = async () =>
      /<node [^>]*text="(?:Settings|设置)"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(
        await deviceText("uiautomator dump /dev/tty", 30_000),
      );
    let icon = await findSettings();
    let viaDrawer = false;
    if (!icon) {
      // Not on the home screen: swipe up on the canvas to open the drawer.
      const d = await element.boundingBox();
      await page.mouse.move(d.x + d.width / 2, d.y + d.height * 0.85);
      await page.mouse.down();
      for (let i = 1; i <= 10; i += 1)
        await page.mouse.move(
          d.x + d.width / 2,
          d.y + d.height * (0.85 - i * 0.05),
        );
      await page.mouse.up();
      await sleep(1_500);
      icon = await findSettings();
      viaDrawer = true;
    }
    const size = (await deviceText("wm size")).match(/(\d+)x(\d+)\s*$/m);
    const [devW, devH] = [Number(size[1]), Number(size[2])];
    const tapAt = async (x, y) => {
      const b = await element.boundingBox();
      await page.mouse.click(
        b.x + (x / devW) * b.width,
        b.y + (y / devH) * b.height,
      );
    };
    if (icon) {
      const [x1, y1, x2, y2] = icon.slice(1).map(Number);
      await tapAt((x1 + x2) / 2, (y1 + y2) / 2);
      await sleep(2_000);
    }
    const opened = await resumedPackage();
    step(
      "tap Settings",
      opened === "com.android.settings",
      `icon ${icon ? "found" : "not found"}${viaDrawer ? " in the drawer" : ""}; resumed ${opened}`,
    );
    await page.screenshot({ path: `${outDir}/j1-settings.png` });
    // b. Scroll the list with a drag on the canvas.
    // The first list text below the search bar; the resource ids differ
    // between Settings builds, so match on text order instead.
    const firstItem = async () => {
      const texts = [
        ...(await deviceText("uiautomator dump /dev/tty", 30_000)).matchAll(
          /text="([^"]+)"/g,
        ),
      ].map((match) => match[1]);
      // "Search settings" on Android 12–15, "Search Settings" on 16.
      const search = texts.findIndex(
        (text) =>
          text.toLowerCase() === "search settings" || text === "搜索设置",
      );
      return texts[search + 1] ?? null;
    };
    const before = await firstItem();
    const b = await element.boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height * 0.8);
    await page.mouse.down();
    for (let i = 1; i <= 10; i += 1)
      await page.mouse.move(
        b.x + b.width / 2,
        b.y + b.height * (0.8 - i * 0.05),
      );
    await page.mouse.up();
    await sleep(1_500);
    const after = await firstItem();
    step(
      "scroll",
      before !== null && after !== null && before !== after,
      `first list title "${before}" → "${after}"`,
    );
    // c. Back to the launcher with the console's Home button.
    await page.getByRole("button", { name: "主页" }).first().click();
    await sleep(1_500);
    const home = await resumedPackage();
    step("home", home && home !== "com.android.settings", `resumed ${home}`);
    // d. Type into a text field: the WebView shell URL bar, tapped through the
    // canvas; clearing it is set-up on the device.
    await deviceText(
      "am start -W -n org.chromium.webview_shell/.WebViewBrowserActivity",
    );
    await sleep(1_500);
    const field = (text) =>
      /<node [^>]*resource-id="org\.chromium\.webview_shell:id\/url_field"[^>]*>/.exec(
        text,
      )?.[0] ?? "";
    const fieldNode = field(
      await deviceText("uiautomator dump /dev/tty", 30_000),
    );
    const fb = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(fieldNode);
    if (fb) {
      const [x1, y1, x2, y2] = fb.slice(1).map(Number);
      await tapAt((x1 + x2) / 2, (y1 + y2) / 2);
      await sleep(800);
    }
    await deviceText(
      `input keyevent KEYCODE_MOVE_END ${"KEYCODE_DEL ".repeat(40)}`,
    );
    // An IME commit lands as one input event, as from a Chinese keyboard.
    await page.keyboard.insertText("hello 世界");
    await sleep(2_500);
    const typed =
      /text="([^"]*)"/.exec(
        field(await deviceText("uiautomator dump /dev/tty", 30_000)),
      )?.[1] ?? null;
    step(
      "type hello 世界",
      typed === "hello 世界",
      `URL field reads ${JSON.stringify(typed)}`,
    );
    await page.screenshot({ path: `${outDir}/j1-typed.png` });
    // e. Rotate to landscape and back with the console's Rotate button, in
    // Settings (a launcher may be portrait-only); opening it is set-up.
    await deviceText("am start -W -a android.settings.SETTINGS");
    await sleep(1_000);
    const rotateButton = page.getByRole("button", { name: "旋转" }).first();
    await rotateButton.click();
    await sleep(2_500);
    const landscape = await element.boundingBox();
    const rotation = (
      await deviceText("settings get system user_rotation")
    ).trim();
    await page.screenshot({ path: `${outDir}/j1-landscape.png` });
    step(
      "rotate",
      rotation === "1" && landscape.width > landscape.height,
      `user_rotation ${rotation}; element ${Math.round(landscape.width)}×${Math.round(landscape.height)}`,
    );
    for (let i = 0; i < 3; i += 1) {
      await rotateButton.click();
      await sleep(800);
    }
    await sleep(1_500);
    const back = (await deviceText("settings get system user_rotation")).trim();
    const portrait = await element.boundingBox();
    step(
      "rotate back",
      back === "0" && portrait.height > portrait.width,
      `user_rotation ${back}; element ${Math.round(portrait.width)}×${Math.round(portrait.height)}`,
    );
    // f. Release from the console.
    await page.getByRole("button", { name: "结束使用" }).click();
    await sleep(2_000);
    // Checked as the parity user: a developer role may not list sessions.
    const released = await asParityUser(async () =>
      (await api("GET", "/api/v1/control-sessions")).sessions.find(
        (item) => item.id === session.id,
      ),
    );
    step(
      "release",
      !released || released.status !== "active",
      `session status ${released?.status ?? "gone"}`,
    );
  }
  step(
    "no page errors",
    pageErrors.length === 0,
    pageErrors.slice(0, 3).join(" | ") || "none",
  );
} finally {
  await browser.close();
  await api("DELETE", `/api/v1/control-sessions/${session.id}`).catch(
    () => undefined,
  );
}
console.log(
  `RC_J1 ${results.filter((r) => r.ok).length}/${results.length} passed`,
);
