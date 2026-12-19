/**
 * Microsoft Graph OAuth 2.0 & MailboxSettings (Automatic Replies / Out of Office) client.
 * Keeps CLIENT_SECRET and REFRESH_TOKEN strictly on the server.
 */

import crypto from 'node:crypto';
import type {
  AvailabilityResult,
  CalendarEvent,
  ScheduleConfig,
  UserProfile,
} from '../lib/availability.ts';
import {
  buildGraphAutomaticRepliesPayload,
  isGraphAutomaticRepliesEquivalent,
  type GraphAutomaticRepliesSetting,
  type OutlookOooConfig,
} from '../lib/outlookOoo.ts';

export const OUTLOOK_STATE_COOKIE_NAME = 'outlook_oauth_nonce';
export const OUTLOOK_SESSION_COOKIE_NAME = 'dispolive_outlook_session';
export const OUTLOOK_OAUTH_SCOPES = 'offline_access User.Read MailboxSettings.ReadWrite';

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING_STATES = 500;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MAX_SESSIONS = 500;

interface PendingOAuthState {
  nonceHash: string;
  codeVerifier: string;
  tenantId: string;
  expiresAt: number;
}

export interface OutlookServerSession {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  accountEmail: string;
  accountName: string;
  tenantId: string;
  updatedAt: number;
}

const gStore = globalThis as typeof globalThis & {
  __dispoliveOutlookPendingStates?: Map<string, PendingOAuthState>;
  __dispoliveOutlookSessions?: Map<string, OutlookServerSession>;
  __dispoliveEnvTokenCache?: {
    refreshTokenHash: string;
    accessToken: string;
    expiresAt: number;
    accountEmail: string;
    accountName: string;
  };
};

