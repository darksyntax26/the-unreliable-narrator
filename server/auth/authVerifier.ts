export type AuthIdentityProvider = 'local' | 'google' | 'firebase_google';

export interface VerifiedExternalIdentity {
  provider: Exclude<AuthIdentityProvider, 'local'>;
  providerSubject: string; // immutable external UID (e.g. Firebase uid)
  email: string;
  emailVerified: boolean;
  displayName?: string | null;
  photoUrl?: string | null;
}

/**
 * Provider-agnostic seam for external identity verification (e.g., Firebase Admin SDK
 * verifying Google Sign-In ID tokens once configured in a later step).
 * Never trusts client-supplied uid, email, or role fields directly.
 */
export interface AuthVerifier {
  readonly provider: Exclude<AuthIdentityProvider, 'local'>;
  isConfigured(): boolean;
  verifyIdToken(idToken: string): Promise<VerifiedExternalIdentity>;
}
