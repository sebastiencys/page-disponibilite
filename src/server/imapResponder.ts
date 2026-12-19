/**
 * IMAP + SMTP Automatic Responder for DispoLive.
 * Fallback integration for mailboxes with IMAP/SMTP enabled (when Microsoft Entra ID OAuth is unavailable).
 * Enforces SSRF host validation, RFC 3834 loop/spam protection, header sanitization, and per-window deduplication.
 */

import net from 'node:net';
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import type {
  AvailabilityResult,
  CalendarEvent,
  ScheduleConfig,
  UserProfile,
} from '../lib/availability.ts';
import {
  buildGraphAutomaticRepliesPayload,
  formatReplyMessageHtml,
  type OutlookOooConfig,
} from '../lib/outlookOoo.ts';

export interface ImapSmtpConfig {
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  user: string;
  pass: string;
  from: string;
  subjectPrefix: string;
  lookbackMinutes: number;
}

export interface ImapSmtpSummary {
  configured: boolean;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  user: string;
  from: string;
  hasPassword: boolean;
}

const MAX_REPLIED_CACHE = 2000;
const REPLIED_TTL_MS = 24 * 60 * 60 * 1000;

const gMailStore = globalThis as typeof globalThis & {
  __dispoliveImapRepliedSenders?: Map<string, number>;
};

const repliedSendersCache = (gMailStore.__dispoliveImapRepliedSenders ??= new Map());

function parsePort(raw: string | undefined, fallback: number): number {
  if (!raw?.trim()) return fallback;
  const n = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(n) || n < 1 || n > 65535) return fallback;
  return n;
}

function parseBool(raw: string | undefined, fallback: boolean): boolean {
  if (!raw?.trim()) return fallback;
  const clean = raw.trim().toLowerCase();
  if (/^(true|1|yes|oui|on)$/i.test(clean)) return true;
  if (/^(false|0|no|non|off)$/i.test(clean)) return false;
  return fallback;
}

export function validateMailHost(rawHost: string): string {
  const host = rawHost.trim().toLowerCase();
  if (!host || host.length > 253) {
    throw new Error('Hôte IMAP/SMTP invalide.');
  }
  if (/[\s/\\@#?&=]/.test(host)) {
    throw new Error('Hôte IMAP/SMTP invalide (caractères interdits).');
  }
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Hôte mail local ou interne non autorisé.');
  }

  const ipVersion = net.isIP(host);
  if (ipVersion === 4) {
    const parts = host.split('.').map(Number);
    const [a, b] = parts;
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      throw new Error('Adresse IP mail privée ou loopback non autorisée.');
    }
  } else if (ipVersion === 6) {
    if (
      host === '::1' ||
      host === '::' ||
      host.startsWith('fe80:') ||
      host.startsWith('fc') ||
      host.startsWith('fd')
    ) {
      throw new Error('Adresse IPv6 mail privée ou loopback non autorisée.');
    }
  }
  return host;
}

export function resolveImapSmtpConfigFromEnv(
  env: Record<string, string | undefined> = process.env
): ImapSmtpConfig {
  const imapHost = env.MAIL_IMAP_HOST?.trim() || '';
  const imapPort = parsePort(env.MAIL_IMAP_PORT, 993);
  const imapSecure = parseBool(env.MAIL_IMAP_SECURE, imapPort === 993);

  const smtpHost = env.MAIL_SMTP_HOST?.trim() || '';
  const smtpPort = parsePort(env.MAIL_SMTP_PORT, 587);
  const smtpSecure = parseBool(env.MAIL_SMTP_SECURE, smtpPort === 465);

  const user = env.MAIL_USER?.trim() || '';
  const pass = env.MAIL_PASS || '';
  const from = env.MAIL_FROM?.trim() || user;
  const subjectPrefix = env.MAIL_SUBJECT_PREFIX?.trim() || 'Réponse automatique';
  const lookbackRaw = Number.parseInt(env.MAIL_LOOKBACK_MINUTES?.trim() || '180', 10);
  const lookbackMinutes = Number.isFinite(lookbackRaw)
    ? Math.min(1440, Math.max(5, lookbackRaw))
    : 180;

  return {
    imapHost,
    imapPort,
    imapSecure,
    smtpHost,
    smtpPort,
    smtpSecure,
    user,
    pass,
    from,
    subjectPrefix,
    lookbackMinutes,
  };
}