const pendingStates = (gStore.__dispoliveOutlookPendingStates ??= new Map());
const outlookSessions = (gStore.__dispoliveOutlookSessions ??= new Map());

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function sha256Buffer(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

function base64UrlEncode(buf: Buffer): string {
  return buf
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

export function sanitizeTenantId(raw: string | undefined): string {
  const trimmed = raw?.trim() || 'common';
  if (/^[a-zA-Z0-9.-]+$/.test(trimmed)) {
    return trimmed;
  }
  return 'common';
}

export function getAppUrlForOAuth(
  env: Record<string, string | undefined> = process.env
): string {
  const appUrlRaw = env.APP_URL?.trim();
  if (appUrlRaw && appUrlRaw !== 'MY_APP_URL') {
    try {
      const parsed = new URL(appUrlRaw);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return appUrlRaw.replace(/\/+$/, '');
      }
    } catch {
      // Ignore malformed APP_URL
    }
  }

  const vercelProd = env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (vercelProd && /^[a-zA-Z0-9.-]+$/.test(vercelProd)) {
    return `https://${vercelProd}`;
  }

  const vercelUrl = env.VERCEL_URL?.trim();
  if (vercelUrl && /^[a-zA-Z0-9.-]+$/.test(vercelUrl)) {
    return `https://${vercelUrl}`;
  }

  return 'http://localhost:3000';
}

export function getOutlookRedirectUri(
  env: Record<string, string | undefined> = process.env
): string {
  return `${getAppUrlForOAuth(env)}/api/outlook-oauth/callback`;
}

export function getExpectedAppOrigin(
  env: Record<string, string | undefined> = process.env
): string {
  return new URL(getAppUrlForOAuth(env)).origin;
}

export function isTrustedMutationOrigin(
  headers: Record<string, string | string[] | undefined>,
  env: Record<string, string | undefined> = process.env
): boolean {
  const originRaw = headers.origin ?? headers.Origin;
  const origin = Array.isArray(originRaw) ? originRaw[0] : originRaw;
  if (!origin) return true; // Same-origin fetch / curl / cron without Origin header
  try {
    const parsedOrigin = new URL(origin).origin;
    if (parsedOrigin === getExpectedAppOrigin(env)) return true;
    const hostRaw = headers['x-forwarded-host'] ?? headers.host;
    const host = Array.isArray(hostRaw) ? hostRaw[0] : hostRaw;
    if (host) {
      const cleanHost = host.split(',')[0]?.trim();
      if (cleanHost && (parsedOrigin === `https://${cleanHost}` || parsedOrigin === `http://${cleanHost}`)) {
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

export function getOutlookOAuthEnvConfig(
  env: Record<string, string | undefined> = process.env
) {
  return {
    clientId: env.OUTLOOK_CLIENT_ID?.trim() || '',
    clientSecret: env.OUTLOOK_CLIENT_SECRET?.trim() || '',
    tenantId: sanitizeTenantId(env.OUTLOOK_TENANT_ID),
    refreshToken: env.OUTLOOK_REFRESH_TOKEN?.trim() || '',
    cronSecret: env.CRON_SECRET?.trim() || '',
  };
}

export function verifyCronSecret(
  headers: Record<string, string | string[] | undefined>,
  configuredCronSecret: string = process.env.CRON_SECRET?.trim() || ''
): boolean {
  if (!configuredCronSecret) return false;
  let candidate = '';
  const authRaw = headers.authorization ?? headers.Authorization;
  const auth = Array.isArray(authRaw) ? authRaw[0] : authRaw;
  if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
    candidate = auth.slice(7).trim();
  }
  if (!candidate) {
    const hdrRaw = headers['x-cron-secret'] ?? headers['X-Cron-Secret'];
    const hdr = Array.isArray(hdrRaw) ? hdrRaw[0] : hdrRaw;
    if (typeof hdr === 'string') candidate = hdr.trim();
  }
  if (!candidate) return false;
  return crypto.timingSafeEqual(sha256Buffer(candidate), sha256Buffer(configuredCronSecret));
}

export function resolveOutlookRssFeedToken(
  env: Record<string, string | undefined> = process.env
): { token: string; source: 'env' | 'derived' | 'none' } {
  const explicit = env.OUTLOOK_RSS_TOKEN?.trim() || '';
  if (explicit) {
    return { token: explicit, source: 'env' };
  }
  const cronSecret = env.CRON_SECRET?.trim() || '';
  if (cronSecret) {
    // Derive a dedicated read-only token so the raw CRON_SECRET never appears in RSS URLs or access logs
    const derived = crypto
      .createHmac('sha256', cronSecret)
      .update('dispolive-outlook-ooo-rss-v1')
      .digest('base64url')
      .slice(0, 32);
    return { token: derived, source: 'derived' };
  }
  return { token: '', source: 'none' };
}

export function verifyOutlookRssToken(
  candidate: string | undefined,
  env: Record<string, string | undefined> = process.env
): boolean {
  const { token } = resolveOutlookRssFeedToken(env);
  if (!token || !candidate?.trim()) return false;
  return crypto.timingSafeEqual(sha256Buffer(candidate.trim()), sha256Buffer(token));
}

export function getOutlookRssFeedSummary(
  env: Record<string, string | undefined> = process.env
): { configured: boolean; source: 'env' | 'derived' | 'none'; path: string } {
  const { token, source } = resolveOutlookRssFeedToken(env);
  return {
    configured: Boolean(token),
    source,
    path: token
      ? `/api/outlook-ooo/feed.xml?token=${encodeURIComponent(token)}`
      : '/api/outlook-ooo/feed.xml',
  };
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {};
  const result: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) {
      try {
        result[k] = decodeURIComponent(v);
      } catch {
        result[k] = v;
      }
    }
  }
  return result;
}

export function getCookieFromHeaders(
  headers: Record<string, string | string[] | undefined>,
  name: string
): string | undefined {
  const raw = headers.cookie ?? headers.Cookie;
  const header = Array.isArray(raw) ? raw[0] : raw;
  return parseCookies(header)[name];
}

export function buildOAuthCookieHeader(
  name: string,
  value: string,
  options: { path: string; maxAge: number; secure: boolean }
): string {
  const sameSite = options.secure ? 'SameSite=None; Secure' : 'SameSite=Lax';
  return `${name}=${encodeURIComponent(value)}; Path=${options.path}; HttpOnly; ${sameSite}; Max-Age=${options.maxAge}`;
}

function getOAuthStateSecret(env: Record<string, string | undefined> = process.env): string {
  return (
    env.OUTLOOK_CLIENT_SECRET?.trim() ||
    env.STUDIO_PASSWORD?.trim() ||
    env.PUBLIC_PASSWORD?.trim() ||
    ''
  );
}

function sealPendingOAuthState(
  state: string,
  entry: PendingOAuthState,
  secret: string
): string {
  if (!secret) return '';
  const key = sha256Buffer(`dispolive-oauth-state:${secret}`);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const payload = JSON.stringify({ state, ...entry });
  const encrypted = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${base64UrlEncode(iv)}.${base64UrlEncode(tag)}.${base64UrlEncode(encrypted)}`;
}

function unsealPendingOAuthState(
  sealed: string,
  incomingState: string,
  plainNonce: string,
  secret: string
): PendingOAuthState | null {
  if (!secret || !sealed) return null;
  const parts = sealed.split('.');
  if (parts.length !== 3) return null;
  try {
    const iv = Buffer.from(parts[0], 'base64url');
    const tag = Buffer.from(parts[1], 'base64url');
    const encrypted = Buffer.from(parts[2], 'base64url');
    const key = sha256Buffer(`dispolive-oauth-state:${secret}`);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const json = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(json) as PendingOAuthState & { state?: string };
    if (parsed.state !== incomingState) return null;
    if (!parsed.expiresAt || parsed.expiresAt <= Date.now()) return null;
    const expected = Buffer.from(String(parsed.nonceHash || ''), 'utf8');
    const actual = Buffer.from(sha256Hex(plainNonce), 'utf8');
    if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
      return null;
    }
    return {
      nonceHash: parsed.nonceHash,
      codeVerifier: parsed.codeVerifier,
      tenantId: sanitizeTenantId(parsed.tenantId),
      expiresAt: parsed.expiresAt,
    };
  } catch {
    return null;
  }
}

export function createOutlookAuthorizeUrl(
  env: Record<string, string | undefined> = process.env
): { url: string; nonce: string; cookieValue: string; redirectUri: string; state: string } {
  const { clientId, tenantId } = getOutlookOAuthEnvConfig(env);
  if (!clientId) {
    throw new Error('OUTLOOK_CLIENT_ID manquant dans les variables d’environnement.');
  }

  const now = Date.now();
  for (const [k, v] of pendingStates.entries()) {
    if (v.expiresAt <= now) pendingStates.delete(k);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldest = pendingStates.keys().next().value;
    if (!oldest) break;
    pendingStates.delete(oldest);
  }

  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  const codeVerifier = base64UrlEncode(crypto.randomBytes(32));
  const codeChallenge = base64UrlEncode(crypto.createHash('sha256').update(codeVerifier).digest());

  const entry: PendingOAuthState = {
    nonceHash: sha256Hex(nonce),
    codeVerifier,
    tenantId,
    expiresAt: now + STATE_TTL_MS,
  };
  pendingStates.set(state, entry);

  const sealed = sealPendingOAuthState(state, entry, getOAuthStateSecret(env));
  const cookieValue = sealed ? `${nonce}|${sealed}` : nonce;

  const redirectUri = getOutlookRedirectUri(env);
  const authUrl = new URL(`https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/authorize`);
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_mode', 'query');
  authUrl.searchParams.set('scope', OUTLOOK_OAUTH_SCOPES);
  authUrl.searchParams.set('state', state);
  authUrl.searchParams.set('prompt', 'select_account');
  authUrl.searchParams.set('code_challenge', codeChallenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');

  return { url: authUrl.toString(), nonce, cookieValue, redirectUri, state };
}

export function consumeOutlookOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined,
  env: Record<string, string | undefined> = process.env
): PendingOAuthState | null {
  if (!incomingState || !cookieNonce) return null;
  const sepIdx = cookieNonce.indexOf('|');
  const plainNonce = sepIdx === -1 ? cookieNonce : cookieNonce.slice(0, sepIdx);
  const sealedPart = sepIdx === -1 ? '' : cookieNonce.slice(sepIdx + 1);

  const entry = pendingStates.get(incomingState);
  if (entry) {
    pendingStates.delete(incomingState); // Single-use CSRF state
    if (entry.expiresAt <= Date.now()) return null;

    const expected = Buffer.from(entry.nonceHash, 'utf8');
    const actual = Buffer.from(sha256Hex(plainNonce), 'utf8');
    if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
      return null;
    }
    return entry;
  }

  // Fallback for multi-instance serverless cold starts where in-memory pendingStates is absent
  if (sealedPart) {
    return unsealPendingOAuthState(sealedPart, incomingState, plainNonce, getOAuthStateSecret(env));
  }
  return null;
}

export function saveOutlookSession(session: OutlookServerSession): string {
  const now = Date.now();
  for (const [k, v] of outlookSessions.entries()) {
    if (v.updatedAt + SESSION_TTL_MS <= now) outlookSessions.delete(k);
  }
  while (outlookSessions.size >= MAX_SESSIONS) {
    const oldest = outlookSessions.keys().next().value;
    if (!oldest) break;
    outlookSessions.delete(oldest);
  }
  const sessionId = crypto.randomBytes(32).toString('hex');
  outlookSessions.set(sessionId, session);
  return sessionId;
}

export function getOutlookSessionFromHeaders(
  headers: Record<string, string | string[] | undefined>
): { sessionId: string; session: OutlookServerSession } | null {
  const sessionId = getCookieFromHeaders(headers, OUTLOOK_SESSION_COOKIE_NAME);
  if (!sessionId) return null;
  const session = outlookSessions.get(sessionId);
  if (!session) return null;
  if (session.updatedAt + SESSION_TTL_MS <= Date.now()) {
    outlookSessions.delete(sessionId);
    return null;
  }
  return { sessionId, session };
}

export function deleteOutlookSessionFromHeaders(
  headers: Record<string, string | string[] | undefined>
): void {
  const sessionId = getCookieFromHeaders(headers, OUTLOOK_SESSION_COOKIE_NAME);
  if (sessionId) outlookSessions.delete(sessionId);
}

export type FetchLike = typeof fetch;

export async function exchangeOutlookAuthorizationCode(params: {
  code: string;
  state: string;
  cookieNonce: string | undefined;
  env?: Record<string, string | undefined>;
  fetchImpl?: FetchLike;
}): Promise<{ sessionId: string; accountEmail: string; accountName: string }> {
  const { code, state, cookieNonce, env = process.env, fetchImpl = fetch } = params;
  const pending = consumeOutlookOAuthState(state, cookieNonce, env);
  if (!pending) {
    throw new Error('Jeton de sécurité OAuth invalide ou expiré.');
  }

  const { clientId, clientSecret } = getOutlookOAuthEnvConfig(env);
  if (!clientId) {
    throw new Error('OUTLOOK_CLIENT_ID manquant.');
  }

  const tokenUrl = `https://login.microsoftonline.com/${pending.tenantId}/oauth2/v2.0/token`;
  const form = new URLSearchParams();
  form.set('client_id', clientId);
  form.set('grant_type', 'authorization_code');
  form.set('code', code);
  form.set('redirect_uri', getOutlookRedirectUri(env));
  form.set('code_verifier', pending.codeVerifier);
  form.set('scope', OUTLOOK_OAUTH_SCOPES);
  if (clientSecret) {
    form.set('client_secret', clientSecret);
  }

  const tokenRes = await fetchImpl(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  const tokenJson = (await tokenRes.json().catch(() => ({}))) as Record<string, unknown>;
  if (!tokenRes.ok || typeof tokenJson.access_token !== 'string') {
    const desc =
      typeof tokenJson.error_description === 'string'
        ? tokenJson.error_description
        : typeof tokenJson.error === 'string'
        ? tokenJson.error
        : `HTTP ${tokenRes.status}`;
    throw new Error(`Échec échange de jeton Microsoft : ${desc}`);
  }

  const accessToken = tokenJson.access_token;
  const refreshToken = typeof tokenJson.refresh_token === 'string' ? tokenJson.refresh_token : '';
  const expiresInSec = typeof tokenJson.expires_in === 'number' ? tokenJson.expires_in : 3600;

  let accountEmail = '';
  let accountName = '';
  try {
    const meRes = await fetchImpl(
      'https://graph.microsoft.com/v1.0/me?$select=displayName,mail,userPrincipalName',
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (meRes.ok) {
      const me = (await meRes.json()) as Record<string, unknown>;
      accountName = typeof me.displayName === 'string' ? me.displayName : '';
      accountEmail =
        (typeof me.mail === 'string' && me.mail) ||
        (typeof me.userPrincipalName === 'string' && me.userPrincipalName) ||
        '';
    }
  } catch {
    // Non-fatal profile lookup failure
  }

  const sessionId = saveOutlookSession({
    accessToken,
    refreshToken,
    expiresAt: Date.now() + expiresInSec * 1000,
    accountEmail,
    accountName,
    tenantId: pending.tenantId,
    updatedAt: Date.now(),
  });

  return { sessionId, accountEmail, accountName };
}

export async function refreshMicrosoftAccessToken(params: {
  refreshToken: string;
  tenantId: string;
  clientId: string;
  clientSecret?: string;
  fetchImpl?: FetchLike;
}): Promise<{ accessToken: string; refreshToken: string; expiresInSec: number }> {
  const { refreshToken, tenantId, clientId, clientSecret, fetchImpl = fetch } = params;
  const cleanTenant = sanitizeTenantId(tenantId);
  const tokenUrl = `https://login.microsoftonline.com/${cleanTenant}/oauth2/v2.0/token`;

  const form = new URLSearchParams();
  form.set('client_id', clientId);
  form.set('grant_type', 'refresh_token');
  form.set('refresh_token', refreshToken);
  form.set('scope', OUTLOOK_OAUTH_SCOPES);
  if (clientSecret) {
    form.set('client_secret', clientSecret);
  }

  const res = await fetchImpl(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || typeof json.access_token !== 'string') {
    const desc =
      typeof json.error_description === 'string'
        ? json.error_description
        : typeof json.error === 'string'
        ? json.error
        : `HTTP ${res.status}`;
    throw new Error(`Impossible de renouveler le jeton Outlook : ${desc}`);
  }

  return {
    accessToken: json.access_token,
    refreshToken:
      typeof json.refresh_token === 'string' && json.refresh_token
        ? json.refresh_token
        : refreshToken,
    expiresInSec: typeof json.expires_in === 'number' ? json.expires_in : 3600,
  };
}

export function getOutlookConnectionSummary(
  headers: Record<string, string | string[] | undefined>,
  env: Record<string, string | undefined> = process.env
): {
  oauthAppConfigured: boolean;
  connected: boolean;
  source: 'oauth_session' | 'env' | 'none';
  accountEmail: string;
  accountName: string;
  hasRefreshToken: boolean;
  redirectUri: string;
  hasCronSecret: boolean;
} {
  const cfg = getOutlookOAuthEnvConfig(env);
  const sessionMatch = getOutlookSessionFromHeaders(headers);
  const redirectUri = getOutlookRedirectUri(env);

  if (sessionMatch) {
    return {
      oauthAppConfigured: Boolean(cfg.clientId),
      connected: true,
      source: 'oauth_session',
      accountEmail: sessionMatch.session.accountEmail,
      accountName: sessionMatch.session.accountName,
      hasRefreshToken: Boolean(sessionMatch.session.refreshToken),
      redirectUri,
      hasCronSecret: Boolean(cfg.cronSecret),
    };
  }

  if (cfg.clientId && cfg.refreshToken) {
    const envCache =
      gStore.__dispoliveEnvTokenCache?.refreshTokenHash === sha256Hex(cfg.refreshToken)
        ? gStore.__dispoliveEnvTokenCache
        : null;
    return {
      oauthAppConfigured: true,
      connected: true,
      source: 'env',
      accountEmail: envCache?.accountEmail || '',
      accountName: envCache?.accountName || '',
      hasRefreshToken: true,
      redirectUri,
      hasCronSecret: Boolean(cfg.cronSecret),
    };
  }

  return {
    oauthAppConfigured: Boolean(cfg.clientId),
    connected: false,
    source: 'none',
    accountEmail: '',
    accountName: '',
    hasRefreshToken: false,
    redirectUri,
    hasCronSecret: Boolean(cfg.cronSecret),
  };
}

export function getSessionRefreshTokenForStudioExport(
  headers: Record<string, string | string[] | undefined>,
  env: Record<string, string | undefined> = process.env
): string {
  const sessionMatch = getOutlookSessionFromHeaders(headers);
  if (sessionMatch?.session.refreshToken) {
    return sessionMatch.session.refreshToken;
  }
  return getOutlookOAuthEnvConfig(env).refreshToken;
}

export async function getValidOutlookAccessToken(
  headers: Record<string, string | string[] | undefined>,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: FetchLike = fetch
): Promise<{ accessToken: string; accountEmail: string; source: 'oauth_session' | 'env' }> {
  const cfg = getOutlookOAuthEnvConfig(env);
  const sessionMatch = getOutlookSessionFromHeaders(headers);

  if (sessionMatch) {
    const { session } = sessionMatch;
    if (session.accessToken && session.expiresAt > Date.now() + 60_000) {
      return {
        accessToken: session.accessToken,
        accountEmail: session.accountEmail,
        source: 'oauth_session',
      };
    }
    if (!session.refreshToken || !cfg.clientId) {
      throw new Error('Session Outlook expirée. Veuillez reconnecter votre compte.');
    }
    const refreshed = await refreshMicrosoftAccessToken({
      refreshToken: session.refreshToken,
      tenantId: session.tenantId || cfg.tenantId,
      clientId: cfg.clientId,
      clientSecret: cfg.clientSecret,
      fetchImpl,
    });
    session.accessToken = refreshed.accessToken;
    session.refreshToken = refreshed.refreshToken;
    session.expiresAt = Date.now() + refreshed.expiresInSec * 1000;
    session.updatedAt = Date.now();
    return {
      accessToken: refreshed.accessToken,
      accountEmail: session.accountEmail,
      source: 'oauth_session',
    };
  }

  if (!cfg.clientId || !cfg.refreshToken) {
    throw new Error(
      'Compte Outlook non connecté (définissez OUTLOOK_CLIENT_ID et connectez votre compte ou configurez OUTLOOK_REFRESH_TOKEN).'
    );
  }

  const refreshHash = sha256Hex(cfg.refreshToken);
  const cached = gStore.__dispoliveEnvTokenCache;
  if (
    cached &&
    cached.refreshTokenHash === refreshHash &&
    cached.expiresAt > Date.now() + 60_000
  ) {
    return {
      accessToken: cached.accessToken,
      accountEmail: cached.accountEmail,
      source: 'env',
    };
  }

  const refreshed = await refreshMicrosoftAccessToken({
    refreshToken: cfg.refreshToken,
    tenantId: cfg.tenantId,
    clientId: cfg.clientId,
    clientSecret: cfg.clientSecret,
    fetchImpl,
  });

  let accountEmail = cached?.accountEmail || '';
  let accountName = cached?.accountName || '';
  if (!accountEmail) {
    try {
      const meRes = await fetchImpl(
        'https://graph.microsoft.com/v1.0/me?$select=displayName,mail,userPrincipalName',
        { headers: { Authorization: `Bearer ${refreshed.accessToken}` } }
      );
      if (meRes.ok) {
        const me = (await meRes.json()) as Record<string, unknown>;
        accountName = typeof me.displayName === 'string' ? me.displayName : '';
        accountEmail =
          (typeof me.mail === 'string' && me.mail) ||
          (typeof me.userPrincipalName === 'string' && me.userPrincipalName) ||
          '';
      }
    } catch {
      // Ignore profile lookup errors during background sync
    }
  }

  gStore.__dispoliveEnvTokenCache = {
    refreshTokenHash: refreshHash,
    accessToken: refreshed.accessToken,
    expiresAt: Date.now() + refreshed.expiresInSec * 1000,
    accountEmail,
    accountName,
  };

  return {
    accessToken: refreshed.accessToken,
    accountEmail,
    source: 'env',
  };
}

export async function fetchOutlookMailboxReplies(
  accessToken: string,
  fetchImpl: FetchLike = fetch
): Promise<GraphAutomaticRepliesSetting> {
  const res = await fetchImpl(
    'https://graph.microsoft.com/v1.0/me/mailboxSettings/automaticRepliesSetting',
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
    }
  );
  const data = (await res.json().catch(() => ({}))) as Record<string, any>;
  if (!res.ok) {
    const msg = data?.error?.message || `Microsoft Graph HTTP ${res.status}`;
    throw new Error(`Lecture des réponses automatiques Outlook impossible : ${msg}`);
  }
  return data as GraphAutomaticRepliesSetting;
}

export async function updateOutlookMailboxReplies(
  accessToken: string,
  setting: GraphAutomaticRepliesSetting,
  fetchImpl: FetchLike = fetch
): Promise<GraphAutomaticRepliesSetting> {
  const res = await fetchImpl('https://graph.microsoft.com/v1.0/me/mailboxSettings', {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ automaticRepliesSetting: setting }),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, any>;
  if (!res.ok) {
    const msg = data?.error?.message || `Microsoft Graph HTTP ${res.status}`;
    throw new Error(`Mise à jour du répondeur Outlook impossible : ${msg}`);
  }
  return (data.automaticRepliesSetting || setting) as GraphAutomaticRepliesSetting;
}

export async function syncOutlookAutoReply(params: {
  now: Date;
  availability: AvailabilityResult;
  schedule: ScheduleConfig;
  events: CalendarEvent[];
  profile: Partial<UserProfile>;
  config: OutlookOooConfig;
  timeZone: string;
  headers: Record<string, string | string[] | undefined>;
  dryRun?: boolean;
  force?: boolean;
  env?: Record<string, string | undefined>;
  fetchImpl?: FetchLike;
}): Promise<{
  ok: boolean;
  action: 'enabled' | 'disabled' | 'unchanged' | 'dry_run';
  shouldBeActive: boolean;
  matchedTrigger: string | null;
  renderedText: string;
  payload: GraphAutomaticRepliesSetting;
  currentMailboxSetting?: GraphAutomaticRepliesSetting;
  accountEmail?: string;
}> {
  const {
    now,
    availability,
    schedule,
    events,
    profile,
    config,
    timeZone,
    headers,
    dryRun = false,
    force = false,
    env = process.env,
    fetchImpl = fetch,
  } = params;

  const built = buildGraphAutomaticRepliesPayload({
    now,
    availability,
    schedule,
    events,
    profile,
    config,
    timeZone,
  });

  if (dryRun) {
    return {
      ok: true,
      action: 'dry_run',
      shouldBeActive: built.shouldBeActive,
      matchedTrigger: built.matchedTrigger,
      renderedText: built.renderedText,
      payload: built.payload,
    };
  }

  const { accessToken, accountEmail } = await getValidOutlookAccessToken(headers, env, fetchImpl);
  const current = await fetchOutlookMailboxReplies(accessToken, fetchImpl);

  if (!force && isGraphAutomaticRepliesEquivalent(current, built.payload, now.getTime())) {
    return {
      ok: true,
      action: 'unchanged',
      shouldBeActive: built.shouldBeActive,
      matchedTrigger: built.matchedTrigger,
      renderedText: built.renderedText,
      payload: built.payload,
      currentMailboxSetting: current,
      accountEmail,
    };
  }

  const updated = await updateOutlookMailboxReplies(accessToken, built.payload, fetchImpl);
  return {
    ok: true,
    action: built.shouldBeActive ? 'enabled' : 'disabled',
    shouldBeActive: built.shouldBeActive,
    matchedTrigger: built.matchedTrigger,
    renderedText: built.renderedText,
    payload: updated,
    currentMailboxSetting: updated,
    accountEmail,
  };
}

export function renderOutlookOAuthCallbackHtml(
  success: boolean,
  errorMessage?: string
): string {
  const payload = success
    ? { type: 'OUTLOOK_OAUTH_SUCCESS' }
    : { type: 'OUTLOOK_OAUTH_ERROR', error: errorMessage || 'Échec de connexion Outlook' };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'Connexion Outlook réussie. Cette fenêtre va se fermer automatiquement.'
    : 'La connexion Outlook a échoué. Vous pouvez fermer cette fenêtre et réessayer.';

  return `<!doctype html>
<html lang="fr">
  <head><meta charset="utf-8" /><title>Connexion Outlook — DispoLive</title></head>
  <body style="font-family:system-ui,-apple-system,sans-serif;padding:24px;color:#0f172a;background:#f8fafc;">
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/?view=outlook';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}
