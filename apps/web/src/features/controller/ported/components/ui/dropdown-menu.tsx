import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { cn } from "@/features/controller/ported/lib/utils";

const DropdownContext = createContext<{
  open: boolean;
  setOpen: (open: boolean) => void;
} | null>(null);

export function DropdownMenu({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <DropdownContext.Provider value={{ open, setOpen }}>
      {children}
    </DropdownContext.Provider>
  );
}

export function DropdownMenuTrigger({
  children,
  className,
  ...props
}: HTMLAttributes<HTMLButtonElement>) {
  const context = useContext(DropdownContext);
  return (
    <button
      type="button"
      aria-haspopup="menu"
      aria-expanded={context?.open ?? false}
      className={className}
      onClick={() => context?.setOpen(!context.open)}
      {...props}
    >
      {children}
    </button>
  );
}

export function DropdownMenuContent({
  className,
  align = "end",
  children,
  ...props
}: HTMLAttributes<HTMLDivElement> & { align?: "start" | "end" }) {
  const context = useContext(DropdownContext);
  const contentRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!context?.open) return;
    const close = (event: MouseEvent) => {
      if (!contentRef.current?.parentElement?.contains(event.target as Node))
        context.setOpen(false);
    };
    const escape = (event: KeyboardEvent) =>
      event.key === "Escape" && context.setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [context]);
  if (!context?.open) return null;
  return (
    <div
      ref={contentRef}
      role="menu"
      className={cn(
        "absolute top-full z-dropdown mt-2 min-w-48 rounded-md border border-border bg-popover p-1 text-popover-foreground",
        align === "end" ? "right-0" : "left-0",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

export function DropdownMenuItem({
  className,
  onClick,
  ...props
}: HTMLAttributes<HTMLButtonElement>) {
  const context = useContext(DropdownContext);
  return (
    <button
      type="button"
      role="menuitem"
      className={cn(
        "flex w-full items-center rounded-sm px-3 py-2 text-left text-sm transition-colors hover:bg-secondary focus-visible:bg-secondary focus-visible:outline-none",
        className,
      )}
      onClick={(event) => {
        onClick?.(event);
        context?.setOpen(false);
      }}
      {...props}
    />
  );
}

export function DropdownMenuSeparator({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      role="separator"
      className={cn("my-1 h-px bg-border", className)}
      {...props}
    />
  );
}
