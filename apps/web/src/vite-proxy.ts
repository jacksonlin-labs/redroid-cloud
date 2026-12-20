import type { ProxyOptions } from "vite";

type DevelopmentProxyOptions = {
  target: string;
  origin: string;
  host?: string;
};

export function createDevelopmentProxy({
  target,
  origin,
  host,
}: DevelopmentProxyOptions): Record<string, ProxyOptions> {
  const createTargetProxy = (): ProxyOptions => ({
    target,
    changeOrigin: true,
    secure: false,
    ws: true,
    configure(proxy) {
      const setTargetHeaders = (proxyRequest: {
        setHeader(name: string, value: string): void;
      }) => {
        proxyRequest.setHeader("Origin", origin);
        if (host) proxyRequest.setHeader("Host", host);
      };
      proxy.on("proxyReq", setTargetHeaders);
      proxy.on("proxyReqWs", setTargetHeaders);
    },
  });

  return {
    "/api": createTargetProxy(),
    "/ws/v1/control": createTargetProxy(),
    "/bridge/v1/control": createTargetProxy(),
  };
}
