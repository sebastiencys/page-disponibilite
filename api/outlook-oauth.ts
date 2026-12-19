import type { VercelRequest, VercelResponse } from '@vercel/node';
import { isHttpsRequest, isRequestStudioAuthenticated } from '../src/server/studioAuth.ts';
import {
  OUTLOOK_STATE_COOKIE_NAME,
  OUTLOOK_SESSION_COOKIE_NAME,
  buildOAuthCookieHeader,
  getCookieFromHeaders,
  createOutlookAuthorizeUrl,
  exchangeOutlookAuthorizationCode,
  deleteOutlookSessionFromHeaders,
  isTrustedMutationOrigin,
  renderOutlookOAuthCallbackHtml,
} from '../src/server/outlookGraph.ts';

function firstQueryParam(val: string | string[] | undefined): string {
  if (Array.isArray(val)) return (val[0] || '').trim();
  return typeof val === 'string' ? val.trim() : '';
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Access-Control-Allow-Methods', 'GET, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  const secureCookie = isHttpsRequest(req.headers, Boolean((req.socket as any)?.encrypted));
  const action = firstQueryParam(req.query.action) || (req.method === 'DELETE' ? 'session' : 'url');

  if (action === 'url' && req.method === 'GET') {
    if (!isRequestStudioAuthenticated(req.headers)) {
      return res.status(401).json({ error: 'Authentification Studio requise' });
    }
    try {
      const { url, cookieValue, redirectUri } = createOutlookAuthorizeUrl();
      res.setHeader(
        'Set-Cookie',
        buildOAuthCookieHeader(OUTLOOK_STATE_COOKIE_NAME, cookieValue, {
          path: '/api/outlook-oauth',
          maxAge: 600,
          secure: secureCookie,
        })
      );
      return res.status(200).json({ url, redirectUri });
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || 'Configuration OAuth Outlook incomplète' });
    }
  }

  if (action === 'callback' && req.method === 'GET') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    const clearStateCookie = buildOAuthCookieHeader(OUTLOOK_STATE_COOKIE_NAME, '', {
      path: '/api/outlook-oauth',
      maxAge: 0,
      secure: secureCookie,
    });

    const oauthError = firstQueryParam(req.query.error);
    if (oauthError) {
      const errDesc = firstQueryParam(req.query.error_description) || oauthError;
      res.setHeader('Set-Cookie', clearStateCookie);
      return res.status(400).send(renderOutlookOAuthCallbackHtml(false, errDesc));
    }

    const code = firstQueryParam(req.query.code);
    const state = firstQueryParam(req.query.state);
    if (!code || !state) {
      res.setHeader('Set-Cookie', clearStateCookie);
      return res
        .status(400)
        .send(renderOutlookOAuthCallbackHtml(false, 'Paramètres OAuth incomplets (code ou state manquant).'));
    }

    const cookieNonce = getCookieFromHeaders(req.headers, OUTLOOK_STATE_COOKIE_NAME);
    try {
      const exchanged = await exchangeOutlookAuthorizationCode({
        code,
        state,
        cookieNonce,
      });
      const sessionCookie = buildOAuthCookieHeader(
        OUTLOOK_SESSION_COOKIE_NAME,
        exchanged.sessionId,
        {
          path: '/api',
          maxAge: 30 * 24 * 3600,
          secure: secureCookie,
        }
      );
      res.setHeader('Set-Cookie', [clearStateCookie, sessionCookie]);
      return res.status(200).send(renderOutlookOAuthCallbackHtml(true));
    } catch (err: any) {
      res.setHeader('Set-Cookie', clearStateCookie);
      return res
        .status(400)
        .send(renderOutlookOAuthCallbackHtml(false, err?.message || 'Échec de connexion Outlook'));
    }
  }

  if (action === 'session' && req.method === 'DELETE') {
    if (!isRequestStudioAuthenticated(req.headers)) {
      return res.status(401).json({ error: 'Authentification Studio requise' });
    }
    if (!isTrustedMutationOrigin(req.headers)) {
      return res.status(403).json({ error: 'Origine de requête non autorisée.' });
    }
    deleteOutlookSessionFromHeaders(req.headers);
    res.setHeader(
      'Set-Cookie',
      buildOAuthCookieHeader(OUTLOOK_SESSION_COOKIE_NAME, '', {
        path: '/api',
        maxAge: 0,
        secure: secureCookie,
      })
    );
    return res.status(200).json({ ok: true, connected: false });
  }

  return res.status(405).json({ error: 'Method or action not allowed' });
}