export function getImapSmtpSummary(
  env: Record<string, string | undefined> = process.env
): ImapSmtpSummary {
  const cfg = resolveImapSmtpConfigFromEnv(env);
  return {
    configured: Boolean(cfg.imapHost && cfg.smtpHost && cfg.user && cfg.pass),
    imapHost: cfg.imapHost,
    imapPort: cfg.imapPort,
    smtpHost: cfg.smtpHost,
    smtpPort: cfg.smtpPort,
    user: cfg.user,
    from: cfg.from,
    hasPassword: Boolean(cfg.pass),
  };
}

export function sanitizeEmailHeaderValue(value: string, maxLen = 200): string {
  return value.replace(/[\r\n\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

const NOREPLY_LOCAL_RE =
  /(?:^|[._+-])(no[-_]?reply|do[-_]?not[-_]?reply|mailer[-_]?daemon|postmaster|bounces?|notifications?|automated|autoreply)(?:$|[._+-])/i;

export function isAutoReplyCandidateBlocked(params: {
  senderEmail: string;
  ownEmail: string;
  headers?: Record<string, string>;
}): { skip: boolean; reason?: string } {
  const sender = sanitizeEmailHeaderValue(params.senderEmail, 320).toLowerCase();
  const own = sanitizeEmailHeaderValue(params.ownEmail, 320).toLowerCase();

  if (!sender || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sender)) {
    return { skip: true, reason: 'invalid_sender' };
  }
  if (own && sender === own) {
    return { skip: true, reason: 'self_sender' };
  }

  const localPart = sender.split('@')[0] || '';
  if (NOREPLY_LOCAL_RE.test(localPart)) {
    return { skip: true, reason: 'automated_sender' };
  }

  const hdrs = params.headers || {};
  const normalizedHdrs: Record<string, string> = {};
  for (const [k, v] of Object.entries(hdrs)) {
    normalizedHdrs[k.toLowerCase()] = String(v || '').trim();
  }

  const autoSubmitted = (normalizedHdrs['auto-submitted'] || '').toLowerCase();
  if (autoSubmitted && autoSubmitted !== 'no') {
    return { skip: true, reason: 'auto_submitted' };
  }

  const xAutoSuppress = (normalizedHdrs['x-auto-response-suppress'] || '').toLowerCase();
  if (/\b(all|oof|dr)\b/.test(xAutoSuppress)) {
    return { skip: true, reason: 'auto_response_suppressed' };
  }

  if (normalizedHdrs['x-autoreply'] || normalizedHdrs['x-autorespond']) {
    return { skip: true, reason: 'x_autoreply' };
  }

  const precedence = (normalizedHdrs['precedence'] || '').toLowerCase();
  if (/^(bulk|junk|list|auto_reply|auto-reply)$/.test(precedence)) {
    return { skip: true, reason: 'bulk_precedence' };
  }

  if (normalizedHdrs['list-id'] || normalizedHdrs['list-unsubscribe']) {
    return { skip: true, reason: 'mailing_list' };
  }

  return { skip: false };
}

export function buildReplyDedupeKey(windowKey: string, senderEmail: string): string {
  return `${windowKey}::${senderEmail.trim().toLowerCase()}`;
}

export function hasRecentlyReplied(windowKey: string, senderEmail: string, nowMs = Date.now()): boolean {
  const key = buildReplyDedupeKey(windowKey, senderEmail);
  const ts = repliedSendersCache.get(key);
  if (!ts) return false;
  if (nowMs - ts > REPLIED_TTL_MS) {
    repliedSendersCache.delete(key);
    return false;
  }
  return true;
}

export function markSenderReplied(windowKey: string, senderEmail: string, nowMs = Date.now()): void {
  for (const [k, ts] of repliedSendersCache.entries()) {
    if (nowMs - ts > REPLIED_TTL_MS) repliedSendersCache.delete(k);
  }
  while (repliedSendersCache.size >= MAX_REPLIED_CACHE) {
    const oldest = repliedSendersCache.keys().next().value;
    if (!oldest) break;
    repliedSendersCache.delete(oldest);
  }
  repliedSendersCache.set(buildReplyDedupeKey(windowKey, senderEmail), nowMs);
}

export function parseRawHeadersBlock(rawHeaders: string): Record<string, string> {
  const result: Record<string, string> = {};
  const unfolded = rawHeaders.replace(/\r?\n[ \t]+/g, ' ');
  for (const line of unfolded.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const val = line.slice(idx + 1).trim();
    if (key) result[key] = val;
  }
  return result;
}

export async function testImapSmtpConnection(
  env: Record<string, string | undefined> = process.env
): Promise<{ ok: boolean; imapOk: boolean; smtpOk: boolean; mailboxExists?: number; user: string }> {
  const cfg = resolveImapSmtpConfigFromEnv(env);
  if (!cfg.imapHost || !cfg.smtpHost || !cfg.user || !cfg.pass) {
    throw new Error(
      'Configuration IMAP/SMTP incomplète (MAIL_IMAP_HOST, MAIL_SMTP_HOST, MAIL_USER, MAIL_PASS requis dans .env).'
    );
  }
  const safeImapHost = validateMailHost(cfg.imapHost);
  const safeSmtpHost = validateMailHost(cfg.smtpHost);

  const imap = new ImapFlow({
    host: safeImapHost,
    port: cfg.imapPort,
    secure: cfg.imapSecure,
    auth: { user: cfg.user, pass: cfg.pass },
    logger: false,
  });

  let mailboxExists: number | undefined;
  try {
    await imap.connect();
    const status = await imap.status('INBOX', { messages: true });
    mailboxExists = status && typeof status.messages === 'number' ? status.messages : undefined;
  } catch (err: any) {
    throw new Error(formatMailConnectionError('IMAP', err));
  } finally {
    await imap.logout().catch(() => {});
  }

  const transporter = nodemailer.createTransport({
    host: safeSmtpHost,
    port: cfg.smtpPort,
    secure: cfg.smtpSecure,
    auth: { user: cfg.user, pass: cfg.pass },
  });
  try {
    await transporter.verify();
  } catch (err: any) {
    throw new Error(formatMailConnectionError('SMTP', err));
  }

  return {
    ok: true,
    imapOk: true,
    smtpOk: true,
    mailboxExists,
    user: cfg.user,
  };
}

export function formatMailConnectionError(protocol: 'IMAP' | 'SMTP', err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || '');
  const lower = raw.toLowerCase();
  if (lower.includes('login is disabled') || lower.includes('logindisabled')) {
    return `Authentification ${protocol} désactivée par le serveur (${raw}). Microsoft 365 / Exchange Online et Outlook.com désactivent la connexion ${protocol} par mot de passe (Basic Auth / LOGINDISABLED). Utilisez un compte/serveur autorisant l'authentification ${protocol} classique (ex. Gmail/OVH/Infomaniak avec mot de passe d'application) ou passez par Microsoft Graph OAuth (Entra ID) / Power Automate.`;
  }
  if (
    lower.includes('5.7.139') ||
    lower.includes('basicauth') ||
    lower.includes('smtpclientauthentication is disabled') ||
    lower.includes('authenticate failed') ||
    lower.includes('authentication unsuccessful') ||
    lower.includes('login failed')
  ) {
    return `Authentification ${protocol} refusée (${raw}). Vérifiez vos identifiants, utilisez un mot de passe d'application si la double authentification (MFA) est active, ou vérifiez que votre administrateur Microsoft 365 autorise l'authentification ${protocol} classique.`;
  }
  return `Échec de connexion ${protocol} : ${raw || 'erreur inconnue'}`;
}

export interface ImapSyncResult {
  ok: boolean;
  mode: 'imap';
  action: 'processed' | 'inactive' | 'dry_run';
  shouldBeActive: boolean;
  matchedTrigger: string | null;
  checkedCount: number;
  sentCount: number;
  skippedCount: number;
  renderedText: string;
  accountEmail: string;
}

export async function syncImapSmtpAutoReplies(params: {
  now: Date;
  availability: AvailabilityResult;
  schedule: ScheduleConfig;
  events: CalendarEvent[];
  profile: Partial<UserProfile>;
  config: OutlookOooConfig;
  timeZone: string;
  dryRun?: boolean;
  env?: Record<string, string | undefined>;
}): Promise<ImapSyncResult> {
  const {
    now,
    availability,
    schedule,
    events,
    profile,
    config,
    timeZone,
    dryRun = false,
    env = process.env,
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

  const cfg = resolveImapSmtpConfigFromEnv(env);
  if (!built.shouldBeActive) {
    return {
      ok: true,
      mode: 'imap',
      action: 'inactive',
      shouldBeActive: false,
      matchedTrigger: null,
      checkedCount: 0,
      sentCount: 0,
      skippedCount: 0,
      renderedText: built.renderedText,
      accountEmail: cfg.user,
    };
  }

  if (!cfg.imapHost || !cfg.smtpHost || !cfg.user || !cfg.pass) {
    throw new Error(
      'Variables IMAP/SMTP manquantes (MAIL_IMAP_HOST, MAIL_SMTP_HOST, MAIL_USER, MAIL_PASS).'
    );
  }

  const safeImapHost = validateMailHost(cfg.imapHost);
  const safeSmtpHost = validateMailHost(cfg.smtpHost);

  if (dryRun) {
    return {
      ok: true,
      mode: 'imap',
      action: 'dry_run',
      shouldBeActive: true,
      matchedTrigger: built.matchedTrigger,
      checkedCount: 0,
      sentCount: 0,
      skippedCount: 0,
      renderedText: built.renderedText,
      accountEmail: cfg.user,
    };
  }

  const imap = new ImapFlow({
    host: safeImapHost,
    port: cfg.imapPort,
    secure: cfg.imapSecure,
    auth: { user: cfg.user, pass: cfg.pass },
    logger: false,
  });

  const transporter = nodemailer.createTransport({
    host: safeSmtpHost,
    port: cfg.smtpPort,
    secure: cfg.smtpSecure,
    auth: { user: cfg.user, pass: cfg.pass },
  });

  const windowKey = `${built.matchedTrigger || 'away'}:${availability.nextChangeDate ? availability.nextChangeDate.toISOString() : 'open'}`;
  const sinceDate = new Date(now.getTime() - cfg.lookbackMinutes * 60_000);
  let checkedCount = 0;
  let sentCount = 0;
  let skippedCount = 0;

  try {
    await imap.connect();
    const lock = await imap.getMailboxLock('INBOX');
    try {
      const uidsResult = await imap.search(
        { seen: false, answered: false, since: sinceDate },
        { uid: true }
      );
      const uids = Array.isArray(uidsResult) ? uidsResult.slice(-25) : [];

      for (const uid of uids) {
        checkedCount++;
        const msg = await imap.fetchOne(
          String(uid),
          { uid: true, envelope: true, flags: true, headers: true },
          { uid: true }
        );
        if (!msg) {
          skippedCount++;
          continue;
        }
        if (msg.flags?.has('\\Answered') || msg.flags?.has('\\Draft')) {
          skippedCount++;
          continue;
        }

        const senderEmail = sanitizeEmailHeaderValue(msg.envelope?.from?.[0]?.address || '', 320);
        const rawHdr = msg.headers ? msg.headers.toString('utf8') : '';
        const parsedHeaders = parseRawHeadersBlock(rawHdr);

        const blocked = isAutoReplyCandidateBlocked({
          senderEmail,
          ownEmail: cfg.user,
          headers: parsedHeaders,
        });
        if (blocked.skip || hasRecentlyReplied(windowKey, senderEmail, now.getTime())) {
          skippedCount++;
          continue;
        }

        const origSubject = sanitizeEmailHeaderValue(msg.envelope?.subject || '', 140);
        const replySubject = sanitizeEmailHeaderValue(
          origSubject
            ? `${cfg.subjectPrefix} : ${origSubject}`
            : `${cfg.subjectPrefix} : ${built.variables.statut}`,
          200
        );
        const replyHtml = formatReplyMessageHtml(built.renderedText);
        const origMsgId = sanitizeEmailHeaderValue(msg.envelope?.messageId || '', 250);

        await transporter.sendMail({
          from: sanitizeEmailHeaderValue(cfg.from || cfg.user, 320),
          to: senderEmail,
          subject: replySubject,
          text: built.renderedText,
          html: replyHtml,
          ...(origMsgId ? { inReplyTo: origMsgId, references: origMsgId } : {}),
          headers: {
            'Auto-Submitted': 'auto-replied',
            'X-Auto-Response-Suppress': 'All',
            Precedence: 'auto_reply',
          },
        });

        await imap.messageFlagsAdd(String(uid), ['\\Answered'], { uid: true });
        markSenderReplied(windowKey, senderEmail, now.getTime());
        sentCount++;
      }
    } finally {
      lock.release();
    }
  } finally {
    await imap.logout().catch(() => {});
  }

  return {
    ok: true,
    mode: 'imap',
    action: 'processed',
    shouldBeActive: true,
    matchedTrigger: built.matchedTrigger,
    checkedCount,
    sentCount,
    skippedCount,
    renderedText: built.renderedText,
    accountEmail: cfg.user,
  };
}
