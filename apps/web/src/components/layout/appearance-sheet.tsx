import type { ReactNode } from "react";
import { Check, Palette, RotateCcw } from "lucide-react";
import { useTranslation } from "react-i18next";

import {
  useAppearance,
  type Direction,
  type LayoutMode,
  type SidebarVariant,
  type ThemeMode,
  type ThemePreset,
} from "@/components/appearance-provider";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

function SectionTitle({
  children,
  changed,
  onReset,
}: {
  children: ReactNode;
  changed?: boolean;
  onReset?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-muted-foreground">
      <span>{children}</span>
      {changed && onReset ? (
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-6"
          onClick={onReset}
          aria-label={t("shell.resetSection")}
        >
          <RotateCcw className="size-3.5" />
        </Button>
      ) : null}
    </div>
  );
}

function OptionCard({
  label,
  selected,
  onClick,
  preview,
}: {
  label: string;
  selected: boolean;
  onClick: () => void;
  preview: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-label={label}
      onClick={onClick}
      className="group min-w-0 rounded-md text-center outline-none"
    >
      <span
        className={cn(
          "relative block h-18 overflow-visible rounded-md border bg-background p-1 transition-colors",
          "group-hover:border-primary/60 group-focus-visible:ring-2 group-focus-visible:ring-ring group-focus-visible:ring-offset-2",
          selected && "border-primary ring-1 ring-primary",
        )}
      >
        {preview}
        {selected ? (
          <span className="absolute -end-2 -top-2 grid size-6 place-items-center rounded-full bg-primary text-primary-foreground">
            <Check className="size-4 stroke-[3]" />
          </span>
        ) : null}
      </span>
      <span className="mt-1.5 block truncate text-xs font-medium text-foreground">
        {label}
      </span>
    </button>
  );
}

function MiniDashboard({ dark = false }: { dark?: boolean }) {
  return (
    <span
      className={cn(
        "flex size-full overflow-hidden rounded-[4px]",
        dark ? "bg-slate-950" : "bg-slate-100",
      )}
    >
      <span
        className={cn(
          "flex w-[28%] flex-col gap-1 p-1.5",
          dark ? "bg-slate-900" : "bg-slate-200",
        )}
      >
        <span
          className={cn(
            "size-2 rounded-full",
            dark ? "bg-blue-400/60" : "bg-white",
          )}
        />
        <span
          className={cn(
            "h-1 w-full rounded",
            dark ? "bg-blue-400/50" : "bg-white",
          )}
        />
        <span
          className={cn(
            "h-1 w-3/4 rounded",
            dark ? "bg-blue-400/40" : "bg-white",
          )}
        />
        <span
          className={cn(
            "h-1 w-4/5 rounded",
            dark ? "bg-blue-400/30" : "bg-white",
          )}
        />
      </span>
      <span className="flex flex-1 flex-col justify-between p-2">
        <span className="flex items-end gap-1">
          {[35, 65, 45, 80].map((height) => (
            <span
              key={height}
              className={cn(
                "w-1.5",
                dark ? "bg-blue-500/60" : "bg-slate-400/70",
              )}
              style={{ height: `${height / 3}px` }}
            />
          ))}
        </span>
        <span
          className={cn("h-6 rounded-sm", dark ? "bg-slate-800" : "bg-white")}
        />
      </span>
    </span>
  );
}

function ThemePreview({ mode }: { mode: ThemeMode }) {
  if (mode === "system") {
    return (
      <span className="grid size-full grid-cols-2 overflow-hidden rounded-[4px]">
        <span className="overflow-hidden">
          <MiniDashboard />
        </span>
        <span className="overflow-hidden">
          <MiniDashboard dark />
        </span>
      </span>
    );
  }
  return <MiniDashboard dark={mode === "dark"} />;
}

function ColorPreview({ preset }: { preset: ThemePreset }) {
  return (
    <span className="grid size-full place-items-center rounded-[4px] bg-muted/30">
      <span
        className="size-8 rounded-full"
        style={{
          background:
            preset === "brand"
              ? "oklch(0.55 0.2 255)"
              : "oklch(0.208 0.042 265.755)",
        }}
      />
    </span>
  );
}

