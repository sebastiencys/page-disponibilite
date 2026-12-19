import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateMailHost,
  sanitizeEmailHeaderValue,
  isAutoReplyCandidateBlocked,
  hasRecentlyReplied,
  markSenderReplied,
  parseRawHeadersBlock,
  getImapSmtpSummary,
  formatMailConnectionError,
} from './imapResponder.ts';

test('validateMailHost allows valid public mail hosts and rejects private/loopback SSRF targets', () => {
  assert.equal(validateMailHost('outlook.office365.com'), 'outlook.office365.com');
  assert.equal(validateMailHost('smtp.office365.com'), 'smtp.office365.com');

  assert.throws(() => validateMailHost('localhost'));
  assert.throws(() => validateMailHost('127.0.0.1'));
  assert.throws(() => validateMailHost('169.254.169.254'));
  assert.throws(() => validateMailHost('10.0.0.5'));
  assert.throws(() => validateMailHost('192.168.1.10'));
  assert.throws(() => validateMailHost('::1'));
});

test('sanitizeEmailHeaderValue strips CR/LF to prevent email header injection', () => {
  assert.equal(
    sanitizeEmailHeaderValue('Test\r\nBcc: attacker@evil.com'),
    'Test Bcc: attacker@evil.com'
  );
});

test('isAutoReplyCandidateBlocked skips self, noreply, mailing lists, and Auto-Submitted messages', () => {
  assert.equal(
    isAutoReplyCandidateBlocked({ senderEmail: 'me@company.com', ownEmail: 'me@company.com' }).skip,
    true
  );
  assert.equal(
    isAutoReplyCandidateBlocked({ senderEmail: 'no-reply@service.com', ownEmail: 'me@company.com' }).skip,
    true
  );
  assert.equal(
    isAutoReplyCandidateBlocked({
      senderEmail: 'colleague@client.com',
      ownEmail: 'me@company.com',
      headers: { 'Auto-Submitted': 'auto-replied' },
    }).skip,
    true
  );
  assert.equal(
    isAutoReplyCandidateBlocked({
      senderEmail: 'newsletter@vendor.com',
      ownEmail: 'me@company.com',
      headers: { 'List-Unsubscribe': '<mailto:unsub@vendor.com>' },
    }).skip,
    true
  );
  assert.equal(
    isAutoReplyCandidateBlocked({
      senderEmail: 'client@example.com',
      ownEmail: 'me@company.com',
      headers: { 'Auto-Submitted': 'no' },
    }).skip,
    false
  );
});

test('parseRawHeadersBlock unfolds multiline headers and dedupe window tracks replied senders', () => {
  const parsed = parseRawHeadersBlock(
    'Subject: Hello\r\nList-Unsubscribe:\r\n <mailto:unsub@list.com>\r\nAuto-Submitted: auto-generated'
  );
  assert.equal(parsed['auto-submitted'], 'auto-generated');
  assert.equal(parsed['list-unsubscribe'], '<mailto:unsub@list.com>');

  const winKey = 'holiday:2026-12-21T07:30:00.000Z';
  assert.equal(hasRecentlyReplied(winKey, 'bob@example.com', 1000), false);
  markSenderReplied(winKey, 'bob@example.com', 1000);
  assert.equal(hasRecentlyReplied(winKey, 'BOB@example.com', 2000), true);
  assert.equal(hasRecentlyReplied('other-window', 'bob@example.com', 2000), false);
});

test('getImapSmtpSummary never leaks MAIL_PASS', () => {
  const summary = getImapSmtpSummary({
    MAIL_IMAP_HOST: 'outlook.office365.com',
    MAIL_SMTP_HOST: 'smtp.office365.com',
    MAIL_USER: 'alice@company.com',
    MAIL_PASS: 'ultra-secret-pass',
  });
  assert.equal(summary.configured, true);
  assert.equal(summary.hasPassword, true);
  assert.equal((summary as any).pass, undefined);
  assert.equal(JSON.stringify(summary).includes('ultra-secret-pass'), false);
});

test('formatMailConnectionError provides actionable French guidance for M365 Basic Auth / MFA errors', () => {
  const loginDisabled = formatMailConnectionError('IMAP', new Error('Login is disabled'));
  assert.ok(loginDisabled.includes('LOGINDISABLED'));
  assert.ok(loginDisabled.includes('Microsoft Graph OAuth'));

  const m365 = formatMailConnectionError(
    'SMTP',
    new Error('535 5.7.139 Authentication unsuccessful, SmtpClientAuthentication is disabled')
  );
  assert.ok(m365.includes('mot de passe d\'application'));
  assert.ok(m365.includes('Microsoft 365'));

  const generic = formatMailConnectionError('IMAP', new Error('ETIMEDOUT'));
  assert.equal(generic, 'Échec de connexion IMAP : ETIMEDOUT');
});
