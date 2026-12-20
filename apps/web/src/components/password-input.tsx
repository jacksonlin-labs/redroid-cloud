import * as React from "react";
import { Eye, EyeOff } from "lucide-react";

import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

type PasswordInputProps = Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  "type"
>;

// Frozen shadcn-admin password input; authentication transport remains Platform-owned.
export function PasswordInput({
  className,
  disabled,
  ...props
}: PasswordInputProps) {
  const { t } = useTranslation();
  const [showPassword, setShowPassword] = React.useState(false);
  return (
    <div className={cn("relative rounded-md", className)}>
      <input
        type={showPassword ? "text" : "password"}
        className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 pe-9 text-sm shadow-xs transition-colors placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden disabled:cursor-not-allowed disabled:opacity-50"
        disabled={disabled}
        {...props}
      />
      <Button
        type="button"
        size="icon"
        variant="ghost"
        disabled={disabled}
        className="absolute inset-e-1 top-1/2 h-6 w-6 -translate-y-1/2 rounded-md text-muted-foreground"
        onClick={() => setShowPassword((current) => !current)}
      >
        {showPassword ? <Eye size={18} /> : <EyeOff size={18} />}
        <span className="sr-only">
          {showPassword ? t("common.hidePassword") : t("common.showPassword")}
        </span>
      </Button>
    </div>
  );
}
