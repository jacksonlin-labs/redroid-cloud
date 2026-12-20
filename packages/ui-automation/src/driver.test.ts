import { describe, expect, it, vi } from "vitest";

import { describeSelector, UiDriver, UiTimeoutError } from "./index.js";

const loginXml = `<?xml version='1.0'?><hierarchy rotation="0">
  <node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.app" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" scrollable="false" selected="false" bounds="[0,0][1080,2400]">
    <node index="0" text="登录" resource-id="com.app:id/login" class="android.widget.Button" package="com.app" content-desc="" checkable="false" checked="false" clickable="true" enabled="true" scrollable="false" selected="false" bounds="[100,200][300,280]" />
  </node>
</hierarchy>`;

const emptyXml = `<?xml version='1.0'?><hierarchy rotation="0">
  <node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.app" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" scrollable="false" selected="false" bounds="[0,0][1080,2400]" />
</hierarchy>`;

const scrollableXml = `<?xml version='1.0'?><hierarchy rotation="0">
  <node index="0" text="" resource-id="" class="android.widget.ScrollView" package="com.app" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" scrollable="true" selected="false" bounds="[0,100][1080,2000]" />
</hierarchy>`;

const LOGIN = { text: "登录" as const };

function fakePort(xmls: string[]) {
  const commands: string[] = [];
  let dumps = 0;
  return {
    commands,
    dumpCount: () => dumps,
    device: {
      shell: async (_endpoint: string, command: string) => {
        commands.push(command);
        if (command.includes("uiautomator dump")) {
          const xml = xmls[Math.min(dumps, xmls.length - 1)] ?? "";
          dumps += 1;
          return { stdout: xml, exitCode: 0 };
        }
        return { stdout: "", exitCode: 0 };
      },
    },
  };
}

describe("UiDriver wait loop", () => {
  it("returns on the first dump when the selector is already there", async () => {
    const fake = fakePort([loginXml]);
    const driver = new UiDriver(fake.device, "127.0.0.1:5555");
    const el = await driver.waitFor(LOGIN);
    expect(el.text).toBe("登录");
    expect(el.centerX).toBe(200);
    expect(el.centerY).toBe(240);
    expect(fake.dumpCount()).toBe(1);
  });

  it("keeps dumping until the third poll hits", async () => {
    const fake = fakePort([emptyXml, emptyXml, loginXml]);
    const driver = new UiDriver(fake.device, "127.0.0.1:5555");
    const el = await driver.waitFor(LOGIN, {
      timeoutMs: 1_000,
      intervalMs: 5,
    });
    expect(el.text).toBe("登录");
    expect(fake.dumpCount()).toBe(3);
  });

  it("throws UiTimeoutError naming the selector and the wait budget", async () => {
    const fake = fakePort([emptyXml]);
    const driver = new UiDriver(fake.device, "127.0.0.1:5555");
    const selector = { text: "登录", resourceId: "com.app:id/login" };
    try {
      await driver.waitFor(selector, { timeoutMs: 40, intervalMs: 5 });
      expect.fail("expected UiTimeoutError");
    } catch (error) {
      expect(error).toBeInstanceOf(UiTimeoutError);
      const message = error instanceof Error ? error.message : String(error);
      expect(message).toContain(describeSelector(selector));
      expect(message).toContain("40");
    }
    expect(fake.dumpCount()).toBeGreaterThanOrEqual(1);
  });

  it("waitGone returns once a previously present node is gone", async () => {
    const fake = fakePort([loginXml, loginXml, emptyXml]);
    const driver = new UiDriver(fake.device, "127.0.0.1:5555");
    await driver.waitGone(LOGIN, { timeoutMs: 1_000, intervalMs: 5 });
    expect(fake.dumpCount()).toBe(3);
  });
});

