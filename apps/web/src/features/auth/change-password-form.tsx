import { useState, type FormEvent } from "react";
import type { AuthContext } from "@redroid/shared";
import { useTranslation } from "react-i18next";

import { changePassword, PlatformApiError } from "../../api.js";
import { Button } from "../../components/ui/button.js";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../components/ui/card.js";
import { PasswordInput } from "../../components/password-input.js";
import { Label } from "../../components/ui/label.js";

export function ChangePasswordForm({
  context,
  onChanged,
}: {
  context: AuthContext;
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPending(true);
    setError(null);
    try {
      await changePassword(
        {
          currentPassword: String(form.get("currentPassword") ?? ""),
          newPassword: String(form.get("newPassword") ?? ""),
        },
        context.csrfToken,
      );
      onChanged();
    } catch (cause) {
      setError(
        cause instanceof PlatformApiError ? cause.message : t("account.failed"),
      );
    } finally {
      setPending(false);
    }
  };
  return (
    <main
      id="content"
      className="flex flex-1 px-4 py-6 @7xl/content:mx-auto @7xl/content:w-full @7xl/content:max-w-7xl"
    >
      <Card className="h-fit w-full max-w-xl">
        <CardHeader>
          <CardTitle>
            {context.session.passwordChangeRequired
              ? t("account.changeTemporary")
              : t("account.changePassword")}
          </CardTitle>
          <CardDescription>{t("account.passwordHint")}</CardDescription>
        </CardHeader>
        <CardContent>
          <form className="space-y-4" onSubmit={submit}>
            <div className="space-y-2">
              <Label htmlFor="currentPassword">{t("account.current")}</Label>
              <PasswordInput
                id="currentPassword"
                name="currentPassword"
                autoComplete="current-password"
                minLength={8}
                maxLength={256}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="newPassword">{t("account.next")}</Label>
              <PasswordInput
                id="newPassword"
                name="newPassword"
                autoComplete="new-password"
                minLength={8}
                maxLength={256}
                required
              />
            </div>
            {error ? (
              <p
                className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive"
                role="alert"
              >
                {error}
              </p>
            ) : null}
            <Button type="submit" disabled={pending}>
              {pending ? t("account.submitting") : t("account.changePassword")}
            </Button>
          </form>
        </CardContent>
      </Card>
    </main>
  );
}
