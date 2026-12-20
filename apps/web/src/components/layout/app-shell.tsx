import {
  useEffect,
  useMemo,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import {
  PERMISSIONS,
  type AuthContext,
  type NavigationItem,
} from "@redroid/shared";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  Check,
  ChevronRight,
  ChevronsUpDown,
  Command,
  FileClock,
  Gauge,
  KeyRound,
  KeySquare,
  Languages,
  LogOut,
  MenuSquare,
  Moon,
  SearchIcon,
  Settings,
  ShieldCheck,
  Sun,
  UserRound,
  UsersRound,
  Smartphone,
  Layers3,
  CalendarClock,
  Radio,
} from "lucide-react";

import { createMobilePairing, readMobilePairing } from "../../api.js";
import { PairingDialog } from "../../features/mobile-access/pair-dialog.js";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  useAppearance,
  type LayoutMode,
  type SidebarVariant,
} from "@/components/appearance-provider";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Separator } from "@/components/ui/separator";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { getDisplayNameInitials } from "@/lib/utils";
import { AppearanceSheet } from "./appearance-sheet";
import { projectNavigation } from "./navigation-projection";

const icons: Record<string, ComponentType<{ className?: string }>> = {
  dashboard: Gauge,
  users: UsersRound,
  user: UsersRound,
  roles: ShieldCheck,
  role: ShieldCheck,
  menus: MenuSquare,
  menu: MenuSquare,
  audit: FileClock,
  login: UserRound,
  smartphone: Smartphone,
  license: ShieldCheck,
  layers: Layers3,
  calendar: CalendarClock,
  radio: Radio,
  key: KeyRound,
};

const itemLabel = (item: NavigationItem, t: TFunction) =>
  t(item.nameKey, { defaultValue: item.nameKey });

function iconFor(item: NavigationItem) {
  const source = `${item.icon ?? ""} ${item.nameKey}`.toLowerCase();
  const match = Object.keys(icons).find((key) => source.includes(key));
  return match ? icons[match]! : MenuSquare;
}

function itemIsActive(item: NavigationItem, includeChildren = false): boolean {
  const path = window.location.pathname;
  if (item.path === "/") return path === "/";
  if (
    item.path === path ||
    (item.activeMatch && path.startsWith(item.activeMatch))
  )
    return true;
  return includeChildren && item.children.some((child) => itemIsActive(child));
}

