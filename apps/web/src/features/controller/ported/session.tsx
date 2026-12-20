import { createContext, type ReactNode, useContext } from "react";

export interface ControllerPlatformSession {
  csrfToken: string;
  permissions: ReadonlySet<string>;
}

const SessionContext = createContext<ControllerPlatformSession | null>(null);

export function ControllerSessionProvider({
  csrfToken,
  permissions,
  children,
}: {
  csrfToken: string;
  permissions: readonly string[];
  children: ReactNode;
}) {
  return (
    <SessionContext.Provider
      value={{ csrfToken, permissions: new Set(permissions) }}
    >
      {children}
    </SessionContext.Provider>
  );
}

export function usePermission(permission: string): boolean {
  return useSession().permissions.has(permission);
}

export function useSession(): ControllerPlatformSession {
  const session = useContext(SessionContext);
  if (!session) throw new Error("Controller platform session is unavailable.");
  return session;
}
