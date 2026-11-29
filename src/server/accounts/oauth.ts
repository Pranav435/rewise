/**
 * Sign in with Google or Microsoft: OAuth 2.0 authorization code flow with PKCE (S256) and a state check.
 * Each provider is on only when its client id and secret are set (wrangler secrets; see README). Redirect URI to
 * register with each provider: `<origin>/api/auth/oauth/<provider>/callback`.
 *
 * Email trust: Google says whether an email is verified, so a verified Google email may sign in to an existing
 * account with that email. Microsoft does not, so a Microsoft sign-in never takes over an existing account by email.
 */
import { z } from "zod";
import type { AuthProvider } from "@shared/account";

export interface OAuthEnv {
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  MICROSOFT_CLIENT_ID?: string;
  MICROSOFT_CLIENT_SECRET?: string;
  /** Entra ID tenant: "common" (default) accepts personal and work or school Microsoft accounts. */
  MICROSOFT_TENANT?: string;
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
  if (provider === "google") {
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
  const clientId = set(env.MICROSOFT_CLIENT_ID);
  const clientSecret = set(env.MICROSOFT_CLIENT_SECRET);
  if (!clientId || !clientSecret) return null;
  const tenant = encodeURIComponent(set(env.MICROSOFT_TENANT) ?? "common");
  return {
    provider,
    clientId,
    clientSecret,
    authorizeUrl: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`,
    tokenUrl: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
    scope: "openid email profile User.Read",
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
  if (cfg.provider === "microsoft") params.set("response_mode", "query");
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
const MicrosoftUserSchema = z.object({ sub: z.string().min(1), email: z.string().optional(), name: z.string().optional() });
const MicrosoftMeSchema = z.object({ mail: z.string().nullable().optional(), userPrincipalName: z.string().optional() });

const looksLikeEmail = (v: string | null | undefined): v is string => !!v && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

export async function fetchIdentity(cfg: ProviderConfig, accessToken: string, doFetch: typeof fetch): Promise<OAuthIdentity> {
  const get = async (url: string) => {
    const response = await doFetch(url, {
      headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`userinfo failed (${response.status})`);
    return (await response.json()) as unknown;
  };

  if (cfg.provider === "google") {
    const u = GoogleUserSchema.parse(await get("https://openidconnect.googleapis.com/v1/userinfo"));
    const email = looksLikeEmail(u.email) ? u.email.toLowerCase() : null;
    return {
      subject: u.sub,
      email,
      emailVerified: !!email && (u.email_verified === true || u.email_verified === "true"),
      name: u.name?.trim() || (email ? email.split("@")[0]! : "Student"),
      avatarUrl: u.picture?.startsWith("https://") ? u.picture : null,
    };
  }

  const u = MicrosoftUserSchema.parse(await get("https://graph.microsoft.com/oidc/userinfo"));
  let email = looksLikeEmail(u.email) ? u.email.toLowerCase() : null;
  if (!email) {
    try {
      const me = MicrosoftMeSchema.parse(await get("https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName"));
      const candidate = me.mail ?? me.userPrincipalName ?? null;
      email = looksLikeEmail(candidate) ? candidate.toLowerCase() : null;
    } catch {
      email = null;
    }
  }
  return {
    subject: u.sub,
    email,
    emailVerified: false,
    name: u.name?.trim() || (email ? email.split("@")[0]! : "Student"),
    // Microsoft's photo URL needs the access token, so it cannot be shown later.
    avatarUrl: null,
  };
}