function SidebarPreview({ variant }: { variant: SidebarVariant }) {
  return (
    <span className="flex size-full gap-1 rounded-[4px] bg-slate-100 p-1.5">
      <span
        className={cn(
          "flex w-[28%] flex-col gap-1 p-1",
          variant === "floating" && "rounded-sm bg-slate-400",
          variant === "inset" && "rounded-sm bg-primary/15",
          variant === "sidebar" && "-m-1.5 me-0 p-2",
        )}
      >
        <span className="size-2 rounded-full bg-primary/70" />
        <span className="h-1 w-full rounded bg-primary/50" />
        <span className="h-1 w-3/4 rounded bg-primary/40" />
      </span>
      <span
        className={cn(
          "flex-1 rounded-sm bg-slate-200",
          variant === "inset" && "bg-primary/10",
          variant === "sidebar" && "rounded-none bg-slate-200",
        )}
      />
    </span>
  );
}

function LayoutPreview({ mode }: { mode: LayoutMode }) {
  const sidebarWidth =
    mode === "default" ? "28%" : mode === "compact" ? "8%" : "0%";
  return (
    <span className="flex size-full gap-1 rounded-[4px] bg-slate-100 p-1.5">
      <span
        className="flex shrink-0 flex-col gap-1 overflow-hidden rounded-sm bg-slate-400 p-1"
        style={{ width: sidebarWidth }}
      >
        <span className="size-1.5 rounded-full bg-white" />
        <span className="h-1 w-full rounded bg-white/80" />
        <span className="h-1 w-2/3 rounded bg-white/70" />
      </span>
      <span className="flex flex-1 flex-col gap-1.5">
        <span className="h-1.5 w-full rounded bg-slate-400" />
        <span className="h-1 w-1/2 rounded bg-slate-400/70" />
        <span className="flex flex-1 gap-1">
          <span className="flex-1 rounded-sm bg-slate-300" />
          <span className="w-1/3 rounded-sm bg-primary/25" />
        </span>
      </span>
    </span>
  );
}

function DirectionPreview({ direction }: { direction: Direction }) {
  return (
    <span
      className={cn(
        "flex size-full gap-1.5 rounded-[4px] bg-slate-100 p-1.5",
        direction === "rtl" && "flex-row-reverse",
      )}
    >
      <span className="flex w-[28%] flex-col gap-1 p-1">
        <span className="size-2 rounded-full bg-primary/70" />
        <span className="h-1 w-full rounded bg-primary/50" />
        <span className="h-1 w-3/4 rounded bg-primary/40" />
      </span>
      <span className="flex flex-1 flex-col gap-1.5 rounded-sm bg-primary/10 p-2">
        <span className="h-1 w-1/2 rounded bg-primary/40" />
        <span className="h-3 rounded-sm bg-primary/25" />
        <span className="h-1 w-3/4 rounded bg-primary/35" />
      </span>
    </span>
  );
}