describe("UiDriver element actions", () => {
  it("finds without waiting past the first dump", async () => {
    const fake = fakePort([loginXml]);
    const driver = new UiDriver(fake.device, "127.0.0.1:5555");
    expect(await driver.exists(LOGIN)).toBe(true);
    expect(await driver.find({ text: "没有" })).toBeNull();
  });

  it("clicks the matched element's centre via input tap", async () => {
    const fake = fakePort([loginXml]);
    const driver = new UiDriver(fake.device, "127.0.0.1:5555");
    await driver.click(LOGIN);
    expect(
      fake.commands.some((command) => command === "input tap 200 240"),
    ).toBe(true);
  });

  it("setText focuses then types with the existing percent-first encoding", async () => {
    const fake = fakePort([loginXml]);
    const driver = new UiDriver(fake.device, "127.0.0.1:5555");
    await driver.setText(LOGIN, "100% sure");
    expect(fake.commands).toContain("input tap 200 240");
    // Same encoding as packages/device-port/src/input.ts: percent first, then %s.
    expect(fake.commands).toContain("input text '100%%%ssure'");
  });

  it("getText returns the matched node's text", async () => {
    const fake = fakePort([loginXml]);
    const driver = new UiDriver(fake.device, "127.0.0.1:5555");
    expect(await driver.getText(LOGIN)).toBe("登录");
  });

  it("scrollTo swipes a scrollable node until the selector appears", async () => {
    const fake = fakePort([scrollableXml, loginXml]);
    const driver = new UiDriver(fake.device, "127.0.0.1:5555");
    const el = await driver.scrollTo(LOGIN, {
      timeoutMs: 1_000,
      intervalMs: 5,
    });
    expect(el.text).toBe("登录");
    const swipe = fake.commands.find((command) =>
      command.startsWith("input swipe "),
    );
    expect(swipe).toBeDefined();
    // A slow drag over half the scrollable, not a fling that skips the target.
    const [, , x1, y1, x2, y2, duration] = swipe!.split(" ").map(Number);
    expect(x1).toBe(x2);
    expect(duration).toBe(1_500);
    expect(y1! - y2!).toBeGreaterThan(0);
  });

  it("scrollTo waits 30s by default, not the generic 10s", async () => {
    // A long list needs more drags than fit in 10s (LAN: "System" in A14
    // Settings missed by one drag).
    vi.useFakeTimers();
    try {
      const fake = fakePort([scrollableXml]);
      const driver = new UiDriver(fake.device, "127.0.0.1:5555");
      const outcome = driver.scrollTo(LOGIN).then(
        () => "found",
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(25_000);
      let settled: unknown = "pending";
      void outcome.then((value) => {
        settled = value;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe("pending");
      await vi.advanceTimersByTimeAsync(6_000);
      const error = await outcome;
      expect(error).toBeInstanceOf(UiTimeoutError);
      expect((error as UiTimeoutError).timeoutMs).toBe(30_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("scrollTo turns around at the end of the list when the target is above", async () => {
    // A list already at its bottom: a forward swipe changes nothing, so the
    // target (recorded higher up) is reached by scrolling back.
    const bottom = `<?xml version='1.0'?><hierarchy rotation="0">
  <node index="0" text="" resource-id="" class="android.widget.ScrollView" package="com.app" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" scrollable="true" selected="false" bounds="[0,100][1080,2000]">
    <node index="0" text="Storage" resource-id="" class="android.widget.TextView" package="com.app" content-desc="" checkable="false" checked="false" clickable="true" enabled="true" scrollable="false" selected="false" bounds="[0,1800][1080,1900]" />
  </node>
</hierarchy>`;
    const fake = fakePort([bottom, bottom, bottom, loginXml]);
    const driver = new UiDriver(fake.device, "127.0.0.1:5555");
    await driver.scrollTo(LOGIN, { timeoutMs: 1_000, intervalMs: 5 });
    const swipes = fake.commands.filter((command) =>
      command.startsWith("input swipe "),
    );
    const direction = (command: string) => {
      const [, , , y1, , y2] = command.split(" ").map(Number);
      return y1! > y2! ? "forward" : "backward";
    };
    // Forward first; an unchanged screen turns it around (and again at the
    // other end, since this fake never moves).
    expect(swipes.map(direction)).toEqual(["forward", "backward", "forward"]);
  });

  it("longClick holds the centre with an in-place swipe", async () => {
    const fake = fakePort([loginXml]);
    const driver = new UiDriver(fake.device, "127.0.0.1:5555");
    await driver.longClick(LOGIN);
    expect(fake.commands).toContain("input swipe 200 240 200 240 1000");
  });

  it("clearText focuses, moves to the end, then repeats delete", async () => {
    const fake = fakePort([loginXml]);
    const driver = new UiDriver(fake.device, "127.0.0.1:5555");
    await driver.clearText(LOGIN);
    expect(fake.commands).toContain("input tap 200 240");
    expect(fake.commands).toContain("input keyevent KEYCODE_MOVE_END");
    expect(fake.commands).toContain("input keyevent --repeat 250 KEYCODE_DEL");
  });
});

describe("UiDriver dump failures", () => {
  it("rejects an empty dump and includes the exit code", async () => {
    const driver = new UiDriver(
      {
        shell: async () => ({ stdout: "", exitCode: 0 }),
      },
      "127.0.0.1:5555",
    );
    await expect(driver.dump()).rejects.toThrow(/exitCode=0/);
  });
});
