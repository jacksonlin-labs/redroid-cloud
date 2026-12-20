import { DotsHorizontalIcon } from "@radix-ui/react-icons";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { useTranslation } from "react-i18next";

export type RowAction = {
  label: string;
  onClick: () => void;
  icon?: React.ReactNode;
  destructive?: boolean;
  disabled?: boolean;
  separatorBefore?: boolean;
};

type RowActionsProps = {
  actions: RowAction[];
  className?: string;
};

export function RowActions({ actions, className }: RowActionsProps) {
  const { t } = useTranslation();
  if (actions.length === 0) return null;

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          className={cn(
            "flex h-8 w-8 p-0 data-[state=open]:bg-muted",
            className,
          )}
        >
          <DotsHorizontalIcon className="h-4 w-4" />
          <span className="sr-only">{t("common.openActions")}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        {actions.map((action) => {
          const item = (
            <DropdownMenuItem
              key={action.label}
              disabled={action.disabled}
              onClick={action.onClick}
              className={cn(
                action.destructive && "text-destructive focus:text-destructive",
              )}
            >
              <span className="flex-1">{action.label}</span>
              {action.icon}
            </DropdownMenuItem>
          );

          return (
            <div key={action.label}>
              {action.separatorBefore ? <DropdownMenuSeparator /> : null}
              {item}
            </div>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
