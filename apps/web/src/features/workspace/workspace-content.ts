export const APK_UPLOAD_MAX_BYTES = 2 * 1024 * 1024 * 1024;

export const issueFreshCapabilityTicket = async <T>(
  issue: () => Promise<T>,
  reprobe: () => Promise<unknown>,
): Promise<T> => {
  try {
    return await issue();
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    if (code !== "CAPABILITY_STALE" && code !== "CAPABILITY_UNKNOWN")
      throw error;
    await reprobe();
    return issue();
  }
};

type DownloadDocument = {
  createElement: (name: "a") => {
    href: string;
    download: string;
    click: () => void;
    remove: () => void;
  };
  body: { appendChild: (element: unknown) => unknown };
};

export const triggerBrowserDownload = (
  url: string,
  fileName: string,
  target: DownloadDocument = document as unknown as DownloadDocument,
) => {
  const link = target.createElement("a");
  link.href = url;
  link.download = fileName;
  target.body.appendChild(link);
  link.click();
  link.remove();
};

export const contentDispositionFileName = (
  value: string | null,
  fallback: string,
) => {
  const match = value?.match(/filename\*=UTF-8''([^;]+)/i);
  if (!match?.[1]) return fallback;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return fallback;
  }
};
