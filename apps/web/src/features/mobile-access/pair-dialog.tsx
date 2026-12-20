import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { QRCodeSVG } from "qrcode.react";
import type { MobilePairingCreateResponse, MobilePairingStatus } from "@redroid/shared";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export function PairingSession({
  created,
  readStatus,
  onRegenerate,
}: {
  created: MobilePairingCreateResponse;
  readStatus: (pairingId: string) => Promise<MobilePairingStatus>;
  onRegenerate: () => void;
}) {
  const { t } = useTranslation();
  const [now, setNow] = useState(() => Date.now());
  const [deviceName, setDeviceName] = useState<string | null>(null);
  const expired = Date.parse(created.expiresAt) <= now;

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (expired || deviceName !== null) return;
    let stopped = false;
    const poll = () => {
      void readStatus(created.pairingId).then((value) => {
        if (stopped) return;
        if (value.status === "consumed") setDeviceName(value.deviceName ?? "");
        if (value.status === "expired") setNow(Date.parse(created.expiresAt));
      });
    };
    poll();
    const timer = window.setInterval(poll, 2000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [created.expiresAt, created.pairingId, deviceName, expired, readStatus]);

  if (deviceName !== null) {
    return <p>{deviceName}</p>;
  }
  if (expired) {
    return (
      <Button type="button" variant="outline" onClick={onRegenerate}>
        {t("mobileAccess.pairExpired")}
      </Button>
    );
  }
  const remaining = Math.max(0, Date.parse(created.expiresAt) - now);
  const minutes = Math.floor(remaining / 60_000);
  const seconds = Math.floor((remaining % 60_000) / 1000);
  return (
    <div className="flex flex-col items-center gap-3">
      <QRCodeSVG value={created.qrUri} size={196} />
      <p className="text-sm text-muted-foreground">
        {t("mobileAccess.countdown", {
          time: `${minutes}:${String(seconds).padStart(2, "0")}`,
        })}
      </p>
    </div>
  );
}

export function PairingDialog({
  open,
  onOpenChange,
  createPairing,
  readStatus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  createPairing: () => Promise<MobilePairingCreateResponse>;
  readStatus: (pairingId: string) => Promise<MobilePairingStatus>;
}) {
  const { t } = useTranslation();
  const [created, setCreated] = useState<MobilePairingCreateResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let stopped = false;
    setCreated(null);
    setError(null);
    void createPairing()
      .then((value) => {
        if (!stopped) setCreated(value);
      })
      .catch((cause: unknown) => {
        if (!stopped)
          setError(cause instanceof Error ? cause.message : t("mobileAccess.pairFailed"));
      });
    return () => {
      stopped = true;
    };
  }, [createPairing, open, t]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("shell.useOnPhone")}</DialogTitle>
          <DialogDescription>{t("mobileAccess.pairHint")}</DialogDescription>
        </DialogHeader>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        {created ? (
          <PairingSession
            key={created.pairingId}
            created={created}
            readStatus={readStatus}
            onRegenerate={() => {
              void createPairing().then(setCreated).catch((cause: unknown) => {
                setError(cause instanceof Error ? cause.message : t("mobileAccess.pairFailed"));
              });
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
