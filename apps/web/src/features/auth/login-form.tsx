import { useState, type FormEvent } from "react";
import type { AuthContext } from "@redroid/shared";
import { Loader2, LogIn } from "lucide-react";
import { useTranslation } from "react-i18next";

import { login, PlatformApiError } from "../../api.js";
import { Logo } from "../../assets/logo.js";
import { Button } from "../../components/ui/button.js";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../components/ui/card.js";
import { Input } from "../../components/ui/input.js";
import { Label } from "../../components/ui/label.js";
import { PasswordInput } from "../../components/password-input.js";

// Structure adapted from shadcn-admin v1.0.1 user-auth-form.tsx at commit
// 5cd6e38d7f467b18e7862475a7227ba426aa2824. JWT/Zustand, self-service account
// creation, password recovery, OTP, sample credentials and themed copy were removed.
export function LoginForm({
  onAuthenticated,
}: {
  onAuthenticated: (context: AuthContext) => void;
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
      onAuthenticated(
        await login({
          account: String(form.get("account") ?? ""),
          password: String(form.get("password") ?? ""),
        }),
      );
    } catch (cause) {
      setError(
        cause instanceof PlatformApiError ? cause.message : t("auth.failed"),
      );
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="container grid h-svh max-w-none items-center justify-center">
      <div className="mx-auto flex w-full flex-col justify-center space-y-2 py-8 sm:p-8">
        <div className="mb-4 flex items-center justify-center">
          <Logo className="me-2" />
          <h1 id="product-title" className="text-xl font-medium">
            {t("app.name")}
          </h1>
        </div>
        <Card className="w-[calc(100vw-2rem)] max-w-sm gap-4">
          <CardHeader>
            <CardTitle id="login-title" className="text-lg tracking-tight">
              {t("auth.title")}
            </CardTitle>
            <CardDescription>{t("auth.description")}</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={submit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="account">{t("auth.account")}</Label>
                <Input
                  id="account"
                  name="account"
                  placeholder={t("auth.accountPlaceholder")}
                  autoComplete="username"
                  required
                  maxLength={255}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="password">{t("auth.password")}</Label>
                <PasswordInput
                  id="password"
                  name="password"
                  placeholder="********"
                  autoComplete="current-password"
                  required
                  minLength={8}
                  maxLength={256}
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
              <Button className="mt-2 w-full" type="submit" disabled={pending}>
                {pending ? <Loader2 className="animate-spin" /> : <LogIn />}
                {pending ? t("auth.submitting") : t("auth.submit")}
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
