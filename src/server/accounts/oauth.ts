/**
 * Sign in with Google: OAuth 2.0 authorization code flow with PKCE (S256) and a state check.
 * On only when its client id and secret are set (wrangler secrets; see README). Redirect URI to register with
 * Google: `<origin>/api/auth/oauth/google/callback`.
 *
 * Email trust: Google says whether an email is verified, so a verified Google email may sign in to an existing
 * account with that email.
 */
import { z } from "zod";
import type { AuthProvider } from "@shared/account";

export interface OAuthEnv {
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
}

export interface ProviderConfig {
  provider: AuthProvider;
  clientId: string;
  clientSecret: string;
  authorizeUrl: string;
  tokenUrl: string;
  scope: string;
}

export interface OAuthIdentity {
  /** The provider's stable user id for this app. */
  subject: string;
  email: string | null;
  /** True only when the provider vouches for the email. */
  emailVerified: boolean;
  name: string;
  avatarUrl: string | null;
}

const set = (v: string | undefined): string | null => (v?.trim() ? v.trim() : null);

export function providerConfig(provider: AuthProvider, env: OAuthEnv): ProviderConfig | null {
  const clientId = set(env.GOOGLE_CLIENT_ID);
  const clientSecret = set(env.GOOGLE_CLIENT_SECRET);
  if (!clientId || !clientSecret) return null;
  return {
    provider,
    clientId,
    clientSecret,
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    scope: "openid email profile",
  };
}

export function authorizeUrl(cfg: ProviderConfig, p: { redirectUri: string; state: string; challenge: string }): string {
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: p.redirectUri,
    response_type: "code",
    scope: cfg.scope,
    state: p.state,
    code_challenge: p.challenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  return `${cfg.authorizeUrl}?${params.toString()}`;
}

const TokenResponseSchema = z.object({ access_token: z.string().min(1) });

export async function exchangeCode(
  cfg: ProviderConfig,
  p: { code: string; verifier: string; redirectUri: string },
  doFetch: typeof fetch,
): Promise<string> {
  const response = await doFetch(cfg.tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code: p.code,
      code_verifier: p.verifier,
      grant_type: "authorization_code",
      redirect_uri: p.redirectUri,
    }).toString(),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`token exchange failed (${response.status})`);
  return TokenResponseSchema.parse(await response.json()).access_token;
}

const GoogleUserSchema = z.object({
  sub: z.string().min(1),
  email: z.string().optional(),
  email_verified: z.union([z.boolean(), z.string()]).optional(),
  name: z.string().optional(),
  picture: z.string().optional(),
});

const looksLikeEmail = (v: string | null | undefined): v is string => !!v && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

export async function fetchIdentity(_cfg: ProviderConfig, accessToken: string, doFetch: typeof fetch): Promise<OAuthIdentity> {
  const response = await doFetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`userinfo failed (${response.status})`);
  const u = GoogleUserSchema.parse(await response.json());
  const email = looksLikeEmail(u.email) ? u.email.toLowerCase() : null;
  return {
    subject: u.sub,
    email,
    emailVerified: !!email && (u.email_verified === true || u.email_verified === "true"),
    name: u.name?.trim() || (email ? email.split("@")[0]! : "Student"),
    avatarUrl: u.picture?.startsWith("https://") ? u.picture : null,
  };
}
