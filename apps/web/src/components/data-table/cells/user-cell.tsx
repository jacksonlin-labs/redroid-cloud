import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";

type UserCellProps = {
  name: string;
  email?: string | null;
  avatarUrl?: string | null;
  className?: string;
};

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

export function UserCell({ name, email, avatarUrl, className }: UserCellProps) {
  return (
    <div className={cn("flex items-center gap-2", className)}>
      <Avatar className="size-8">
        {avatarUrl ? <AvatarImage src={avatarUrl} alt={name} /> : null}
        <AvatarFallback className="text-xs">
          {initials(name) || "?"}
        </AvatarFallback>
      </Avatar>
      <div className="min-w-0">
        <p className="truncate text-sm font-medium leading-none">{name}</p>
        {email ? (
          <p className="mt-1 truncate text-xs text-muted-foreground">{email}</p>
        ) : null}
      </div>
    </div>
  );
}