function NavLink({ item }: { item: NavigationItem }) {
  const { setOpenMobile } = useSidebar();
  const { t } = useTranslation();
  const Icon = iconFor(item);
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        asChild
        isActive={itemIsActive(item)}
        tooltip={itemLabel(item, t)}
      >
        <a href={item.path ?? "#"} onClick={() => setOpenMobile(false)}>
          <Icon />
          <span>{itemLabel(item, t)}</span>
        </a>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

function NavCollapsible({ item }: { item: NavigationItem }) {
  const { state, isMobile, setOpenMobile } = useSidebar();
  const { t } = useTranslation();
  const Icon = iconFor(item);
  const isFixedOpen = ["nav.deviceUse", "nav.resourceManagement"].includes(
    item.nameKey,
  );

  if (state === "collapsed" && !isMobile) {
    return (
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton
              tooltip={itemLabel(item, t)}
              isActive={itemIsActive(item, true)}
            >
              <Icon />
              <span>{itemLabel(item, t)}</span>
              <ChevronRight className="ms-auto" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="right" align="start" sideOffset={4}>
            <DropdownMenuLabel>{itemLabel(item, t)}</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {item.children.map((child) => {
              const ChildIcon = iconFor(child);
              return (
                <DropdownMenuItem key={child.id} asChild>
                  <a href={child.path ?? "#"}>
                    <ChildIcon />
                    {itemLabel(child, t)}
                  </a>
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    );
  }

  if (isFixedOpen) {
    return (
      <SidebarMenuItem>
        <SidebarMenuButton asChild tooltip={itemLabel(item, t)}>
          <div>
            <Icon />
            <span>{itemLabel(item, t)}</span>
          </div>
        </SidebarMenuButton>
        <SidebarMenuSub>
          {item.children.map((child) => {
            const ChildIcon = iconFor(child);
            return (
              <SidebarMenuSubItem key={child.id}>
                <SidebarMenuSubButton asChild isActive={itemIsActive(child)}>
                  <a
                    href={child.path ?? "#"}
                    onClick={() => setOpenMobile(false)}
                  >
                    <ChildIcon />
                    <span>{itemLabel(child, t)}</span>
                  </a>
                </SidebarMenuSubButton>
              </SidebarMenuSubItem>
            );
          })}
        </SidebarMenuSub>
      </SidebarMenuItem>
    );
  }

  return (
    <Collapsible
      asChild
      defaultOpen={itemIsActive(item, true)}
      className="group/collapsible"
    >
      <SidebarMenuItem>
        <CollapsibleTrigger asChild>
          <SidebarMenuButton tooltip={itemLabel(item, t)}>
            <Icon />
            <span>{itemLabel(item, t)}</span>
            <ChevronRight className="ms-auto transition-transform duration-200 group-data-[state=open]/collapsible:rotate-90" />
          </SidebarMenuButton>
        </CollapsibleTrigger>
        <CollapsibleContent className="CollapsibleContent">
          <SidebarMenuSub>
            {item.children.map((child) => {
              const ChildIcon = iconFor(child);
              return (
                <SidebarMenuSubItem key={child.id}>
                  <SidebarMenuSubButton asChild isActive={itemIsActive(child)}>
                    <a
                      href={child.path ?? "#"}
                      onClick={() => setOpenMobile(false)}
                    >
                      <ChildIcon />
                      <span>{itemLabel(child, t)}</span>
                    </a>
                  </SidebarMenuSubButton>
                </SidebarMenuSubItem>
              );
            })}
          </SidebarMenuSub>
        </CollapsibleContent>
      </SidebarMenuItem>
    </Collapsible>
  );
}

function AppSidebar({
  context,
  onLogout,
  variant,
  layout,
}: {
  context: AuthContext;
  onLogout: () => Promise<void>;
  variant: SidebarVariant;
  layout: LayoutMode;
}) {
  const { t } = useTranslation();
  const displayName = context.profile.nickname ?? context.profile.username;
  const direct = context.navigation.filter((item) => item.type !== "group");
  const groups = context.navigation.filter((item) => item.type === "group");

  return (
    <Sidebar
      collapsible={layout === "full" ? "offcanvas" : "icon"}
      variant={variant}
    >
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild>
              <a href="/">
                <div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
                  <Command className="size-4" />
                </div>
                <div className="grid flex-1 text-start text-sm leading-tight">
                  <span className="truncate font-semibold">Redroid Cloud</span>
                  <span className="truncate text-xs">{t("app.subtitle")}</span>
                </div>
                <ChevronsUpDown className="ms-auto" />
              </a>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>{t("nav.general")}</SidebarGroupLabel>
          <SidebarMenu>
            {direct.map((item) => (
              <NavLink key={item.id} item={item} />
            ))}
            {groups.map((item) => (
              <NavCollapsible key={item.id} item={item} />
            ))}
          </SidebarMenu>
        </SidebarGroup>
        <SidebarGroup>
          <SidebarGroupLabel>{t("nav.other")}</SidebarGroupLabel>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                asChild
                isActive={window.location.pathname === "/account/password"}
                tooltip={t("nav.settings")}
              >
                <a href="/account/password">
                  <Settings />
                  <span>{t("nav.settings")}</span>
                </a>
              </SidebarMenuButton>
            </SidebarMenuItem>
            {context.profile.permissions.includes(
              PERMISSIONS.SYSTEM_API_TOKEN_LIST,
            ) ? (
              <SidebarMenuItem>
                <SidebarMenuButton
                  asChild
                  isActive={window.location.pathname === "/account/api-tokens"}
                  tooltip={t("nav.apiTokens")}
                >
                  <a href="/account/api-tokens">
                    <KeySquare />
                    <span>{t("nav.apiTokens")}</span>
                  </a>
                </SidebarMenuButton>
              </SidebarMenuItem>
            ) : null}
          </SidebarMenu>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <SidebarMenuButton
                  size="lg"
                  className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
                >
                  <Avatar className="h-8 w-8 rounded-lg">
                    <AvatarFallback className="rounded-lg">
                      {getDisplayNameInitials(displayName)}
                    </AvatarFallback>
                  </Avatar>
                  <div className="grid flex-1 text-start text-sm leading-tight">
                    <span className="truncate font-semibold">
                      {displayName}
                    </span>
                    <span className="truncate text-xs">
                      {context.profile.email}
                    </span>
                  </div>
                  <ChevronsUpDown className="ms-auto size-4" />
                </SidebarMenuButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg"
                side="right"
                align="end"
                sideOffset={4}
              >
                <DropdownMenuLabel>
                  {context.profile.username}
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                  <a href="/account/password">
                    <KeyRound />
                    {t("shell.changePassword")}
                  </a>
                </DropdownMenuItem>
                {context.profile.permissions.includes(
                  PERMISSIONS.SYSTEM_API_TOKEN_LIST,
                ) ? (
                  <DropdownMenuItem asChild>
                    <a href="/account/api-tokens">
                      <KeySquare />
                      {t("nav.apiTokens")}
                    </a>
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem
                  variant="destructive"
                  onClick={() => void onLogout()}
                >
                  <LogOut />
                  {t("shell.logout")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}

function HeaderTools({
  context,
  onLogout,
}: {
  context: AuthContext;
  onLogout: () => Promise<void>;
}) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [pairOpen, setPairOpen] = useState(false);
  const { theme, setTheme } = useAppearance();
  const { t, i18n } = useTranslation();
  const displayName = context.profile.nickname ?? context.profile.username;
  const navigation = useMemo(
    () =>
      context.navigation
        .flatMap((item) => [item, ...item.children])
        .filter((item) => item.path),
    [context.navigation],
  );

  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if (event.key === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setSearchOpen((open) => !open);
      }
    };
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, []);

  return (
    <>
      <Button
        variant="outline"
        className="group relative me-auto h-8 w-full flex-1 justify-start rounded-md bg-muted/25 text-sm font-normal text-muted-foreground shadow-none hover:bg-accent sm:w-40 sm:pe-12 md:flex-none lg:w-52 xl:w-64"
        onClick={() => setSearchOpen(true)}
        aria-keyshortcuts="Meta+K Control+K"
      >
        <SearchIcon className="absolute inset-s-1.5 top-1/2 size-4 -translate-y-1/2" />
        <span className="ms-4">{t("common.search")}</span>
        <kbd className="pointer-events-none absolute inset-e-[0.3rem] top-[0.3rem] hidden h-5 items-center gap-1 rounded border bg-muted px-1.5 font-mono text-[10px] font-medium sm:flex">
          <span className="text-xs">⌘</span>K
        </kbd>
      </Button>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="scale-95 rounded-full"
            aria-label={t("common.language")}
          >
            <Languages className="size-[1.2rem]" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => void i18n.changeLanguage("zh-CN")}>
            <Check
              className={`size-4 ${i18n.language.startsWith("zh") ? "" : "invisible"}`}
            />
            {t("common.chinese")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => void i18n.changeLanguage("en")}>
            <Check
              className={`size-4 ${i18n.language.startsWith("en") ? "" : "invisible"}`}
            />
            {t("common.english")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="relative scale-95 rounded-full"
            aria-label={t("common.theme")}
          >
            <Sun className="size-[1.2rem] dark:hidden" />
            <Moon className="hidden size-[1.2rem] dark:block" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {(["light", "dark", "system"] as const).map((value) => (
            <DropdownMenuItem key={value} onClick={() => setTheme(value)}>
              {value === "light"
                ? t("common.light")
                : value === "dark"
                  ? t("common.dark")
                  : t("common.systemTheme")}
              <Check
                className={`ms-auto size-4 ${theme === value ? "" : "invisible"}`}
              />
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <AppearanceSheet />
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            className="relative h-8 w-8 rounded-full"
            aria-label={t("shell.accountMenu")}
          >
            <Avatar className="h-8 w-8">
              <AvatarFallback>
                {getDisplayNameInitials(displayName)}
              </AvatarFallback>
            </Avatar>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-56" align="end" forceMount>
          <DropdownMenuLabel className="font-normal">
            <div className="flex flex-col gap-1.5">
              <p className="text-sm leading-none font-medium">{displayName}</p>
              <p className="text-xs leading-none text-muted-foreground">
                {context.profile.email}
              </p>
            </div>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem asChild>
              <a href="/account/password">{t("shell.accountSettings")}</a>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setPairOpen(true)}>
              {t("shell.useOnPhone")}
            </DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onClick={() => void onLogout()}
          >
            {t("shell.logout")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <PairingDialog
        open={pairOpen}
        onOpenChange={setPairOpen}
        createPairing={() => createMobilePairing(context.csrfToken)}
        readStatus={readMobilePairing}
      />
      <CommandDialog
        open={searchOpen}
        onOpenChange={setSearchOpen}
        title={t("shell.command")}
        description={t("shell.searchPages")}
      >
        <CommandInput placeholder={t("shell.searchPages")} />
        <CommandList>
          <CommandEmpty>{t("shell.noMatches")}</CommandEmpty>
          <CommandGroup heading={t("shell.navigation")}>
            {navigation.map((item) => {
              const Icon = iconFor(item);
              return (
                <CommandItem
                  key={item.id}
                  value={itemLabel(item, t)}
                  onSelect={() => window.location.assign(item.path!)}
                >
                  <Icon />
                  {itemLabel(item, t)}
                </CommandItem>
              );
            })}
          </CommandGroup>
        </CommandList>
      </CommandDialog>
    </>
  );
}

export function AppShell({
  context,
  onLogout,
  children,
}: {
  context: AuthContext;
  onLogout: () => Promise<void>;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { layout, setLayout, sidebarVariant } = useAppearance();
  const projectedContext = useMemo(
    () => ({
      ...context,
      navigation: projectNavigation(context.navigation),
    }),
    [context],
  );
  return (
    <SidebarProvider
      open={layout === "default"}
      onOpenChange={(open) =>
        setLayout(open ? "default" : layout === "full" ? "full" : "compact")
      }
    >
      <a
        className="fixed inset-s-44 z-[999] -translate-y-52 bg-primary px-4 py-2 text-sm font-medium whitespace-nowrap text-primary-foreground shadow-sm transition focus:translate-y-3"
        href="#content"
      >
        {t("shell.skip")}
      </a>
      <AppSidebar
        context={projectedContext}
        onLogout={onLogout}
        variant={sidebarVariant}
        layout={layout}
      />
      <SidebarInset className="@container/content">
        <header className="sticky top-0 z-50 h-16 peer/header">
          <div className="relative flex h-full items-center gap-3 p-4 sm:gap-4 after:absolute after:inset-0 after:-z-10 after:bg-background/85 after:backdrop-blur-lg">
            <SidebarTrigger variant="outline" className="max-md:scale-125" />
            <Separator orientation="vertical" className="h-6" />
            <HeaderTools context={projectedContext} onLogout={onLogout} />
          </div>
        </header>
        {children}
      </SidebarInset>
    </SidebarProvider>
  );
}
