import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  PERMISSIONS,
  licenseFileSchema,
  type AuthContext,
  type LicenseFile,
  type LicenseStatus,
} from "@redroid/shared";

import { importLicense, PlatformApiError, readLicense } from "../../api.js";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";

export function LicensePage({
  context,
  load = readLicense,
  save = importLicense,
}: {
  context: AuthContext;
  load?: () => Promise<LicenseStatus>;
  save?: (file: LicenseFile, csrfToken: string) => Promise<LicenseStatus>;
}) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<LicenseStatus | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const canImport = context.profile.permissions.includes(
    PERMISSIONS.SYSTEM_LICENSE_MANAGE,
  );

  useEffect(() => {
    let stopped = false;
    void load()
      .then((value) => {
        if (!stopped) setStatus(value);
      })
      .catch((cause: unknown) => {
        if (!stopped)
          setError(cause instanceof Error ? cause.message : t("license.loadFailed"));
      });
    return () => {
      stopped = true;
    };
  }, [load, t]);

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-bold tracking-tight">{t("license.title")}</h1>
        <p className="text-muted-foreground">{t("license.description")}</p>
      </div>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {status ? (
        <Card>
          <CardHeader>
            <CardTitle>{t(`license.states.${status.state}`)}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-muted-foreground">{t("license.deploymentId")}</span>
              <code>{status.deploymentId}</code>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  void navigator.clipboard.writeText(status.deploymentId).then(() => {
                    setCopied(true);
                  });
                }}
              >
                {copied ? t("license.copied") : t("license.copy")}
              </Button>
            </div>
            <p>
              {t("license.usage", {
                instances: status.usage.instances,
                maxInstances: status.effectiveLimits.maxInstances,
                devices: status.usage.mobileDevices,
                maxDevices: status.effectiveLimits.maxMobileDevices,
              })}
            </p>
            {status.license ? (
              <p>
                {t("license.file", {
                  customer: status.license.customer,
                  edition: status.license.edition,
                  expiresAt: status.license.expiresAt,
                })}
              </p>
            ) : null}
          </CardContent>
        </Card>
      ) : null}
      {canImport ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("license.import")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <Textarea
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder={t("license.importHint")}
              rows={8}
            />
            <Button
              type="button"
              onClick={() => {
                setError(null);
                let file: LicenseFile;
                try {
                  file = licenseFileSchema.parse(JSON.parse(draft));
                } catch (cause) {
                  setError(
                    cause instanceof Error
                      ? t("license.importInvalid")
                      : t("license.importFailed"),
                  );
                  return;
                }
                void save(file, context.csrfToken)
                  .then(setStatus)
                  .catch((cause: unknown) => {
                    setError(
                      cause instanceof PlatformApiError
                        ? cause.message
                        : t("license.importFailed"),
                    );
                  });
              }}
            >
              {t("license.import")}
            </Button>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
