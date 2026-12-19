import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  isPublicPasswordRequired,
  isStudioPasswordRequired,
  isOwnStudioPasswordConfigured,
  verifyPublicPassword,
  createPublicSessionToken,
  isRequestPublicAuthenticated,
  isRequestStudioAuthenticated,
  isHttpsRequest,
  buildPublicSessionCookieHeader,
  buildClearPublicSessionCookieHeader,
  extractClientIp,
  checkAuthRateLimit,
  recordAuthFailure,
  clearAuthFailures,
} from '../src/server/studioAuth.ts';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  const secureCookie = isHttpsRequest(req.headers, Boolean((req.socket as any)?.encrypted));
  const publicPasswordRequired = isPublicPasswordRequired();
  const studioPasswordRequired = isStudioPasswordRequired();
  const ownStudioPasswordConfigured = isOwnStudioPasswordConfigured();

  if (req.method === 'GET') {
    const authenticated = isRequestPublicAuthenticated(req.headers);
    const studioAuthenticated = isRequestStudioAuthenticated(req.headers);
    return res.status(200).json({
      publicPasswordRequired,
      authenticated,
      studioPasswordRequired,
      ownStudioPasswordConfigured,
      studioAuthenticated,
    });
  }

  if (req.method === 'DELETE') {
    res.setHeader('Set-Cookie', buildClearPublicSessionCookieHeader(secureCookie));
    return res.status(200).json({ authenticated: false, publicPasswordRequired });
  }

  if (req.method === 'POST') {
    if (!publicPasswordRequired) {
      return res.status(200).json({
        authenticated: true,
        publicPasswordRequired: false,
        token: '',
      });
    }

    const clientIp = `public:${extractClientIp(req.headers, req.socket?.remoteAddress)}`;
    const rateCheck = checkAuthRateLimit(clientIp);
    if (!rateCheck.allowed) {
      res.setHeader('Retry-After', String(rateCheck.retryAfterSeconds));
      return res.status(429).json({
        authenticated: false,
        publicPasswordRequired: true,
        error: `Trop de tentatives. Réessayez dans ${rateCheck.retryAfterSeconds} s.`,
      });
    }

    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!verifyPublicPassword(password)) {
      const failure = recordAuthFailure(clientIp);
      if (!failure.allowed) {
        res.setHeader('Retry-After', String(failure.retryAfterSeconds));
        return res.status(429).json({
          authenticated: false,
          publicPasswordRequired: true,
          error: `Trop de tentatives. Réessayez dans ${failure.retryAfterSeconds} s.`,
        });
      }
      return res.status(401).json({
        authenticated: false,
        publicPasswordRequired: true,
        error: 'Mot de passe incorrect.',
      });
    }

    clearAuthFailures(clientIp);
    const token = createPublicSessionToken();
    res.setHeader('Set-Cookie', buildPublicSessionCookieHeader(token, undefined, secureCookie));
    return res.status(200).json({
      authenticated: true,
      publicPasswordRequired: true,
      token,
    });
  }

  return res.status(405).json({ error: 'Method not allowed' });
}
