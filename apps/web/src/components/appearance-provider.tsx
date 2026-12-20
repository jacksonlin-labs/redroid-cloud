import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

export type ThemeMode = "light" | "dark" | "system";
export type ThemePreset = "default" | "brand";
export type SidebarVariant = "inset" | "floating" | "sidebar";
export type LayoutMode = "default" | "compact" | "full";
export type Direction = "ltr" | "rtl";

type AppearanceContextValue = {
  theme: ThemeMode;
  setTheme: (theme: ThemeMode) => void;
  preset: ThemePreset;
  setPreset: (preset: ThemePreset) => void;
  sidebarVariant: SidebarVariant;
  setSidebarVariant: (variant: SidebarVariant) => void;
  layout: LayoutMode;
  setLayout: (layout: LayoutMode) => void;
  direction: Direction;
  setDirection: (direction: Direction) => void;
  reset: () => void;
};

const THEME_KEY = "redroid-theme";
const PRESET_KEY = "redroid-theme-preset";
const SIDEBAR_KEY = "redroid-sidebar-variant";
const LAYOUT_KEY = "redroid-layout";
const DIRECTION_KEY = "redroid-direction";
const AppearanceContext = createContext<AppearanceContextValue | null>(null);

const readTheme = (): ThemeMode => {
  const saved = window.localStorage.getItem(THEME_KEY);
  return saved === "light" || saved === "dark" || saved === "system"
    ? saved
    : "system";
};

const readPreset = (): ThemePreset =>
  window.localStorage.getItem(PRESET_KEY) === "brand" ? "brand" : "default";

const readSidebarVariant = (): SidebarVariant => {
  const saved = window.localStorage.getItem(SIDEBAR_KEY);
  return saved === "floating" || saved === "sidebar" ? saved : "inset";
};

const readLayout = (): LayoutMode => {
  const saved = window.localStorage.getItem(LAYOUT_KEY);
  return saved === "compact" || saved === "full" ? saved : "default";
};

const readDirection = (): Direction =>
  window.localStorage.getItem(DIRECTION_KEY) === "rtl" ? "rtl" : "ltr";

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<ThemeMode>(readTheme);
  const [preset, setPresetState] = useState<ThemePreset>(readPreset);
  const [sidebarVariant, setSidebarVariantState] =
    useState<SidebarVariant>(readSidebarVariant);
  const [layout, setLayoutState] = useState<LayoutMode>(readLayout);
  const [direction, setDirectionState] = useState<Direction>(readDirection);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const dark = theme === "dark" || (theme === "system" && media.matches);
      document.documentElement.classList.toggle("dark", dark);
      document.documentElement.style.colorScheme = dark ? "dark" : "light";
    };
    apply();
    if (theme === "system") media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme]);

  useEffect(() => {
    if (preset === "brand") document.documentElement.dataset.theme = "brand";
    else delete document.documentElement.dataset.theme;
  }, [preset]);

  useEffect(() => {
    document.documentElement.dir = direction;
    document.documentElement.dataset.direction = direction;
  }, [direction]);

  useEffect(() => {
    document.documentElement.dataset.layout = layout;
    document.documentElement.dataset.sidebar = sidebarVariant;
  }, [layout, sidebarVariant]);

  const value = useMemo<AppearanceContextValue>(
    () => ({
      theme,
      setTheme: (next) => {
        window.localStorage.setItem(THEME_KEY, next);
        setThemeState(next);
      },
      preset,
      setPreset: (next) => {
        window.localStorage.setItem(PRESET_KEY, next);
        setPresetState(next);
      },
      sidebarVariant,
      setSidebarVariant: (next) => {
        window.localStorage.setItem(SIDEBAR_KEY, next);
        setSidebarVariantState(next);
      },
      layout,
      setLayout: (next) => {
        window.localStorage.setItem(LAYOUT_KEY, next);
        setLayoutState(next);
      },
      direction,
      setDirection: (next) => {
        window.localStorage.setItem(DIRECTION_KEY, next);
        setDirectionState(next);
      },
      reset: () => {
        window.localStorage.removeItem(THEME_KEY);
        window.localStorage.removeItem(PRESET_KEY);
        window.localStorage.removeItem(SIDEBAR_KEY);
        window.localStorage.removeItem(LAYOUT_KEY);
        window.localStorage.removeItem(DIRECTION_KEY);
        setThemeState("system");
        setPresetState("default");
        setSidebarVariantState("inset");
        setLayoutState("default");
        setDirectionState("ltr");
      },
    }),
    [direction, layout, preset, sidebarVariant, theme],
  );

  return (
    <AppearanceContext.Provider value={value}>
      {children}
    </AppearanceContext.Provider>
  );
}

export function useAppearance() {
  const context = useContext(AppearanceContext);
  if (!context)
    throw new Error("useAppearance must be used within AppearanceProvider");
  return context;
}
