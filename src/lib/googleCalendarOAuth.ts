/**
 * Google Calendar OAuth 2.0 (PKCE + client secret) lifecycle for Life OS.
 *
 * Tokens are stored in the DB `settings` table so they survive restarts and
 * auto-refresh without needing manual token rotation.
 */

import crypto from 'crypto';
import { getSetting, setSetting } from '@/lib/settings';

export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar';
export const GOOGLE_OAUTH_CALLBACK_PATH = '/api/integrations/google-calendar/oauth';

const ACCESS_TOKEN_SETTING = 'GOOGLE_CAL_OAUTH_ACCESS_TOKEN';
const REFRESH_TOKEN_SETTING = 'GOOGLE_CAL_OAUTH_REFRESH_TOKEN';
const EXPIRES_AT_SETTING = 'GOOGLE_CAL_OAUTH_EXPIRES_AT';
const EMAIL_SETTING = 'GOOGLE_CAL_OAUTH_EMAIL';
const DEFAULT_WRITE_CAL_SETTING = 'GOOGLE_CAL_DEFAULT_WRITE_ID';

function getGoogleClientCredentials(): { clientId: string; clientSecret: string } {
  const clientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = (process.env.GOOGLE_CLIENT_SECRET || '').trim();
  return { clientId, clientSecret };
}

export function isGoogleCalendarOAuthConfigured(): boolean {
  const { clientId, clientSecret } = getGoogleClientCredentials();
  return Boolean(clientId && clientSecret);
}

export function getGoogleRedirectUri(proto: string, host: string): string {
  const override = (process.env.GOOGLE_REDIRECT_URI || '').trim();
  if (override) return override;
  return `${proto}://${host}${GOOGLE_OAUTH_CALLBACK_PATH}`;
}

function base64UrlEncode(input: Buffer | Uint8Array): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

export function createPkce(): { verifier: string; challenge: string } {
  const verifier = base64UrlEncode(crypto.randomBytes(64));
  const challenge = base64UrlEncode(crypto.createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

export function createOAuthState(): string {
  return base64UrlEncode(crypto.randomBytes(32));
}

export function buildGoogleAuthUrl(
  redirectUri: string,
  codeChallenge: string,
  state: string
): string {
  const { clientId } = getGoogleClientCredentials();
  if (!clientId) {
    throw new Error('GOOGLE_CLIENT_ID is not configured');
  }

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: GOOGLE_CALENDAR_SCOPE,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    state,
  });

  return `${GOOGLE_AUTH_URL}?${params.toString()}`;
}

export interface GoogleTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number;
}

function parseGoogleTokenResponse(data: any): GoogleTokens {
  if (!data?.access_token) {
    throw new Error(`Google token response missing access_token: ${JSON.stringify(data).slice(0, 200)}`);
  }
  return {
    accessToken: data.access_token as string,
    refreshToken: typeof data.refresh_token === 'string' && data.refresh_token ? data.refresh_token : null,
    expiresAt: data.expires_in ? Date.now() + Number(data.expires_in) * 1000 : 0,
  };
}

async function googleTokenRequest(params: URLSearchParams): Promise<GoogleTokens> {
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Google token request failed (${res.status}): ${JSON.stringify(data).slice(0, 200)}`);
  }
  return parseGoogleTokenResponse(data);
}

export async function exchangeGoogleCode(
  code: string,
  verifier: string,
  redirectUri: string
): Promise<GoogleTokens> {
  const { clientId, clientSecret } = getGoogleClientCredentials();
  if (!clientId || !clientSecret) {
    throw new Error('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are required');
  }

  return googleTokenRequest(
    new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    })
  );
}

export async function refreshGoogleAccessToken(refreshToken: string): Promise<GoogleTokens> {
  const { clientId, clientSecret } = getGoogleClientCredentials();
  if (!clientId || !clientSecret) {
    throw new Error('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are required');
  }

  return googleTokenRequest(
    new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    })
  );
}

export async function saveGoogleTokens(tokens: {
  accessToken: string;
  refreshToken?: string | null;
  expiresAt: number;
  email?: string | null;
}): Promise<void> {
  const writes: Array<Promise<void>> = [
    setSetting(ACCESS_TOKEN_SETTING, tokens.accessToken),
    setSetting(EXPIRES_AT_SETTING, tokens.expiresAt ? String(tokens.expiresAt) : '0'),
  ];

  // Google refresh responses omit refresh_token — never overwrite an existing one with null.
  if (tokens.refreshToken) {
    writes.push(setSetting(REFRESH_TOKEN_SETTING, tokens.refreshToken));
  }

  if (tokens.email) {
    writes.push(setSetting(EMAIL_SETTING, tokens.email));
  }

  await Promise.all(writes);
}

export async function getStoredGoogleTokens(): Promise<{
  accessToken: string | null;
  refreshToken: string | null;
  expiresAt: number;
  email: string | null;
}> {
  const [accessToken, refreshToken, expiresAt, email] = await Promise.all([
    getSetting(ACCESS_TOKEN_SETTING),
    getSetting(REFRESH_TOKEN_SETTING),
    getSetting(EXPIRES_AT_SETTING),
    getSetting(EMAIL_SETTING),
  ]);

  return {
    accessToken,
    refreshToken,
    expiresAt: parseInt(expiresAt || '0', 10) || 0,
    email,
  };
}

export async function clearGoogleTokens(): Promise<void> {
  await Promise.all([
    setSetting(ACCESS_TOKEN_SETTING, null),
    setSetting(REFRESH_TOKEN_SETTING, null),
    setSetting(EXPIRES_AT_SETTING, null),
    setSetting(EMAIL_SETTING, null),
    setSetting(DEFAULT_WRITE_CAL_SETTING, null),
  ]);
}

export async function getDefaultWriteCalendarId(): Promise<string | null> {
  return getSetting(DEFAULT_WRITE_CAL_SETTING);
}

export async function setDefaultWriteCalendarId(calId: string | null): Promise<void> {
  await setSetting(DEFAULT_WRITE_CAL_SETTING, calId ? calId.trim() : null);
}

export type ResolvedGoogleToken =
  | { ok: true; token: string }
  | { ok: false; message: string };

export async function resolveGoogleAccessToken(): Promise<ResolvedGoogleToken> {
  const stored = await getStoredGoogleTokens();
  if (!stored.accessToken) {
    return {
      ok: false,
      message: 'Google Calendar OAuth is not connected. Open Settings → Google Calendar to connect.',
    };
  }

  const isExpired = stored.expiresAt > 0 && Date.now() >= stored.expiresAt - 60_000;
  if (isExpired && stored.refreshToken) {
    try {
      const refreshed = await refreshGoogleAccessToken(stored.refreshToken);
      await saveGoogleTokens(refreshed);
      return { ok: true, token: refreshed.accessToken };
    } catch (e) {
      console.error('Google Calendar token refresh failed:', (e as Error).message);
      // Fall through and let the API call confirm whether a re-auth is needed
    }
  }

  return { ok: true, token: stored.accessToken };
}

export async function tryRefreshGoogleToken(): Promise<string | null> {
  const stored = await getStoredGoogleTokens();
  if (!stored.refreshToken) return null;
  try {
    const refreshed = await refreshGoogleAccessToken(stored.refreshToken);
    await saveGoogleTokens(refreshed);
    return refreshed.accessToken;
  } catch (e) {
    console.error('Google Calendar token refresh failed:', (e as Error).message);
    return null;
  }
}
