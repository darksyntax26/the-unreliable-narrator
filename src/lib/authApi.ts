import type {
  AuthProvidersResponse,
  GuestMigrationState,
  PublicAccount,
  PublicPlayerProfile,
} from '../types/game';
import { requestJson } from './api';

export interface AuthMeResponse {
  authenticated: true;
  account: PublicAccount;
  profile: PublicPlayerProfile;
}

export interface AuthSessionResponse {
  account: PublicAccount;
  profile: PublicPlayerProfile;
  migration: GuestMigrationState;
}

export interface RegisterPayload {
  email: string;
  password: string;
  displayName: string;
  username?: string | null;
  migrateGuest?: boolean;
}

export interface LoginPayload {
  email: string;
  password: string;
  migrateGuest?: boolean;
}

export interface UpdateProfilePayload {
  displayName?: string;
  username?: string | null;
  photoUrl?: string | null;
}

export interface UpdateProfileResponse {
  account: PublicAccount;
}

export interface LogoutResponse {
  ok: boolean;
}

export interface MigrateGuestResponse extends GuestMigrationState {
  profile: PublicPlayerProfile;
}

/**
 * Typed client for the six existing Phase 2B backend authentication/profile endpoints.
 *
 * Security invariants:
 * - Relies exclusively on HttpOnly cookies sent via `credentials: 'same-origin'`.
 * - Never reads or writes authentication tokens, passwords, emails, roles, or account IDs
 *   in localStorage or sessionStorage.
 * - Never clears active investigation state on 401 responses (callers decide UI state only;
 *   `GET /api/auth/me` returning 401 is a normal guest state).
 */
export const authApi = {
  getMe(): Promise<AuthMeResponse> {
    return requestJson<AuthMeResponse>('/api/auth/me', { method: 'GET' });
  },

  register(payload: RegisterPayload): Promise<AuthSessionResponse> {
    return requestJson<AuthSessionResponse>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  login(payload: LoginPayload): Promise<AuthSessionResponse> {
    return requestJson<AuthSessionResponse>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  logout(): Promise<LogoutResponse> {
    return requestJson<LogoutResponse>('/api/auth/logout', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  updateProfile(payload: UpdateProfilePayload): Promise<UpdateProfileResponse> {
    return requestJson<UpdateProfileResponse>('/api/auth/profile', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  migrateGuest(): Promise<MigrateGuestResponse> {
    return requestJson<MigrateGuestResponse>('/api/auth/migrate-guest', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  getProviders(): Promise<AuthProvidersResponse> {
    return requestJson<AuthProvidersResponse>('/api/auth/providers', { method: 'GET' });
  },

  googleSignIn(payload: {
    credential: string;
    migrateGuest?: boolean;
  }): Promise<AuthSessionResponse & { isNewAccount?: boolean }> {
    return requestJson<AuthSessionResponse & { isNewAccount?: boolean }>('/api/auth/google', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  linkGoogle(credential: string): Promise<UpdateProfileResponse> {
    return requestJson<UpdateProfileResponse>('/api/auth/google/link', {
      method: 'POST',
      body: JSON.stringify({ credential }),
    });
  },
};
