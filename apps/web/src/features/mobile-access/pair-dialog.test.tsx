// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { MobilePairingCreateResponse, MobilePairingStatus } from "@redroid/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import "../../i18n.js";
import { PairingSession } from "./pair-dialog.js";

vi.mock("qrcode.react", () => ({
  QRCodeSVG: ({ value }: { value: string }) => <svg data-value={value} />,
}));

const created: MobilePairingCreateResponse = {
  pairingId: "22222222-2222-4222-8222-222222222222",
  qrUri: "rcloud://pair?v=1&o=https%3A%2F%2Fplatform.test&s=ab&a=&c=code&n=Redroid",
  expiresAt: "2026-04-02T00:05:00.000Z",
};

async function mount(
  readStatus: (pairingId: string) => Promise<MobilePairingStatus>,
  expiresAt = created.expiresAt,
) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <PairingSession
        created={{ ...created, expiresAt }}
        readStatus={readStatus}
        onRegenerate={() => undefined}
      />,
    );
  });
  return { container, root };
}

describe("pairing session", () => {
  let root: Root | null = null;

  afterEach(() => {
    vi.useRealTimers();
    act(() => {
      root?.unmount();
    });
    document.body.innerHTML = "";
    root = null;
  });

  it("shows the expired action when the five-minute countdown ends", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-02T00:00:00.000Z"));
    const rendered = await mount(async () => ({
      pairingId: created.pairingId,
      status: "pending",
      deviceName: null,
    }));
    root = rendered.root;
    expect(rendered.container.textContent).not.toContain("已过期，重新生成");
    await act(async () => {
      vi.advanceTimersByTime(5 * 60 * 1000);
    });
    expect(rendered.container.textContent).toContain("已过期，重新生成");
  });

  it("shows the device name once polling reports consumed", async () => {
    const rendered = await mount(
      async () => ({
        pairingId: created.pairingId,
        status: "consumed",
        deviceName: "Pixel 5",
      }),
      new Date(Date.now() + 5 * 60_000).toISOString(),
    );
    root = rendered.root;
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(rendered.container.textContent).toContain("Pixel 5");
  });
});