export function AppearanceSheet() {
  const { t, i18n } = useTranslation();
  const {
    theme,
    setTheme,
    preset,
    setPreset,
    sidebarVariant,
    setSidebarVariant,
    layout,
    setLayout,
    direction,
    setDirection,
    reset,
  } = useAppearance();
  const language = i18n.language.startsWith("en") ? "en" : "zh-CN";
  const resetAll = () => {
    reset();
    void i18n.changeLanguage("zh-CN");
  };

  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button
          size="icon"
          variant="ghost"
          className="rounded-full"
          aria-label={t("shell.appearanceTitle")}
        >
          <Palette />
        </Button>
      </SheetTrigger>
      <SheetContent className="w-full sm:max-w-sm">
        <SheetHeader className="pb-0 text-start">
          <SheetTitle>{t("shell.appearanceTitle")}</SheetTitle>
          <SheetDescription>
            {t("shell.appearanceDescription")}
          </SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-4 pb-4">
          <section>
            <SectionTitle
              changed={theme !== "system"}
              onReset={() => setTheme("system")}
            >
              {t("common.theme")}
            </SectionTitle>
            <div className="grid grid-cols-3 gap-3">
              {(["system", "light", "dark"] as const).map((value) => (
                <OptionCard
                  key={value}
                  label={
                    value === "system"
                      ? t("common.systemTheme")
                      : value === "light"
                        ? t("common.light")
                        : t("common.dark")
                  }
                  selected={theme === value}
                  onClick={() => setTheme(value)}
                  preview={<ThemePreview mode={value} />}
                />
              ))}
            </div>
          </section>

          <section>
            <SectionTitle
              changed={preset !== "default"}
              onReset={() => setPreset("default")}
            >
              {t("shell.color")}
            </SectionTitle>
            <div className="grid grid-cols-2 gap-3">
              {(["default", "brand"] as const).map((value) => (
                <OptionCard
                  key={value}
                  label={
                    value === "default"
                      ? t("shell.defaultColor")
                      : t("shell.brandColor")
                  }
                  selected={preset === value}
                  onClick={() => setPreset(value)}
                  preview={<ColorPreview preset={value} />}
                />
              ))}
            </div>
          </section>

          <section>
            <SectionTitle
              changed={language !== "zh-CN"}
              onReset={() => void i18n.changeLanguage("zh-CN")}
            >
              {t("common.language")}
            </SectionTitle>
            <div className="grid grid-cols-2 gap-3">
              <OptionCard
                label={t("common.chinese")}
                selected={language === "zh-CN"}
                onClick={() => void i18n.changeLanguage("zh-CN")}
                preview={
                  <span className="grid size-full place-items-center text-base font-semibold">
                    中文
                  </span>
                }
              />
              <OptionCard
                label={t("common.english")}
                selected={language === "en"}
                onClick={() => void i18n.changeLanguage("en")}
                preview={
                  <span className="grid size-full place-items-center text-base font-semibold">
                    English
                  </span>
                }
              />
            </div>
          </section>

          <section className="max-md:hidden">
            <SectionTitle
              changed={sidebarVariant !== "inset"}
              onReset={() => setSidebarVariant("inset")}
            >
              {t("shell.sidebar")}
            </SectionTitle>
            <div className="grid grid-cols-3 gap-3">
              {(["inset", "floating", "sidebar"] as const).map((value) => (
                <OptionCard
                  key={value}
                  label={t(`shell.sidebar_${value}`)}
                  selected={sidebarVariant === value}
                  onClick={() => setSidebarVariant(value)}
                  preview={<SidebarPreview variant={value} />}
                />
              ))}
            </div>
          </section>

          <section className="max-md:hidden">
            <SectionTitle
              changed={layout !== "default"}
              onReset={() => setLayout("default")}
            >
              {t("shell.layout")}
            </SectionTitle>
            <div className="grid grid-cols-3 gap-3">
              {(["default", "compact", "full"] as const).map((value) => (
                <OptionCard
                  key={value}
                  label={t(`shell.layout_${value}`)}
                  selected={layout === value}
                  onClick={() => setLayout(value)}
                  preview={<LayoutPreview mode={value} />}
                />
              ))}
            </div>
          </section>

          <section>
            <SectionTitle
              changed={direction !== "ltr"}
              onReset={() => setDirection("ltr")}
            >
              {t("shell.direction")}
            </SectionTitle>
            <div className="grid grid-cols-2 gap-3">
              {(["ltr", "rtl"] as const).map((value) => (
                <OptionCard
                  key={value}
                  label={t(`shell.direction_${value}`)}
                  selected={direction === value}
                  onClick={() => setDirection(value)}
                  preview={<DirectionPreview direction={value} />}
                />
              ))}
            </div>
          </section>
        </div>
        <SheetFooter className="border-t">
          <Button type="button" variant="outline" onClick={resetAll}>
            <RotateCcw />
            {t("shell.resetAppearance")}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
