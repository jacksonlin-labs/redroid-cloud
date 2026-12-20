import { describe, expect, it } from "vitest";

import { createDevelopmentProxy } from "./vite-proxy.js";

describe("Vite development proxy", () => {
  it("forwards the complete remote workspace transport", () => {
    const proxy = createDevelopmentProxy({
      target: "https://controller.example.test",
      origin: "https://controller.example.test",
    });

    expect(proxy["/api"]?.ws).toBe(true);
    expect(proxy["/ws/v1/control"]?.ws).toBe(true);
    expect(proxy["/bridge/v1/control"]?.ws).toBe(true);
  });
});
