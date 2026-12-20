import type {
  NavigationItem,
  PermissionCode,
  Profile,
  Session,
} from "@redroid/shared";

export type UserStatus = "active" | "disabled" | "locked" | "deleted";

export interface AuthUser {
  id: string;
  username: string;
  email: string;
  nickname: string | null;
  passwordHash: string;
  status: UserStatus;
  authzVersion: number;
  passwordChangeRequired: boolean;
  roles: string[];
  permissions: PermissionCode[];
}

export interface StoredSession {
  id: string;
  tokenHash: string;
  csrfSecretHash: string;
  /**
   * Permission subset this session may use, or null for an interactive login.
   * A session minted from an API token is capped at that token's scopes, so
   * the scope on the token means something after the exchange.
   */
  scopes: string[] | null;
  userId: string;
  authzVersion: number;
  recentAuthenticationAt: Date;
  createdAt: Date;
  lastSeenAt: Date;
  idleExpiresAt: Date;
  absoluteExpiresAt: Date;
  revokedAt: Date | null;
  revokeReason: string | null;
}

export interface RequestEvidence {
  requestId: string;
  correlationId: string;
  ipHash: string | null;
  userAgentSummary: string | null;
}

export interface AuthenticatedActor {
  user: AuthUser;
  storedSession: StoredSession;
  session: Session;
  profile: Profile;
  navigation: NavigationItem[];
  /** Set for mobile token sessions; see authContextSchema. */
  mobileScopesMissing?: string[];
}
