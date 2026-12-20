import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { QRCodeSVG } from "qrcode.react";
import {
  DEFAULT_MOBILE_BRANDING,
  DEFAULT_MOBILE_POLICY,
  type AuthContext,
  type MobileConfig,
  type MobileDiagnosticsEntry,
  type MobileSettingsUpdate,
} from "@redroid/shared";

import {
  listMobileDiagnostics,
  PlatformApiError,
  readMobileConfig,
  readMobileSettings,
  writeMobileSettings,
} from "../../api.js";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

function emptySettings(): MobileSettingsUpdate {
  return {
    branding: { ...DEFAULT_MOBILE_BRANDING },
    policy: { ...DEFAULT_MOBILE_POLICY },
    minAppBuild: 0,
  };
}

function downloadUrl(path: string): string {
  if (path.startsWith("https://") || path.startsWith("http://")) return path;
  return `${window.location.origin}${path.startsWith("/") ? path : `/${path}`}`;
}

export function MobileAccessPage({
  context,
  loadSettings = readMobileSettings,
  saveSettings = writeMobileSettings,
  loadConfig = readMobileConfig,
  loadDiagnostics = listMobileDiagnostics,
}: {
  context: AuthContext;
  loadSettings?: () => Promise<MobileSettingsUpdate>;
  saveSettings?: (
    input: MobileSettingsUpdate,
    csrfToken: string,
  ) => Promise<MobileSettingsUpdate>;
  loadConfig?: () => Promise<MobileConfig>;
  loadDiagnostics?: () => Promise<MobileDiagnosticsEntry[]>;
}) {
  const { t } = useTranslation();
  const [settings, setSettings] = useState<MobileSettingsUpdate>(emptySettings);
  const [config, setConfig] = useState<MobileConfig | null>(null);
  const [entries, setEntries] = useState<MobileDiagnosticsEntry[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stopped = false;
    void Promise.all([loadSettings(), loadConfig(), loadDiagnostics()])
      .then(([nextSettings, nextConfig, nextEntries]) => {
        if (stopped) return;
        setSettings(nextSettings);
        setConfig(nextConfig);
        setEntries(nextEntries);
      })
      .catch((cause: unknown) => {
        if (!stopped)
          setError(cause instanceof Error ? cause.message : t("mobileAccess.loadFailed"));
      });
    return () => {
      stopped = true;
    };
  }, [loadConfig, loadDiagnostics, loadSettings, t]);

  const android = config?.releases.android ?? null;
  const apkUrl = android ? downloadUrl(android.url) : null;

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-bold tracking-tight">{t("mobileAccess.title")}</h1>
        <p className="text-muted-foreground">{t("mobileAccess.description")}</p>
      </div>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      <Card>
        <CardHeader>
          <CardTitle>{t("mobileAccess.branding")}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <Label className="grid gap-2">
            {t("mobileAccess.productName")}
            <Input
              value={settings.branding.productName}
              onChange={(event) =>
                setSettings({
                  ...settings,
                  branding: { ...settings.branding, productName: event.target.value },
                })
              }
            />
          </Label>
          <Label className="grid gap-2">
            {t("mobileAccess.color")}
            <Input
              value={settings.branding.primaryColor}
              onChange={(event) =>
                setSettings({
                  ...settings,
                  branding: { ...settings.branding, primaryColor: event.target.value },
                })
              }
            />
          </Label>
          <Label className="grid gap-2">
            {t("mobileAccess.minBuild")}
            <Input
              type="number"
              min={0}
              value={settings.minAppBuild}
              onChange={(event) =>
                setSettings({ ...settings, minAppBuild: Number(event.target.value) })
              }
            />
          </Label>
          <Label className="flex items-center justify-between gap-3">
            {t("mobileAccess.watermark")}
            <Switch
              checked={settings.policy.watermark}
              onCheckedChange={(checked) =>
                setSettings({
                  ...settings,
                  policy: { ...settings.policy, watermark: checked },
                })
              }
            />
          </Label>
          <Label className="flex items-center justify-between gap-3">
            {t("mobileAccess.capture")}
            <Switch
              checked={settings.policy.blockScreenCapture}
              onCheckedChange={(checked) =>
                setSettings({
                  ...settings,
                  policy: { ...settings.policy, blockScreenCapture: checked },
                })
              }
            />
          </Label>
          <Label className="flex items-center justify-between gap-3">
            {t("mobileAccess.biometric")}
            <Switch
              checked={settings.policy.requireBiometric}
              onCheckedChange={(checked) =>
                setSettings({
                  ...settings,
                  policy: { ...settings.policy, requireBiometric: checked },
                })
              }
            />
          </Label>
          <div className="sm:col-span-2">
            <Button
              type="button"
              onClick={() => {
                setError(null);
                void saveSettings(settings, context.csrfToken)
                  .then(setSettings)
                  .catch((cause: unknown) => {
                    setError(
                      cause instanceof PlatformApiError
                        ? cause.message
                        : t("mobileAccess.saveFailed"),
                    );
                  });
              }}
            >
              {t("common.save")}
            </Button>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t("mobileAccess.apk")}</CardTitle>
        </CardHeader>
        <CardContent>
          {apkUrl && android ? (
            <div className="flex flex-col items-start gap-3">
              <QRCodeSVG value={apkUrl} size={160} />
              <a className="text-sm underline" href={apkUrl}>
                {android.fileName}
              </a>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{t("mobileAccess.noApk")}</p>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t("mobileAccess.diagnostics")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          {entries.length === 0 ? (
            <p className="text-muted-foreground">{t("mobileAccess.noDiagnostics")}</p>
          ) : (
            entries.map((entry) => (
              <div key={entry.id} className="flex flex-wrap items-center gap-3">
                <span>{entry.username}</span>
                <span>{entry.platform}</span>
                <span>{entry.appVersion}</span>
                <span>{entry.receivedAt}</span>
                <a
                  className="underline"
                  href={`/api/v1/mobile/diagnostics/${entry.id}/content`}
                >
                  {t("mobileAccess.download")}
                </a>
              </div>
            ))
          )}
        </CardContent>
      </Card>
    </div>
  );
}
