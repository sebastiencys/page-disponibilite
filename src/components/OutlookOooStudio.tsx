import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  MailCheck,
  RefreshCw,
  Copy,
  Check,
  ExternalLink,
  LogOut,
  Power,
  Send,
  CalendarClock,
  Tag,
  ShieldCheck,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Sparkles,
  FileCode,
  Clock,
  Workflow,
  Server,
  Cloud,
  CheckCircle2,
  SlidersHorizontal,
  Rss,
  Upload,
  Download,
  Code2,
  Eye,
  X,
} from 'lucide-react';
import type { UserProfile } from '../lib/availability.ts';
import {
  DEFAULT_OUTLOOK_OOO_CONFIG,
  DEFAULT_OUTLOOK_OOO_TEMPLATE_FR,
  DEFAULT_OUTLOOK_OOO_TEMPLATE_EN,
  OUTLOOK_OOO_TRIGGER_ENV_KEYS,
  isHtmlOutlookTemplate,
  sanitizeOutlookEmailHtml,
  appendHtmlSignatureToTemplate,
  formatReplyMessageHtml,
  buildOutlookOooRssXml,
  normalizeEveCutoffMode,
  normalizeEveCutoffTime,
  type OutlookOooConfig,
  type OutlookOooTrigger,
  type OutlookExternalAudience,
  type OutlookDeliveryMode,
  type OutlookBusyFilter,
  type OutlookEveCutoffMode,
  type GraphAutomaticRepliesSetting,
  type OutlookTemplateVariables,
} from '../lib/outlookOoo.ts';
import { copyTextToClipboard } from '../lib/clipboard.ts';

interface OutlookOooStudioProps {
  profile: UserProfile;
  timezone: string;
  appBaseUrl: string;
  studioToken: string;
}

interface OutlookConnectionState {
  oauthAppConfigured: boolean;
  connected: boolean;
  source: 'oauth_session' | 'env' | 'none';
  accountEmail: string;
  accountName: string;
  hasRefreshToken: boolean;
  redirectUri: string;
  hasCronSecret: boolean;
}

interface ImapConnectionState {
  configured: boolean;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  user: string;
  from: string;
  hasPassword: boolean;
}

interface PowerAutomateEvaluatePayload {
  ok: boolean;
  active: boolean;
  matchedTrigger: OutlookOooTrigger | null;
  availabilityStatus: string;
  statusTitle: string;
  reason: string;
  returnDate: string | null;
  returnDateText: string;
  returnDateShort: string;
  returnTimeText: string;
  returnCombined: string;
  replySubject: string;
  replyText: string;
  replyHtml: string;
  internalReplyText: string;
  internalReplyHtml: string;
  externalAudience: OutlookExternalAudience;
  scheduledStartUtc: string | null;
  scheduledEndUtc: string | null;
  timezone: string;
  evaluatedAt: string;
}

interface OutlookPreviewState {
  shouldBeActive: boolean;
  matchedTrigger: OutlookOooTrigger | null;
  isHtml?: boolean;
  renderedText: string;
  renderedInternalText: string;
  renderedHtml?: string;
  renderedInternalHtml?: string;
  autoOffAtUtc?: string | null;
  autoOffAtText?: string | null;
  variables: OutlookTemplateVariables;
  payload: GraphAutomaticRepliesSetting;
}

const TRIGGER_OPTIONS: Array<{
  id: OutlookOooTrigger;
  label: string;
  desc: string;
}> = [
  {
    id: 'holiday',
    label: 'Congés / Jours fériés',
    desc: 'Événements [Congés], [Férié] ou fermetures (coupé dès la fin de la veille de reprise)',
  },
  {
    id: 'day_off',
    label: 'Jours off',
    desc: 'Jours de semaine non travaillés (coupé dès la fin de la veille de reprise)',
  },
  {
    id: 'off_hours',
    label: 'Hors horaires & Week-end',
    desc: 'Soirs, matins ou week-ends hors plages d’ouverture',
  },
  {
    id: 'lunch',
    label: 'Pause déjeuner / Pause',
    desc: 'Pendant la pause déjeuner configurée',
  },
  {
    id: 'busy',
    label: 'En réunion / Rendez-vous',
    desc: 'Événements marqués Occupé dans l’agenda',
  },
  {
    id: 'dnd',
    label: 'Ne pas déranger',
    desc: 'Forçage manuel Ne pas déranger',
  },
];

const DELIVERY_MODES: Array<{
  id: OutlookDeliveryMode;
  title: string;
  subtitle: string;
  badge?: string;
}> = [
  {
    id: 'powerautomate',
    title: 'Power Automate',
    subtitle: 'Microsoft 365 (RSS ou HTTP)',
  },
  {
    id: 'graph',
    title: 'Microsoft Graph (OAuth)',
    subtitle: 'Connexion directe au compte',
  },
  {
    id: 'imap',
    title: 'IMAP / SMTP',
    subtitle: 'Boîte mail standard (.env)',
  },
];

const TEMPLATE_TAGS: Array<{ tag: string; label: string }> = [
  { tag: '{{date_reprise}}', label: 'Date complète' },
  { tag: '{{heure_reprise}}', label: 'Heure reprise' },
  { tag: '{{reprise}}', label: 'Date + heure' },
  { tag: '{{date_reprise_courte}}', label: 'Date JJ/MM/AAAA' },
  { tag: '{{jour_reprise}}', label: 'Jour semaine' },
  { tag: '{{date_du_jour}}', label: 'Date du jour' },
  { tag: '{{heure_actuelle}}', label: 'Heure actuelle' },
  { tag: '{{statut}}', label: 'Statut DispoLive' },
  { tag: '{{motif}}', label: 'Motif agenda' },
  { tag: '{{nom}}', label: 'Nom complet' },
  { tag: '{{prenom}}', label: 'Prénom' },
  { tag: '{{nom_famille}}', label: 'Nom' },
  { tag: '{{poste}}', label: 'Poste' },
  { tag: '{{entreprise}}', label: 'Entreprise' },
  { tag: '{{email}}', label: 'E-mail' },
  { tag: '{{lien_agenda}}', label: 'Lien agenda' },
];

const TEMPLATE_TABS: Array<{ id: 'default' | OutlookOooTrigger; shortLabel: string; label: string }> = [
  { id: 'default', shortLabel: 'Par défaut', label: 'Modèle par défaut (tous les motifs sans message dédié)' },
  { id: 'holiday', shortLabel: 'Congés', label: 'Congés / Jours fériés' },
  { id: 'day_off', shortLabel: 'Jours off', label: 'Jours off en semaine' },
  { id: 'off_hours', shortLabel: 'Hors hor.', label: 'Hors horaires & Week-end' },
  { id: 'lunch', shortLabel: 'Pause', label: 'Pause déjeuner / Pause' },
  { id: 'busy', shortLabel: 'Réunion', label: 'En réunion / Rendez-vous' },
  { id: 'dnd', shortLabel: 'NPD', label: 'Ne pas déranger' },
];

function computeConfigDriftItems(
  studio: OutlookOooConfig,
  server: OutlookOooConfig | null
): string[] {
  if (!server) return [];
  const diffs: string[] = [];

  if (studio.enabled !== server.enabled) {
    diffs.push(
      `OUTLOOK_OOO_ENABLED (${studio.enabled ? 'true' : 'false'} ici vs ${server.enabled ? 'true' : 'false'} sur le serveur)`
    );
  }
  if (studio.deliveryMode !== server.deliveryMode) {
    diffs.push(`OUTLOOK_OOO_MODE (${studio.deliveryMode} ici vs ${server.deliveryMode} sur le serveur)`);
  }
  const sTrig = [...studio.triggers].sort();
  const eTrig = [...server.triggers].sort();
  if (sTrig.join(',') !== eTrig.join(',')) {
    const missingOnServer = sTrig.filter(t => !eTrig.includes(t));
    if (missingOnServer.length > 0) {
      diffs.push(`OUTLOOK_OOO_TRIGGERS (${missingOnServer.join(', ')} absent de la config serveur)`);
    } else {
      diffs.push(`OUTLOOK_OOO_TRIGGERS (${studio.triggers.join(',')} ici vs ${server.triggers.join(',')} sur le serveur)`);
    }
  }
  if (studio.externalAudience !== server.externalAudience) {
    diffs.push(`OUTLOOK_OOO_EXTERNAL_AUDIENCE (${studio.externalAudience} vs ${server.externalAudience})`);
  }
  if (
    studio.busyFilter !== server.busyFilter ||
    (studio.busyFilter === 'min_hours' && studio.busyMinHours !== server.busyMinHours)
  ) {
    diffs.push('OUTLOOK_OOO_BUSY_FILTER / OUTLOOK_OOO_BUSY_MIN_HOURS modifié');
  }
  const sCutoff = normalizeEveCutoffMode(studio.eveCutoffMode);
  const eCutoff = normalizeEveCutoffMode(server.eveCutoffMode);
  if (
    sCutoff !== eCutoff ||
    (sCutoff === 'fixed_time' &&
      normalizeEveCutoffTime(studio.eveCutoffTime) !== normalizeEveCutoffTime(server.eveCutoffTime))
  ) {
    diffs.push('OUTLOOK_OOO_CUTOFF_MODE / OUTLOOK_OOO_CUTOFF_TIME modifié');
  }
  if ((studio.template || '').trim() !== (server.template || '').trim()) {
    diffs.push('OUTLOOK_OOO_TEMPLATE modifié (à réexporter vers Vercel en b64: si HTML)');
  }
  if ((studio.internalTemplate || '').trim() !== (server.internalTemplate || '').trim()) {
    diffs.push('OUTLOOK_OOO_INTERNAL_TEMPLATE modifié');
  }
  for (const [trigger, envKey] of Object.entries(OUTLOOK_OOO_TRIGGER_ENV_KEYS) as Array<
    [OutlookOooTrigger, string]
  >) {
    const sv = (studio.triggerTemplates?.[trigger] || '').trim();
    const ev = (server.triggerTemplates?.[trigger] || '').trim();
    if (sv !== ev) {
      diffs.push(`${envKey} modifié`);
    }
  }
  return diffs;
}

function buildConfigSignature(cfg: OutlookOooConfig, rawTestTime: string): string {
  return JSON.stringify({
    enabled: cfg.enabled,
    deliveryMode: cfg.deliveryMode,
    triggers: cfg.triggers,
    busyFilter: cfg.busyFilter,
    busyMinHours: cfg.busyMinHours,
    eveCutoffMode: normalizeEveCutoffMode(cfg.eveCutoffMode),
    eveCutoffTime: normalizeEveCutoffTime(cfg.eveCutoffTime),
    template: cfg.template,
    internalTemplate: cfg.internalTemplate || '',
    triggerTemplates: cfg.triggerTemplates || {},
    externalAudience: cfg.externalAudience,
    lang: cfg.lang || 'fr',
    testTime: rawTestTime,
  });
}

function formatDateTimeLocal(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

function formatGraphDateTimeInTimezone(
  rawDateTime: string,
  sourceTimeZone: string | undefined,
  targetTimeZone: string
): string {
  const trimmed = rawDateTime.trim();
  if (!trimmed) return rawDateTime;
  const isUtc = !sourceTimeZone || sourceTimeZone.toUpperCase() === 'UTC';
  const hasOffset = /[zZ]|[+-]\d{2}:?\d{2}$/.test(trimmed);
  const parsed = new Date(isUtc && !hasOffset ? `${trimmed}Z` : trimmed);
  if (Number.isNaN(parsed.getTime())) return rawDateTime;
  try {
    const parts = new Intl.DateTimeFormat('fr-FR', {
      timeZone: targetTimeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(parsed);
    const get = (type: string) => parts.find(p => p.type === type)?.value || '';
    const hour = get('hour') === '24' ? '00' : get('hour');
    return `${get('day')}/${get('month')}/${get('year')} à ${hour}:${get('minute')}`;
  } catch {
    return `${rawDateTime} ${sourceTimeZone || 'UTC'}`;
  }
}

export const OutlookOooStudio: React.FC<OutlookOooStudioProps> = ({
  profile,
  timezone,
  appBaseUrl,
  studioToken,
}) => {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [testingImap, setTestingImap] = useState(false);
  const [testingPa, setTestingPa] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [config, setConfig] = useState<OutlookOooConfig>(DEFAULT_OUTLOOK_OOO_CONFIG);
  const [serverConfig, setServerConfig] = useState<OutlookOooConfig | null>(null);
  const [activeTemplateTab, setActiveTemplateTab] = useState<'default' | OutlookOooTrigger>('default');
  const [showPreviewModal, setShowPreviewModal] = useState(false);
  const previewCloseButtonRef = useRef<HTMLButtonElement | null>(null);
  const previewPrevFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!showPreviewModal) return;
    previewPrevFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusTimer = window.setTimeout(() => {
      previewCloseButtonRef.current?.focus();
    }, 0);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowPreviewModal(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = prevOverflow;
      previewPrevFocusRef.current?.focus();
    };
  }, [showPreviewModal]);
  const [connection, setConnection] = useState<OutlookConnectionState>({
    oauthAppConfigured: false,
    connected: false,
    source: 'none',
    accountEmail: '',
    accountName: '',
    hasRefreshToken: false,
    redirectUri: `${appBaseUrl || (typeof window !== 'undefined' ? window.location.origin : '')}/api/outlook-oauth/callback`,
    hasCronSecret: false,
  });
  const [imapConnection, setImapConnection] = useState<ImapConnectionState>({
    configured: false,
    imapHost: '',
    imapPort: 993,
    smtpHost: '',
    smtpPort: 587,
    user: '',
    from: '',
    hasPassword: false,
  });
  const [imapTestInfo, setImapTestInfo] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [powerAutomatePayload, setPowerAutomatePayload] =
    useState<PowerAutomateEvaluatePayload | null>(null);
  const [paLiveResult, setPaLiveResult] = useState<PowerAutomateEvaluatePayload | null>(null);
  const [rssFeed, setRssFeed] = useState<{
    configured: boolean;
    source: 'env' | 'derived' | 'none';
    path: string;
  }>({
    configured: false,
    source: 'none',
    path: '/api/outlook-ooo/feed.xml',
  });
  const [testingRss, setTestingRss] = useState(false);
  const [rssTestResult, setRssTestResult] = useState<{
    title: string;
    description: string;
    rawXml: string;
  } | null>(null);

  const [preview, setPreview] = useState<OutlookPreviewState | null>(null);
  const [availabilityStatus, setAvailabilityStatus] = useState<{
    status: string;
    title: string;
    subtitle: string;
  } | null>(null);
  const [mailboxSetting, setMailboxSetting] = useState<GraphAutomaticRepliesSetting | null>(null);
  const [mailboxError, setMailboxError] = useState<string | null>(null);

  const [testTimeInput, setTestTimeInput] = useState<string>(() =>
    formatDateTimeLocal(new Date())
  );
  const [isCustomTestTime, setIsCustomTestTime] = useState<boolean>(false);
  const [showInternalEditor, setShowInternalEditor] = useState(false);
  const [showAzureGuide, setShowAzureGuide] = useState(false);
  const [powerAutomateMethod, setPowerAutomateMethod] = useState<'rss' | 'http'>('rss');
  const [showRssGuide, setShowRssGuide] = useState(false);
  const [showRssRawXml, setShowRssRawXml] = useState(false);
  const [showPowerAutomateGuide, setShowPowerAutomateGuide] = useState(false);
  const [showImapGuide, setShowImapGuide] = useState(false);
  const [showPaRawJson, setShowPaRawJson] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [envExport, setEnvExport] = useState<string>('');
  const [loadingEnvExport, setLoadingEnvExport] = useState(false);

  const templateRef = useRef<HTMLTextAreaElement | null>(null);
  const htmlImportInputRef = useRef<HTMLInputElement | null>(null);
  const htmlImportModeRef = useRef<'replace' | 'signature'>('replace');
  const [previewViewMode, setPreviewViewMode] = useState<'visual' | 'html'>('visual');
  const popupTimerRef = useRef<number | null>(null);
  const testTimeRef = useRef<string>('');
  const isCustomTestTimeRef = useRef<boolean>(false);
  const lastSyncedSignatureRef = useRef<string>('');
  const previewReqIdRef = useRef<number>(0);

  testTimeRef.current = testTimeInput;
  isCustomTestTimeRef.current = isCustomTestTime;
  const effectiveTestTime = isCustomTestTime ? testTimeInput : '';

  const authHeaders = useCallback(
    (extra: Record<string, string> = {}): Record<string, string> => ({
      ...(studioToken ? { Authorization: `Bearer ${studioToken}` } : {}),
      ...extra,
    }),
    [studioToken]
  );

  const toTestTimeIso = (rawLocal: string): string | undefined => {
    if (!rawLocal.trim()) return undefined;
    const d = new Date(rawLocal);
    return isNaN(d.getTime()) ? undefined : d.toISOString();
  };

  const fetchStatusAndPreview = useCallback(
    async (opts?: { fetchMailbox?: boolean; customTestTime?: string }) => {
      try {
        const effectiveTime =
          opts?.customTestTime ?? (isCustomTestTimeRef.current ? testTimeRef.current : '');
        const params = new URLSearchParams();
        if (opts?.fetchMailbox) params.set('fetchMailbox', '1');
        const iso = toTestTimeIso(effectiveTime);
        if (iso) params.set('testTime', iso);

        const res = await fetch(`/api/outlook-ooo?${params.toString()}`, {
          headers: authHeaders(),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Impossible de charger la configuration Outlook');
        }
        if (data.config) {
          lastSyncedSignatureRef.current = buildConfigSignature(data.config, effectiveTime);
          setConfig(data.config);
        }
        if (data.serverConfig) {
          setServerConfig(data.serverConfig);
        }
        if (data.connection) setConnection(data.connection);
        if (data.imapConnection) setImapConnection(data.imapConnection);
        if (data.rssFeed) setRssFeed(data.rssFeed);
        if (data.preview) setPreview(data.preview);
        if (data.powerAutomatePayload) setPowerAutomatePayload(data.powerAutomatePayload);
        if (data.availability) setAvailabilityStatus(data.availability);
        if (data.mailboxSetting !== undefined) setMailboxSetting(data.mailboxSetting);
        setMailboxError(data.mailboxError || null);
      } catch (err: any) {
        setErrorMsg(err?.message || 'Erreur lors du chargement Outlook');
      } finally {
        setLoading(false);
      }
    },
    [authHeaders]
  );

  useEffect(() => {
    void fetchStatusAndPreview({ fetchMailbox: false });
  }, [fetchStatusAndPreview]);

  // Keep default simulator input synced with the current minute when not manually overridden
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (isCustomTestTimeRef.current) return;
      const nowStr = formatDateTimeLocal(new Date());
      setTestTimeInput(prev => (prev === nowStr || prev === '' ? prev : nowStr));
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  // Listen for OAuth popup completion via window.postMessage
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'OUTLOOK_OAUTH_SUCCESS') {
        if (popupTimerRef.current) {
          window.clearInterval(popupTimerRef.current);
          popupTimerRef.current = null;
        }
        setConnecting(false);
        setErrorMsg(null);
        setSuccessMsg('Compte Outlook connecté avec succès.');
        void fetchStatusAndPreview({ fetchMailbox: true });
      } else if (msg.type === 'OUTLOOK_OAUTH_ERROR') {
        if (popupTimerRef.current) {
          window.clearInterval(popupTimerRef.current);
          popupTimerRef.current = null;
        }
        setConnecting(false);
        setErrorMsg(typeof msg.error === 'string' ? msg.error : 'La connexion Outlook a échoué.');
      }
    };

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      if (popupTimerRef.current) {
        window.clearInterval(popupTimerRef.current);
      }
    };
  }, [fetchStatusAndPreview]);

  const handleConnectOutlook = async () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setConnecting(true);
    try {
      const res = await fetch('/api/outlook-oauth/url', {
        headers: authHeaders(),
      });
      const data = await res.json();
      if (!res.ok || !data.url) {
        throw new Error(data.error || 'Impossible d’initier la connexion Outlook');
      }
      const popup = window.open(
        data.url,
        'dispolive_outlook_oauth',
        'width=600,height=700,noopener=no,noreferrer=no'
      );
      if (!popup) {
        setConnecting(false);
        setErrorMsg(
          'Votre navigateur a bloqué la fenêtre popup. Autorisez les popups pour ce site puis réessayez.'
        );
        return;
      }

      if (popupTimerRef.current) window.clearInterval(popupTimerRef.current);
      popupTimerRef.current = window.setInterval(() => {
        if (popup.closed) {
          if (popupTimerRef.current) {
            window.clearInterval(popupTimerRef.current);
            popupTimerRef.current = null;
          }
          setConnecting(false);
          void fetchStatusAndPreview({ fetchMailbox: true });
        }
      }, 600);
    } catch (err: any) {
      setConnecting(false);
      setErrorMsg(err?.message || 'Erreur lors de la connexion Microsoft');
    }
  };

  const handleDisconnectOutlook = async () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await fetch('/api/outlook-oauth/session', {
        method: 'DELETE',
        headers: authHeaders(),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Déconnexion impossible');
      setMailboxSetting(null);
      setEnvExport('');
      setSuccessMsg('Session Outlook déconnectée.');
      await fetchStatusAndPreview();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erreur de déconnexion');
    }
  };

  const postOutlookAction = useCallback(
    async (
      action: 'preview' | 'save_config' | 'sync' | 'disable',
      nextConfig: OutlookOooConfig,
      customTestTime?: string
    ) => {
      const isSyncAction = action === 'sync' || action === 'disable';
      const isPreview = action === 'preview';
      const reqId = isPreview ? ++previewReqIdRef.current : previewReqIdRef.current;

      if (isSyncAction) setSyncing(true);
      else setSaving(true);

      setErrorMsg(null);
      if (isSyncAction || action === 'save_config') setSuccessMsg(null);

      try {
        const effectiveTime =
          customTestTime ?? (isCustomTestTimeRef.current ? testTimeRef.current : '');
        const res = await fetch('/api/outlook-ooo', {
          method: 'POST',
          headers: authHeaders({
            'Content-Type': 'application/json',
            'X-Requested-With': 'DispoLive-Studio',
          }),
          body: JSON.stringify({
            action,
            config: nextConfig,
            testTime: toTestTimeIso(effectiveTime),
            force: action === 'sync',
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Action Outlook impossible');
        }

        // Ignore superseded preview responses so old payloads never flicker over newer state
        if (isPreview && reqId !== previewReqIdRef.current) {
          return;
        }

        // CRITICAL: Never replace `config` state after `preview` — doing so creates a new object
        // reference that re-triggers the debounced preview effect in an endless loop.
        if (!isPreview && data.config) {
          lastSyncedSignatureRef.current = buildConfigSignature(data.config, effectiveTime);
          setConfig(data.config);
        }
        if (data.connection) setConnection(data.connection);
        if (data.imapConnection) setImapConnection(data.imapConnection);
        if (data.preview) setPreview(data.preview);
        if (data.powerAutomatePayload) {
          setPowerAutomatePayload(data.powerAutomatePayload);
          if (isPreview) {
            setRssTestResult(null);
            setPaLiveResult(null);
          }
        }
        if (data.availability) setAvailabilityStatus(data.availability);
        if (data.syncResult?.currentMailboxSetting) {
          setMailboxSetting(data.syncResult.currentMailboxSetting);
        }

        if (action === 'sync') {
          const sr = data.syncResult;
          if (sr?.mode === 'imap') {
            if (sr.action === 'processed') {
              setSuccessMsg(
                `IMAP/SMTP vérifié : ${sr.sentCount} réponse(s) envoyée(s) sur ${sr.checkedCount} message(s) récent(s) analysé(s).`
              );
            } else if (sr.action === 'inactive') {
              setSuccessMsg(
                'Statut actuel non ciblé par vos déclencheurs : aucune réponse IMAP envoyée.'
              );
            } else {
              setSuccessMsg('Simulation IMAP effectuée.');
            }
          } else if (sr?.mode === 'powerautomate') {
            setSuccessMsg(
              sr.shouldBeActive
                ? `Évaluation Power Automate actualisée : répondeur ACTIF (${sr.matchedTrigger}).`
                : 'Évaluation Power Automate actualisée : répondeur INACTIF.'
            );
          } else if (sr?.action === 'enabled') {
            setSuccessMsg('Répondeur automatique activé et mis à jour sur Outlook.');
          } else if (sr?.action === 'disabled') {
            setSuccessMsg(
              'Aucune indisponibilité ciblée en cours : répondeur désactivé sur Outlook.'
            );
          } else if (sr?.action === 'unchanged') {
            setSuccessMsg('Outlook est déjà à jour avec ce statut et ce message.');
          }
        } else if (action === 'disable') {
          setSuccessMsg('Répondeur automatique désactivé sur Outlook.');
        } else if (action === 'save_config') {
          setSuccessMsg('Réglages enregistrés pour cette session serveur.');
        }
      } catch (err: any) {
        if (!isPreview || reqId === previewReqIdRef.current) {
          setErrorMsg(err?.message || 'Erreur lors de l’opération Outlook');
        }
      } finally {
        if (!isPreview || reqId === previewReqIdRef.current) {
          setSaving(false);
          setSyncing(false);
        }
      }
    },
    [authHeaders]
  );

  const handleConfigChange = (updater: (prev: OutlookOooConfig) => OutlookOooConfig) => {
    setConfig(prev => updater(prev));
  };

  useEffect(() => {
    if (loading) return;
    const sig = buildConfigSignature(config, effectiveTestTime);
    if (sig === lastSyncedSignatureRef.current) return;

    const timer = window.setTimeout(() => {
      lastSyncedSignatureRef.current = sig;
      void postOutlookAction('preview', config, effectiveTestTime);
    }, 320);
    return () => window.clearTimeout(timer);
  }, [config, effectiveTestTime, loading, postOutlookAction]);

  const handleTestImapConnection = async () => {
    setTestingImap(true);
    setImapTestInfo(null);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/outlook-ooo', {
        method: 'POST',
        headers: authHeaders({
          'Content-Type': 'application/json',
          'X-Requested-With': 'DispoLive-Studio',
        }),
        body: JSON.stringify({ action: 'test_imap' }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Échec de connexion IMAP/SMTP');
      }
      if (data.imapConnection) setImapConnection(data.imapConnection);
      const count = data.testResult?.mailboxExists;
      setImapTestInfo({
        ok: true,
        message:
          typeof count === 'number'
            ? `Connexion IMAP & SMTP réussie (${data.testResult.user} · ${count} messages dans INBOX).`
            : `Connexion IMAP & SMTP réussie (${data.testResult?.user || 'compte vérifié'}).`,
      });
    } catch (err: any) {
      setImapTestInfo({
        ok: false,
        message: err?.message || 'Erreur lors du test IMAP/SMTP',
      });
    } finally {
      setTestingImap(false);
    }
  };

  const handleTestPowerAutomateEndpoint = async () => {
    setTestingPa(true);
    setErrorMsg(null);
    try {
      // Save current config first so the endpoint evaluates live settings from this session
      await fetch('/api/outlook-ooo', {
        method: 'POST',
        headers: authHeaders({
          'Content-Type': 'application/json',
          'X-Requested-With': 'DispoLive-Studio',
        }),
        body: JSON.stringify({
          action: 'preview',
          config,
          testTime: toTestTimeIso(effectiveTestTime),
        }),
      });
      const params = new URLSearchParams({ cached: '1' });
      const iso = toTestTimeIso(effectiveTestTime);
      if (iso) params.set('testTime', iso);
      const res = await fetch(`/api/outlook-ooo/evaluate?${params.toString()}`, {
        headers: authHeaders({
          'X-Requested-With': 'DispoLive-Studio',
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Erreur lors de l’appel /api/outlook-ooo/evaluate');
      }
      setPaLiveResult(data);
      setPowerAutomatePayload(data);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Impossible de tester /api/outlook-ooo/evaluate');
    } finally {
      setTestingPa(false);
    }
  };

  const handleTestRssFeed = async () => {
    setTestingRss(true);
    setErrorMsg(null);
    try {
      await fetch('/api/outlook-ooo', {
        method: 'POST',
        headers: authHeaders({
          'Content-Type': 'application/json',
          'X-Requested-With': 'DispoLive-Studio',
        }),
        body: JSON.stringify({
          action: 'preview',
          config,
          testTime: toTestTimeIso(effectiveTestTime),
        }),
      });
      const params = new URLSearchParams({ cached: '1' });
      const iso = toTestTimeIso(effectiveTestTime);
      if (iso) params.set('testTime', iso);
      const res = await fetch(`/api/outlook-ooo/feed.xml?${params.toString()}`, {
        headers: authHeaders({
          'X-Requested-With': 'DispoLive-Studio',
        }),
      });
      const xml = await res.text();
      if (!res.ok) {
        throw new Error('Erreur lors de la lecture du flux RSS /api/outlook-ooo/feed.xml');
      }
      const parser = new DOMParser();
      const doc = parser.parseFromString(xml, 'application/xml');
      const item = doc.querySelector('item');
      const title = item?.querySelector('title')?.textContent?.trim() || '';
      const description = item?.querySelector('description')?.textContent?.trim() || '';
      setRssTestResult({ title, description, rawXml: xml });
    } catch (err: any) {
      setErrorMsg(err?.message || 'Impossible de tester le flux RSS');
    } finally {
      setTestingRss(false);
    }
  };

  const handleToggleTrigger = (triggerId: OutlookOooTrigger) => {
    handleConfigChange(prev => {
      const exists = prev.triggers.includes(triggerId);
      const next = exists
        ? prev.triggers.filter(t => t !== triggerId)
        : [...prev.triggers, triggerId];
      return {
        ...prev,
        triggers: next.length > 0 ? next : [triggerId],
      };
    });
  };

  const getCurrentEditorTemplate = (cfg: OutlookOooConfig): string => {
    if (activeTemplateTab === 'default') return cfg.template;
    return cfg.triggerTemplates?.[activeTemplateTab] || '';
  };

  const setCurrentEditorTemplate = (
    updater: (currentVal: string) => string
  ) => {
    handleConfigChange(prev => {
      if (activeTemplateTab === 'default') {
        return { ...prev, template: updater(prev.template) };
      }
      const currentVal = prev.triggerTemplates?.[activeTemplateTab] || '';
      const nextVal = updater(currentVal);
      const nextMap = { ...(prev.triggerTemplates || {}) };
      if (nextVal.trim()) {
        nextMap[activeTemplateTab] = nextVal;
      } else {
        delete nextMap[activeTemplateTab];
      }
      return {
        ...prev,
        triggerTemplates: Object.keys(nextMap).length > 0 ? nextMap : undefined,
      };
    });
  };

  const handleInsertTag = (tag: string) => {
    const el = templateRef.current;
    const currentText = getCurrentEditorTemplate(config);
    if (!el) {
      setCurrentEditorTemplate(
        prev => `${prev}${prev.endsWith(' ') || prev.endsWith('\n') || !prev ? '' : ' '}${tag}`
      );
      return;
    }
    const start = el.selectionStart ?? currentText.length;
    const end = el.selectionEnd ?? currentText.length;
    const nextVal = `${currentText.slice(0, start)}${tag}${currentText.slice(end)}`;
    setCurrentEditorTemplate(() => nextVal);
    window.requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + tag.length, start + tag.length);
    });
  };

  const handleCopy = async (key: string, text: string) => {
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(k => (k === key ? null : k)), 2000);
    }
  };

  const triggerHtmlImport = (mode: 'replace' | 'signature') => {
    htmlImportModeRef.current = mode;
    if (htmlImportInputRef.current) {
      htmlImportInputRef.current.value = '';
      htmlImportInputRef.current.click();
    }
  };

  const handleHtmlFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 512 * 1024) {
      setErrorMsg('Le fichier HTML est trop volumineux (max 512 Ko).');
      return;
    }
    try {
      const rawContent = await file.text();
      const sanitized = sanitizeOutlookEmailHtml(rawContent);
      if (!sanitized) {
        setErrorMsg('Le fichier HTML sélectionné ne contient aucun contenu exploitable.');
        return;
      }
      setErrorMsg(null);
      if (htmlImportModeRef.current === 'signature') {
        setCurrentEditorTemplate(prev =>
          appendHtmlSignatureToTemplate(prev || config.template, sanitized)
        );
        setSuccessMsg(`Signature HTML ajoutée depuis « ${file.name} ».`);
      } else {
        setCurrentEditorTemplate(() => sanitized);
        setSuccessMsg(`Modèle HTML importé depuis « ${file.name} ».`);
      }
      window.setTimeout(() => setSuccessMsg(null), 3500);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Impossible de lire le fichier HTML.');
    }
  };

  const handleDownloadHtmlFile = (filename: string, content: string) => {
    const blob = new Blob([content], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleGenerateEnvExport = async () => {
    setLoadingEnvExport(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/outlook-ooo', {
        method: 'POST',
        headers: authHeaders({
          'Content-Type': 'application/json',
          'X-Requested-With': 'DispoLive-Studio',
        }),
        body: JSON.stringify({
          action: 'preview',
          config,
          exportEnv: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Export .env impossible');
      let exported = String(data.envExport || '');
      if (config.deliveryMode === 'imap' && !imapConnection.configured) {
        exported +=
          '\n# Variables IMAP/SMTP à compléter pour Outlook / Microsoft 365 :\n' +
          'MAIL_IMAP_HOST="outlook.office365.com"\n' +
          'MAIL_IMAP_PORT="993"\n' +
          'MAIL_SMTP_HOST="smtp.office365.com"\n' +
          'MAIL_SMTP_PORT="587"\n' +
          'MAIL_USER="prenom.nom@entreprise.com"\n' +
          'MAIL_PASS=""';
      }
      setEnvExport(exported);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erreur lors de l’export .env');
    } finally {
      setLoadingEnvExport(false);
    }
  };

  const effectiveOrigin =
    appBaseUrl || (typeof window !== 'undefined' ? window.location.origin : '');
  const displayRedirectUri =
    connection.redirectUri || `${effectiveOrigin}/api/outlook-oauth/callback`;
  const cronSyncUrl = `${effectiveOrigin}/api/outlook-ooo-sync`;
  const evaluateUrl = `${effectiveOrigin}/api/outlook-ooo/evaluate`;
  const rssFeedUrl = `${effectiveOrigin}${rssFeed.path}`;

  const imapEnvSnippet = `MAIL_IMAP_HOST="outlook.office365.com"
MAIL_IMAP_PORT="993"
MAIL_SMTP_HOST="smtp.office365.com"
MAIL_SMTP_PORT="587"
MAIL_USER="prenom.nom@entreprise.com"
MAIL_PASS="votre-mot-de-passe-ou-mot-de-passe-application"`;

  const activeModeLabel =
    config.deliveryMode === 'powerautomate'
      ? rssFeed.configured
        ? 'Power Automate (RSS gratuit)'
        : 'Power Automate (RSS / HTTP)'
      : config.deliveryMode === 'imap'
      ? imapConnection.configured
        ? `IMAP/SMTP (${imapConnection.user})`
        : 'IMAP/SMTP (à configurer)'
      : connection.connected
      ? connection.source === 'env'
        ? 'Graph Connecté (.env)'
        : 'Graph Connecté (OAuth)'
      : 'Graph Non connecté';

  const activeModeIsReady =
    config.deliveryMode === 'powerautomate'
      ? true
      : config.deliveryMode === 'imap'
      ? imapConnection.configured
      : connection.connected;

  return (
    <div className="space-y-6 pb-12">
      {/* Page Title Banner */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 sm:p-6 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="w-11 h-11 rounded-xl bg-gradient-to-br from-sky-500 to-indigo-600 text-white flex items-center justify-center shadow-xs shrink-0">
            <MailCheck className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-slate-100 tracking-tight">
              Répondeur automatique e-mail &amp; Outlook
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-0.5">
              Envoie ou programme automatiquement votre message d&apos;absence avec la date de reprise calculée par DispoLive ({profile.name || 'Profil'}, {timezone}).
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border ${
              activeModeIsReady
                ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                activeModeIsReady ? 'bg-emerald-500' : 'bg-slate-400'
              }`}
            />
            {activeModeLabel}
          </span>
        </div>
      </div>

      {/* Feedback Alerts */}
      {errorMsg && (
        <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800 text-xs sm:text-sm text-red-800 dark:text-red-200 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}
      {successMsg && (
        <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-xs sm:text-sm text-emerald-800 dark:text-emerald-200 flex items-start gap-2.5">
          <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
          <span>{successMsg}</span>
        </div>
      )}

      {/* Server / Studio Env Drift Diagnostic Banner */}
      {(() => {
        const driftItems = computeConfigDriftItems(config, serverConfig);
        if (driftItems.length === 0) return null;
        return (
          <div className="p-4 rounded-2xl bg-amber-50/90 dark:bg-amber-950/40 border border-amber-300/80 dark:border-amber-800 text-xs text-amber-950 dark:text-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-1 min-w-0">
                <div className="font-semibold">
                  Écart détecté entre ce Studio et les variables d&apos;environnement du serveur ({driftItems.length})
                </div>
                <ul className="list-disc pl-4 space-y-0.5 text-[11px] opacity-90 break-words">
                  {driftItems.slice(0, 5).map(item => (
                    <li key={item}>{item}</li>
                  ))}
                  {driftItems.length > 5 && (
                    <li>… et {driftItems.length - 5} autre(s) réglage(s) modifié(s)</li>
                  )}
                </ul>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleGenerateEnvExport()}
              disabled={loadingEnvExport}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-[11px] font-semibold bg-amber-600 hover:bg-amber-500 text-white shrink-0 transition-colors cursor-pointer disabled:opacity-60"
            >
              <FileCode className="w-3.5 h-3.5" />
              <span>{loadingEnvExport ? 'Génération...' : 'Exporter pour Vercel'}</span>
            </button>
          </div>
        );
      })()}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column: Delivery Mode, Triggers & Message Config */}
        <div className="lg:col-span-7 space-y-6">
          {/* Card 1: Delivery Mode & Connection */}
          <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 sm:p-6 shadow-xs space-y-5">
            <div>
              <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                1. Mode de connexion &amp; d&apos;envoi
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Choisissez l&apos;intégration adaptée à votre environnement (avec ou sans accès administrateur Azure Entra ID).
              </p>
            </div>

            {/* 3 Delivery Mode Tabs */}
            <div
              role="radiogroup"
              aria-label="Mode de connexion répondeur"
              className="grid grid-cols-1 sm:grid-cols-3 gap-2.5"
            >
              {DELIVERY_MODES.map(mode => {
                const selected = config.deliveryMode === mode.id;
                const IconComp =
                  mode.id === 'powerautomate'
                    ? Workflow
                    : mode.id === 'imap'
                    ? Server
                    : Cloud;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() =>
                      handleConfigChange(prev => ({ ...prev, deliveryMode: mode.id }))
                    }
                    className={`text-left p-3 rounded-xl border transition-all cursor-pointer flex flex-col justify-between gap-1.5 ${
                      selected
                        ? 'bg-indigo-50/90 dark:bg-indigo-950/50 border-indigo-400 dark:border-indigo-600 ring-1 ring-indigo-400/50'
                        : 'bg-slate-50/70 dark:bg-slate-800/40 border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        <IconComp
                          className={`w-3.5 h-3.5 shrink-0 ${
                            selected ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-500'
                          }`}
                        />
                        <span>{mode.title}</span>
                      </span>
                      {mode.badge && (
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded whitespace-nowrap bg-emerald-100 dark:bg-emerald-950/80 text-emerald-700 dark:text-emerald-300">
                          {mode.badge}
                        </span>
                      )}
                    </div>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400 leading-tight">
                      {mode.subtitle}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* MODE A: Power Automate */}
            {config.deliveryMode === 'powerautomate' && (
              <div className="space-y-4 pt-1">
                {/* Sub-mode selector: choose RSS (free) or HTTP JSON (Premium) first */}
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                    Choisissez la méthode Power Automate :
                  </div>
                  <div
                    role="radiogroup"
                    aria-label="Méthode Power Automate"
                    className="grid grid-cols-1 sm:grid-cols-2 gap-2"
                  >
                    <button
                      type="button"
                      role="radio"
                      aria-checked={powerAutomateMethod === 'rss'}
                      onClick={() => setPowerAutomateMethod('rss')}
                      className={`text-left p-2.5 rounded-xl border transition-all cursor-pointer flex flex-col gap-0.5 ${
                        powerAutomateMethod === 'rss'
                          ? 'bg-indigo-50/90 dark:bg-indigo-950/40 border-indigo-400 dark:border-indigo-600 ring-1 ring-indigo-400/50'
                          : 'bg-slate-50/70 dark:bg-slate-800/40 border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
                      }`}
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-slate-100">
                          <Rss
                            className={`w-3.5 h-3.5 shrink-0 ${
                              powerAutomateMethod === 'rss'
                                ? 'text-indigo-600 dark:text-indigo-400'
                                : 'text-slate-500'
                            }`}
                          />
                          <span>Flux RSS</span>
                        </span>
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/70 text-emerald-700 dark:text-emerald-300">
                          Gratuit
                        </span>
                      </div>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400 leading-tight">
                        Active/désactive le Répondeur Outlook
                      </span>
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={powerAutomateMethod === 'http'}
                      onClick={() => setPowerAutomateMethod('http')}
                      className={`text-left p-2.5 rounded-xl border transition-all cursor-pointer flex flex-col gap-0.5 ${
                        powerAutomateMethod === 'http'
                          ? 'bg-indigo-50/90 dark:bg-indigo-950/40 border-indigo-400 dark:border-indigo-600 ring-1 ring-indigo-400/50'
                          : 'bg-slate-50/70 dark:bg-slate-800/40 border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
                      }`}
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-slate-100">
                          <Code2
                            className={`w-3.5 h-3.5 shrink-0 ${
                              powerAutomateMethod === 'http'
                                ? 'text-indigo-600 dark:text-indigo-400'
                                : 'text-slate-500'
                            }`}
                          />
                          <span>API JSON (HTTP)</span>
                        </span>
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/80 text-amber-800 dark:text-amber-300">
                          Premium
                        </span>
                      </div>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400 leading-tight">
                        Réponse instantanée à chaque e-mail
                      </span>
                    </button>
                  </div>
                </div>

                {/* FREE Option: Standard RSS connector + Graph me/mailboxSettings */}
                {powerAutomateMethod === 'rss' && (
                  <>
                    <div className="p-3.5 rounded-xl bg-slate-50/70 dark:bg-slate-800/30 border border-slate-200 dark:border-slate-700/80 text-xs text-slate-700 dark:text-slate-300 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          Flux RSS + réponses automatiques Outlook natives
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                        Utilise le connecteur <strong>RSS</strong> de Power Automate (pour lire votre statut) et l&apos;action <strong>Office 365 Outlook → Envoyer une requête HTTP</strong> (<code className="font-mono">me/mailboxSettings</code>) pour activer ou couper votre <strong>répondeur automatique Outlook</strong>.
                      </p>

                      {!rssFeed.configured && (
                        <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/80 text-[11px] text-amber-900 dark:text-amber-200">
                          Définissez <code className="font-mono font-semibold">CRON_SECRET</code> (ou <code className="font-mono font-semibold">OUTLOOK_RSS_TOKEN</code>) dans votre <code className="font-mono">.env</code> / Vercel puis redéployez pour générer votre URL secrète.
                        </div>
                      )}

                      <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                            URL du flux RSS secret (lecture seule)
                          </span>
                          <button
                            type="button"
                            onClick={() => handleCopy('rssUrl', rssFeedUrl)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                          >
                            {copiedKey === 'rssUrl' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                            <span>{copiedKey === 'rssUrl' ? 'Copié' : 'Copier'}</span>
                          </button>
                        </div>
                        <code className="block text-[11px] font-mono text-slate-800 dark:text-slate-200 break-all select-all">
                          {rssFeedUrl}
                        </code>
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                          <span>
                            Jeton en lecture seule dérivé côté serveur (votre <code className="font-mono">CRON_SECRET</code> brut n&apos;apparaît jamais dans l&apos;URL).
                          </span>
                          <button
                            type="button"
                            onClick={handleTestRssFeed}
                            disabled={testingRss}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 transition-colors cursor-pointer"
                          >
                            <RefreshCw className={`w-3 h-3 ${testingRss ? 'animate-spin' : ''}`} />
                            <span>{testingRss ? 'Test...' : 'Tester le flux RSS'}</span>
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Live / Current RSS Preview (immediate parity with HTTP JSON preview) */}
                    {(() => {
                      const rssSample = rssTestResult
                        ? { ...rssTestResult, isVerified: true }
                        : powerAutomatePayload
                        ? {
                            title: powerAutomatePayload.active ? 'OOO_ON' : 'OOO_OFF',
                            description: powerAutomatePayload.active
                              ? powerAutomatePayload.replyHtml || powerAutomatePayload.replyText
                              : config.lang === 'en'
                              ? `Auto-reply inactive (${powerAutomatePayload.statusTitle || 'Open'})`
                              : `Répondeur inactif (${powerAutomatePayload.statusTitle || 'En ligne'})`,
                            rawXml: buildOutlookOooRssXml({
                              active: powerAutomatePayload.active,
                              externalAudience: powerAutomatePayload.externalAudience,
                              replyText: powerAutomatePayload.replyText,
                              replyHtml: powerAutomatePayload.replyHtml,
                              replySubject: powerAutomatePayload.replySubject,
                              statusTitle: powerAutomatePayload.statusTitle,
                              evaluatedAt: powerAutomatePayload.evaluatedAt,
                              lang: config.lang === 'en' ? 'en' : 'fr',
                            }),
                            isVerified: false,
                          }
                        : null;
                      if (!rssSample) return null;
                      return (
                        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 space-y-2 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                              {rssSample.isVerified
                                ? 'Aperçu des champs RSS retournés (vérifié en direct)'
                                : 'Aperçu des champs RSS retournés'}
                            </span>
                            <button
                              type="button"
                              onClick={() => setShowRssRawXml(v => !v)}
                              className="text-[11px] font-medium text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                            >
                              {showRssRawXml ? 'Masquer XML brut' : 'Voir XML brut'}
                            </button>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5 text-[11px]">
                            <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800">
                              <span className="text-slate-400">title :</span>{' '}
                              <code className={`font-mono font-bold ${rssSample.title === 'OOO_ON' ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                                {rssSample.title}
                              </code>
                            </div>
                            <div className="sm:col-span-2 p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 truncate">
                              <span className="text-slate-400">description :</span>{' '}
                              <span className="text-slate-700 dark:text-slate-300 font-mono">
                                {rssSample.description}
                              </span>
                            </div>
                          </div>
                          {showRssRawXml && (
                            <pre className="p-2.5 rounded-lg bg-slate-950 text-slate-100 text-[10px] font-mono overflow-x-auto max-h-56">
                              {rssSample.rawXml}
                            </pre>
                          )}
                          {rssSample.title === 'OOO_OFF' && (
                            <p className="text-[11px] text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/70 rounded-lg px-2.5 py-1.5 leading-snug">
                              <strong>Pourquoi OOO_OFF ?</strong> Vérifiez que le déclencheur correspondant à votre statut actuel (ex. <em>Hors horaires de travail</em>) est coché. Sur <strong>Vercel</strong>, ce flux lit vos variables d&apos;environnement (<code className="font-mono">OUTLOOK_OOO_ENABLED=&quot;true&quot;</code>, <code className="font-mono">OUTLOOK_OOO_TRIGGERS</code>) : cliquez sur <em>Exporter .env</em> ci-dessous puis redéployez.
                            </p>
                          )}
                        </div>
                      );
                    })()}

                    {/* Collapsible RSS Step-by-Step Guide */}
                    <div className="p-3.5 rounded-xl bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800/70 text-xs text-sky-950 dark:text-sky-100">
                      <button
                        type="button"
                        onClick={() => setShowRssGuide(v => !v)}
                        aria-expanded={showRssGuide}
                        className="w-full flex items-center gap-1.5 font-semibold text-left hover:underline cursor-pointer"
                      >
                        {showRssGuide ? (
                          <ChevronUp className="w-3.5 h-3.5 shrink-0" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                        )}
                        <span>Tutoriel Power Automate gratuit (4 étapes)</span>
                      </button>
                      {showRssGuide && (
                        <ol className="mt-2.5 list-decimal list-inside space-y-2.5 text-sky-900/90 dark:text-sky-200/90 leading-relaxed">
                        <li>
                          <strong>Déclencheur :</strong> dans <strong>make.powerautomate.com</strong>, créez un <strong>Flux cloud planifié</strong> (ex. toutes les <strong>15 minutes</strong>).
                        </li>
                        <li>
                          <strong>Lire DispoLive :</strong> ajoutez l&apos;action <strong>RSS → Répertorier tous les éléments de flux RSS</strong> et collez l&apos;<strong>URL du flux RSS secret</strong> ci-dessus.
                        </li>
                        <li>
                          <strong>Condition :</strong> ajoutez <strong>Contrôle → Condition</strong>. À gauche, choisissez le contenu dynamique <strong>Titre du flux</strong> (<code className="font-mono">title</code>) · au milieu <strong>est égal à</strong> · à droite, tapez <code className="font-mono font-bold">OOO_ON</code> (<em>Power Automate ajoute automatiquement une boucle « Pour chaque »</em>).
                        </li>
                        <li>
                          <strong>Mettre à jour Outlook :</strong> dans <strong>Si oui</strong> ET dans <strong>Si non</strong>, ajoutez <strong>Office 365 Outlook → Envoyer une requête HTTP</strong> avec <strong>Méthode</strong> = <code className="font-mono">PATCH</code>, <strong>URI</strong> = <code className="font-mono">https://graph.microsoft.com/v1.0/me/mailboxSettings</code>, <strong>Type de contenu</strong> = <code className="font-mono">application/json</code> :
                          <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <div className="rounded-lg bg-slate-950 text-slate-100 p-2.5 space-y-1.5">
                              <div className="flex items-center justify-between text-[10px] text-emerald-400">
                                <span>Corps — Si oui (activer)</span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleCopy(
                                      'rssOnBody',
                                      JSON.stringify(
                                        {
                                          automaticRepliesSetting: {
                                            status: 'alwaysEnabled',
                                            externalAudience: config.externalAudience,
                                            internalReplyMessage: '__RESUME__',
                                            externalReplyMessage: '__RESUME__',
                                          },
                                        },
                                        null,
                                        2
                                      )
                                    )
                                  }
                                  className="inline-flex items-center gap-1 text-indigo-400 hover:underline cursor-pointer"
                                >
                                  {copiedKey === 'rssOnBody' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                                  <span>{copiedKey === 'rssOnBody' ? 'Copié' : 'Copier'}</span>
                                </button>
                              </div>
                              <pre className="text-[10px] font-mono overflow-x-auto leading-snug">
{`{
  "automaticRepliesSetting": {
    "status": "alwaysEnabled",
    "externalAudience": "${config.externalAudience}",
    "internalReplyMessage": "__RESUME__",
    "externalReplyMessage": "__RESUME__"
  }
}`}
                              </pre>
                              <p className="text-[10px] text-slate-400 leading-snug">
                                Remplacez <code className="font-mono">__RESUME__</code> par la puce dynamique <strong>Résumé</strong> (<em>summary</em>) issue de l&apos;action RSS.
                              </p>
                            </div>
                            <div className="rounded-lg bg-slate-950 text-slate-100 p-2.5 space-y-1.5">
                              <div className="flex items-center justify-between text-[10px] text-slate-400">
                                <span>Corps — Si non (désactiver)</span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleCopy(
                                      'rssOffBody',
                                      JSON.stringify(
                                        {
                                          automaticRepliesSetting: {
                                            status: 'disabled',
                                          },
                                        },
                                        null,
                                        2
                                      )
                                    )
                                  }
                                  className="inline-flex items-center gap-1 text-indigo-400 hover:underline cursor-pointer"
                                >
                                  {copiedKey === 'rssOffBody' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                                  <span>{copiedKey === 'rssOffBody' ? 'Copié' : 'Copier'}</span>
                                </button>
                              </div>
                              <pre className="text-[10px] font-mono overflow-x-auto leading-snug">
{`{
  "automaticRepliesSetting": {
    "status": "disabled"
  }
}`}
                              </pre>
                            </div>
                          </div>
                        </li>
                      </ol>
                    )}
                    </div>
                  </>
                )}

                {/* Secondary Option: Direct JSON API (requires Power Automate Premium HTTP action) */}
                {powerAutomateMethod === 'http' && (
                <>
                <div className="p-3.5 rounded-xl bg-slate-50/70 dark:bg-slate-800/30 border border-slate-200 dark:border-slate-700/80 text-xs text-slate-700 dark:text-slate-300 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      API JSON (action HTTP)
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                    Répond instantanément à chaque e-mail reçu via l&apos;action <strong>HTTP</strong>.
                  </p>
                  <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        Endpoint JSON (HTTP GET)
                      </span>
                      <button
                        type="button"
                        onClick={() => handleCopy('paUrl', evaluateUrl)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                      >
                        {copiedKey === 'paUrl' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                        <span>{copiedKey === 'paUrl' ? 'Copié' : 'Copier'}</span>
                      </button>
                    </div>
                    <code className="block text-[11px] font-mono text-slate-800 dark:text-slate-200 break-all select-all">
                      {evaluateUrl}
                    </code>
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                      <span>
                        En-tête : <code className="font-mono text-slate-700 dark:text-slate-300">Authorization: Bearer &lt;CRON_SECRET&gt;</code>
                      </span>
                      <button
                        type="button"
                        onClick={handleTestPowerAutomateEndpoint}
                        disabled={testingPa}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 transition-colors cursor-pointer"
                      >
                        <RefreshCw className={`w-3 h-3 ${testingPa ? 'animate-spin' : ''}`} />
                        <span>{testingPa ? 'Test...' : 'Tester JSON'}</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* Live / Current Evaluate Summary */}
                {(paLiveResult || powerAutomatePayload) && (
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 space-y-2 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                        {paLiveResult
                          ? 'Aperçu des champs JSON retournés (vérifié en direct)'
                          : 'Aperçu des champs JSON retournés'}
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowPaRawJson(v => !v)}
                        className="text-[11px] font-medium text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                      >
                        {showPaRawJson ? 'Masquer JSON brut' : 'Voir JSON brut'}
                      </button>
                    </div>
                    {(() => {
                      const sample = paLiveResult || powerAutomatePayload!;
                      return (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px]">
                          <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800">
                            <span className="text-slate-400">active :</span>{' '}
                            <code className={`font-mono font-bold ${sample.active ? 'text-amber-600 dark:text-amber-400' : 'text-slate-600 dark:text-slate-300'}`}>
                              {String(sample.active)}
                            </code>
                          </div>
                          <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800">
                            <span className="text-slate-400">returnCombined :</span>{' '}
                            <code className="font-mono text-slate-800 dark:text-slate-200">
                              {sample.returnCombined}
                            </code>
                          </div>
                          <div className="sm:col-span-2 p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800">
                            <span className="text-slate-400">replySubject :</span>{' '}
                            <code className="font-mono text-slate-800 dark:text-slate-200">
                              {sample.replySubject}
                            </code>
                          </div>
                        </div>
                      );
                    })()}
                    {showPaRawJson && (
                      <pre className="p-2.5 rounded-lg bg-slate-950 text-slate-100 text-[10px] font-mono overflow-x-auto max-h-56">
                        {JSON.stringify(paLiveResult || powerAutomatePayload, null, 2)}
                      </pre>
                    )}
                  </div>
                )}

                {/* Collapsible Power Automate Step-by-Step Guide */}
                <div className="p-3.5 rounded-xl bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800/70 text-xs text-sky-950 dark:text-sky-100">
                  <button
                    type="button"
                    onClick={() => setShowPowerAutomateGuide(v => !v)}
                    aria-expanded={showPowerAutomateGuide}
                    className="w-full flex items-center gap-1.5 font-semibold text-left hover:underline cursor-pointer"
                  >
                    {showPowerAutomateGuide ? (
                      <ChevronUp className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span>Tutoriel Power Automate détaillé (5 étapes)</span>
                  </button>
                  {showPowerAutomateGuide && (
                    <div className="mt-2.5 space-y-3 text-sky-900/90 dark:text-sky-200/90 leading-relaxed">
                      <ol className="list-decimal list-inside space-y-2.5">
                        <li>
                          <strong>Déclencheur :</strong> dans <strong>make.powerautomate.com</strong>, créez un flux cloud automatisé avec <strong>Outlook Office 365 → Lors de l&apos;arrivée d&apos;un nouvel e-mail (V3)</strong>.
                        </li>
                        <li>
                          <strong>Condition anti-boucle :</strong> cliquez sur <strong>+</strong> → <strong>Contrôle</strong> → <strong>Condition</strong>. Gardez <strong>Et</strong> et ajoutez une ligne par exclusion (<strong>De</strong> · <strong>ne contient pas</strong>) : <code className="font-mono">noreply</code>, <code className="font-mono">no-reply</code>, <code className="font-mono">mailer-daemon</code>, <code className="font-mono">postmaster</code> et votre propre adresse. Laissez <strong>Si non</strong> vide et mettez la suite uniquement dans <strong>Si oui</strong>.
                        </li>
                        <li>
                          <strong>Appel DispoLive :</strong> dans <strong>Si oui</strong>, ajoutez l&apos;action <strong>HTTP</strong> (<code className="font-mono">GET</code> sur l&apos;URL ci-dessus) avec l&apos;en-tête <code className="font-mono">Authorization</code> = <code className="font-mono">Bearer &lt;CRON_SECRET&gt;</code>, puis <strong>Opération de données → Analyser le JSON</strong> avec <strong>Contenu</strong> = <code className="font-mono">Corps</code> (<em>Body</em> de l&apos;action HTTP) et ce schéma :
                          <div className="mt-1.5 rounded-lg bg-slate-950 text-slate-100 p-2.5 space-y-1.5">
                            <div className="flex items-center justify-between text-[10px] text-slate-400">
                              <span>Schéma JSON minimal à coller dans « Analyser le JSON »</span>
                              <button
                                type="button"
                                onClick={() =>
                                  handleCopy(
                                    'paSchema',
                                    JSON.stringify(
                                      {
                                        type: 'object',
                                        properties: {
                                          active: { type: 'boolean' },
                                          replySubject: { type: 'string' },
                                          replyHtml: { type: 'string' },
                                          replyText: { type: 'string' },
                                          returnCombined: { type: 'string' },
                                        },
                                      },
                                      null,
                                      2
                                    )
                                  )
                                }
                                className="inline-flex items-center gap-1 text-indigo-400 hover:underline cursor-pointer"
                              >
                                {copiedKey === 'paSchema' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                                <span>{copiedKey === 'paSchema' ? 'Copié' : 'Copier'}</span>
                              </button>
                            </div>
                            <pre className="text-[10px] font-mono overflow-x-auto leading-snug">
{`{
  "type": "object",
  "properties": {
    "active": { "type": "boolean" },
    "replySubject": { "type": "string" },
    "replyHtml": { "type": "string" },
    "replyText": { "type": "string" },
    "returnCombined": { "type": "string" }
  }
}`}
                            </pre>
                          </div>
                        </li>
                        <li>
                          <strong>Vérifier si le répondeur est actif :</strong> ajoutez une 2<sup>e</sup> action <strong>Contrôle → Condition</strong>. À gauche, choisissez le contenu dynamique <code className="font-mono">active</code> (issu d&apos;<em>Analyser le JSON</em>) · au milieu <strong>est égal à</strong> · à droite, ouvrez l&apos;onglet <strong>Expression</strong> (<em>fx</em>), tapez <code className="font-mono">true</code> puis cliquez sur <strong>OK</strong> (<em>important : ne tapez pas le mot « true » en texte simple</em>).
                        </li>
                        <li>
                          <strong>Envoyer la réponse (branche « Si oui ») :</strong> laissez <strong>Si non</strong> vide. Dans <strong>Si oui</strong>, choisissez l&apos;une des deux actions :
                          <ul className="list-disc list-inside ml-4 mt-1 space-y-1 text-[11px]">
                            <li>
                              <strong>Outlook Office 365 → Répondre à un e-mail (V3)</strong> (<em>recommandé, garde le fil</em>) : renseignez <strong>ID de message</strong> = valeur dynamique <code className="font-mono">ID de message</code> du déclencheur, et <strong>Corps</strong> = <code className="font-mono">replyHtml</code>.
                            </li>
                            <li>
                              <strong>Ou Envoyer un e-mail (V2)</strong> : renseignez <strong>À</strong> = <code className="font-mono">De</code> (du déclencheur), <strong>Objet</strong> = <code className="font-mono">replySubject</code>, et <strong>Corps</strong> = <code className="font-mono">replyHtml</code>.
                            </li>
                          </ul>
                        </li>
                      </ol>
                    </div>
                  )}
                </div>
                </>
                )}
              </div>
            )}

            {/* MODE B: Microsoft Graph OAuth */}
            {config.deliveryMode === 'graph' && (
              <div className="space-y-4 pt-1">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Autorisation OAuth 2.0 Microsoft Graph (<code className="font-mono">MailboxSettings.ReadWrite</code>) pour piloter directement le message d&apos;absence Exchange.
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleConnectOutlook}
                      disabled={connecting || !connection.oauthAppConfigured}
                      title={
                        !connection.oauthAppConfigured
                          ? 'Configurez OUTLOOK_CLIENT_ID (et OUTLOOK_CLIENT_SECRET) côté serveur pour activer la connexion OAuth.'
                          : undefined
                      }
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-indigo-600 transition-colors cursor-pointer shadow-xs"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>
                        {connecting
                          ? 'Connexion en cours...'
                          : connection.connected
                          ? 'Reconnecter Outlook'
                          : 'Connecter Outlook'}
                      </span>
                    </button>
                    {connection.source === 'oauth_session' && (
                      <button
                        type="button"
                        onClick={handleDisconnectOutlook}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-red-50 dark:hover:bg-red-950/50 hover:text-red-600 dark:hover:text-red-400 border border-slate-200 dark:border-slate-700 transition-colors cursor-pointer"
                      >
                        <LogOut className="w-3.5 h-3.5" />
                        <span>Déconnecter</span>
                      </button>
                    )}
                    {connection.connected && (
                      <button
                        type="button"
                        onClick={() => void fetchStatusAndPreview({ fetchMailbox: true })}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-200 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 transition-colors cursor-pointer"
                        title="Lire le statut actuellement enregistré dans Outlook"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>Lire Outlook</span>
                      </button>
                    )}
                  </div>
                </div>

                {connection.connected && (connection.accountEmail || connection.accountName) && (
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2 text-xs">
                    <span className="text-slate-500 dark:text-slate-400">Boîte mail connectée :</span>
                    <span className="font-semibold text-slate-900 dark:text-slate-100 font-mono">
                      {connection.accountName ? `${connection.accountName} (${connection.accountEmail})` : connection.accountEmail}
                    </span>
                  </div>
                )}

                {!connection.oauthAppConfigured && (
                  <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/80 text-xs text-amber-900 dark:text-amber-200 space-y-1.5">
                    <p className="font-semibold">
                      Variable <code className="font-mono">OUTLOOK_CLIENT_ID</code> non détectée sur le serveur.
                    </p>
                    <p className="text-amber-800 dark:text-amber-300">
                      Si vous n&apos;avez pas accès à Microsoft Entra ID pour créer une app Azure, sélectionnez plutôt l&apos;onglet <strong>Power Automate</strong> ou <strong>IMAP / SMTP</strong> ci-dessus.
                    </p>
                  </div>
                )}

                {/* Redirect URI Helper */}
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700/80 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      URI de redirection à autoriser dans Azure Entra ID
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopy('redirect', displayRedirectUri)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                    >
                      {copiedKey === 'redirect' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedKey === 'redirect' ? 'Copié' : 'Copier'}</span>
                    </button>
                  </div>
                  <code className="block text-xs font-mono text-slate-800 dark:text-slate-200 break-all select-all">
                    {displayRedirectUri}
                  </code>
                </div>

                {/* Separate collapsible Azure Entra ID setup guide */}
                <div className="p-3.5 rounded-xl bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800/70 text-xs text-sky-950 dark:text-sky-100">
                  <button
                    type="button"
                    onClick={() => setShowAzureGuide(v => !v)}
                    aria-expanded={showAzureGuide}
                    className="w-full flex items-center gap-1.5 font-semibold text-left hover:underline cursor-pointer"
                  >
                    {showAzureGuide ? (
                      <ChevronUp className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span>Comment créer l&apos;application Azure Microsoft Entra ID ?</span>
                  </button>
                  {showAzureGuide && (
                    <ol className="mt-2.5 list-decimal list-inside space-y-1.5 text-sky-900/90 dark:text-sky-200/90 leading-relaxed">
                      <li>
                        Ouvrez le portail Microsoft Azure (<code className="font-mono">portal.azure.com</code>) → <strong>Microsoft Entra ID</strong> → <strong>Inscriptions d&apos;applications</strong> → <strong>Nouvelle inscription</strong>.
                      </li>
                      <li>
                        Ajoutez l&apos;URI Web ci-dessus et copiez <code className="font-mono">OUTLOOK_CLIENT_ID</code> / <code className="font-mono">OUTLOOK_CLIENT_SECRET</code> dans votre <code className="font-mono">.env</code>.
                      </li>
                      <li>
                        Dans <strong>Autorisations de l&apos;API</strong> → Microsoft Graph (déléguées), vérifiez <code className="font-mono">User.Read</code>, <code className="font-mono">MailboxSettings.ReadWrite</code> et <code className="font-mono">offline_access</code>.
                      </li>
                    </ol>
                  )}
                </div>
              </div>
            )}

            {/* MODE C: IMAP / SMTP */}
            {config.deliveryMode === 'imap' && (
              <div className="space-y-4 pt-1">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Lit les e-mails non lus récents via IMAP et répond via SMTP avec protection anti-boucle (RFC 3834 + marqueur <code className="font-mono">\Answered</code>).
                  </div>
                  <button
                    type="button"
                    onClick={handleTestImapConnection}
                    disabled={testingImap || !imapConnection.configured}
                    title={
                      !imapConnection.configured
                        ? 'Configurez les variables MAIL_IMAP_* / MAIL_SMTP_* / MAIL_USER / MAIL_PASS côté serveur pour activer ce test.'
                        : undefined
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-indigo-600 transition-colors cursor-pointer shadow-xs"
                  >
                    <Server className="w-3.5 h-3.5" />
                    <span>{testingImap ? 'Test en cours...' : 'Tester la connexion IMAP/SMTP'}</span>
                  </button>
                </div>

                {/* IMAP Config Status */}
                <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      État des variables serveur :
                    </span>
                    <span
                      className={`font-semibold ${
                        imapConnection.configured
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-amber-600 dark:text-amber-400'
                      }`}
                    >
                      {imapConnection.configured ? 'Configuré (.env)' : 'Variables manquantes'}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px] text-slate-600 dark:text-slate-300 font-mono">
                    <div>IMAP : {imapConnection.imapHost || '—'}:{imapConnection.imapPort}</div>
                    <div>SMTP : {imapConnection.smtpHost || '—'}:{imapConnection.smtpPort}</div>
                    <div>Compte : {imapConnection.user || '—'}</div>
                    <div>Mot de passe : {imapConnection.hasPassword ? '•••••••• (défini)' : 'non défini'}</div>
                  </div>
                </div>

                {imapTestInfo && (
                  <div
                    className={`p-3 rounded-xl border text-xs flex items-start gap-2 ${
                      imapTestInfo.ok
                        ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
                        : 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-800 text-red-800 dark:text-red-200'
                    }`}
                  >
                    {imapTestInfo.ok ? (
                      <Check className="w-4 h-4 shrink-0 mt-0.5" />
                    ) : (
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    )}
                    <span>{imapTestInfo.message}</span>
                  </div>
                )}

                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700/80 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Exemple de configuration .env (Outlook / Office 365 ou tout serveur IMAP)
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopy('imapEnv', imapEnvSnippet)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                    >
                      {copiedKey === 'imapEnv' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedKey === 'imapEnv' ? 'Copié' : 'Copier'}</span>
                    </button>
                  </div>
                  <pre className="text-[11px] font-mono text-slate-800 dark:text-slate-200 overflow-x-auto leading-relaxed">
                    {imapEnvSnippet}
                  </pre>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                    Note : les secrets <code className="font-mono">MAIL_USER</code> / <code className="font-mono">MAIL_PASS</code> ne sont saisis que dans votre fichier <code className="font-mono">.env</code> (ou Vercel Environment Variables) pour ne jamais transiter en clair par le navigateur.
                  </p>
                </div>

                {/* Concise 3-step IMAP/SMTP setup checklist */}
                <div className="p-3.5 rounded-xl bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800/70 text-xs text-sky-950 dark:text-sky-100">
                  <button
                    type="button"
                    onClick={() => setShowImapGuide(v => !v)}
                    aria-expanded={showImapGuide}
                    className="w-full flex items-center gap-1.5 font-semibold text-left hover:underline cursor-pointer"
                  >
                    {showImapGuide ? (
                      <ChevronUp className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span>Mise en place rapide (3 étapes)</span>
                  </button>
                  {showImapGuide && (
                    <ol className="mt-2.5 list-decimal list-inside space-y-1.5 text-sky-900/90 dark:text-sky-200/90 leading-relaxed">
                      <li>
                        Ajoutez les variables <code className="font-mono">MAIL_*</code> ci-dessus + <code className="font-mono">OUTLOOK_OOO_MODE=&quot;imap&quot;</code> + <code className="font-mono">CRON_SECRET</code> dans votre <code className="font-mono">.env</code> ou Vercel (<em>redéployez</em> ensuite). Si la double authentification (MFA) est active, utilisez un <strong>mot de passe d&apos;application</strong>.
                      </li>
                      <li>
                        Cliquez sur <strong>« Tester la connexion IMAP/SMTP »</strong> ci-dessus pour confirmer que votre serveur mail accepte l&apos;authentification.
                      </li>
                      <li>
                        Programmez un appel gratuit (ex. <strong>cron-job.org</strong> toutes les 5 à 10 min) sur <code className="font-mono break-all">GET {cronSyncUrl}?mode=imap</code> avec l&apos;en-tête <code className="font-mono">Authorization: Bearer &lt;CRON_SECRET&gt;</code>.
                      </li>
                    </ol>
                  )}
                </div>
                <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/70 text-[11px] text-amber-900 dark:text-amber-200 leading-relaxed">
                  <strong>Note Microsoft 365 / Outlook.com :</strong> si le test renvoie <code className="font-mono">Login is disabled</code>, cela signifie que votre serveur bloque définitivement la connexion IMAP par mot de passe (Basic Auth / <code className="font-mono">LOGINDISABLED</code>). Ce mode fonctionne alors uniquement avec un fournisseur mail autorisant IMAP + mot de passe d&apos;application (ex. Gmail, OVH, Infomaniak).
                </div>
              </div>
            )}
          </section>

          {/* Card 2: Rules & Message Template */}
          <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 sm:p-6 shadow-xs space-y-5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                  2. Déclencheurs &amp; Modèle de réponse
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Choisissez quand activer le répondeur et personnalisez votre texte avec les balises dynamiques.
                </p>
              </div>
              <label
                title="Interrupteur principal (OUTLOOK_OOO_ENABLED) : autorise ou bloque le déclenchement automatique du répondeur."
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border cursor-pointer select-none whitespace-nowrap shrink-0 transition-colors ${
                  config.enabled
                    ? 'bg-emerald-50/80 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-700 text-emerald-800 dark:text-emerald-200'
                    : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                }`}
              >
                <input
                  type="checkbox"
                  checked={config.enabled}
                  onChange={e =>
                    handleConfigChange(prev => ({ ...prev, enabled: e.target.checked }))
                  }
                  className="w-4 h-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                />
                <span className="text-xs font-semibold">
                  Répondeur activé
                </span>
              </label>
            </div>

            {/* Triggers checkboxes */}
            <div className="space-y-3">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                Déclencher le répondeur automatique lors de :
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {TRIGGER_OPTIONS.map(opt => {
                  const checked = config.triggers.includes(opt.id);
                  return (
                    <label
                      key={opt.id}
                      className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-colors ${
                        checked
                          ? 'bg-indigo-50/70 dark:bg-indigo-950/40 border-indigo-300 dark:border-indigo-700'
                          : 'bg-slate-50/70 dark:bg-slate-800/40 border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => handleToggleTrigger(opt.id)}
                        className="mt-0.5 w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                          {opt.label}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug mt-0.5">
                          {opt.desc}
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>

              {/* Busy meeting duration filter */}
              {config.triggers.includes('busy') && (
                <div className="p-3.5 rounded-xl bg-indigo-50/60 dark:bg-indigo-950/30 border border-indigo-200/80 dark:border-indigo-800/60 space-y-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-indigo-950 dark:text-indigo-200">
                    <SlidersHorizontal className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                    <span>Filtre pour « En réunion / Rendez-vous » :</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <label
                      className={`flex items-center gap-2 p-2.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                        config.busyFilter === 'all'
                          ? 'bg-white dark:bg-slate-900 border-indigo-400 dark:border-indigo-600 font-semibold text-slate-900 dark:text-slate-100'
                          : 'bg-white/60 dark:bg-slate-900/40 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      <input
                        type="radio"
                        name="busyFilter"
                        value="all"
                        checked={config.busyFilter === 'all'}
                        onChange={() =>
                          handleConfigChange(prev => ({
                            ...prev,
                            busyFilter: 'all' as OutlookBusyFilter,
                          }))
                        }
                        className="text-indigo-600 focus:ring-indigo-500"
                      />
                      <span>Tous les RDV Occupés</span>
                    </label>
                    <label
                      className={`flex items-center gap-2 p-2.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                        config.busyFilter === 'all_day'
                          ? 'bg-white dark:bg-slate-900 border-indigo-400 dark:border-indigo-600 font-semibold text-slate-900 dark:text-slate-100'
                          : 'bg-white/60 dark:bg-slate-900/40 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      <input
                        type="radio"
                        name="busyFilter"
                        value="all_day"
                        checked={config.busyFilter === 'all_day'}
                        onChange={() =>
                          handleConfigChange(prev => ({
                            ...prev,
                            busyFilter: 'all_day' as OutlookBusyFilter,
                          }))
                        }
                        className="text-indigo-600 focus:ring-indigo-500"
                      />
                      <span>Journée complète uniquement</span>
                    </label>
                    <label
                      className={`flex items-center gap-2 p-2.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                        config.busyFilter === 'min_hours'
                          ? 'bg-white dark:bg-slate-900 border-indigo-400 dark:border-indigo-600 font-semibold text-slate-900 dark:text-slate-100'
                          : 'bg-white/60 dark:bg-slate-900/40 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      <input
                        type="radio"
                        name="busyFilter"
                        value="min_hours"
                        checked={config.busyFilter === 'min_hours'}
                        onChange={() =>
                          handleConfigChange(prev => ({
                            ...prev,
                            busyFilter: 'min_hours' as OutlookBusyFilter,
                          }))
                        }
                        className="text-indigo-600 focus:ring-indigo-500"
                      />
                      <span>Durée ≥ X heures</span>
                    </label>
                  </div>

                  {config.busyFilter === 'min_hours' && (
                    <div className="flex flex-wrap items-center gap-2 pt-0.5 text-xs text-slate-700 dark:text-slate-200">
                      <label htmlFor="busy-min-hours" className="font-medium">
                        Durée minimale du rendez-vous :
                      </label>
                      <div className="inline-flex items-center gap-1.5">
                        <input
                          id="busy-min-hours"
                          type="number"
                          min={0.5}
                          max={24}
                          step={0.5}
                          value={config.busyMinHours}
                          onChange={e => {
                            const val = parseFloat(e.target.value);
                            handleConfigChange(prev => ({
                              ...prev,
                              busyMinHours:
                                Number.isFinite(val) && val > 0
                                  ? Math.min(24, Math.max(0.5, val))
                                  : 4,
                            }));
                          }}
                          className="w-20 px-2.5 py-1 text-xs font-mono rounded-lg border border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                        <span className="font-semibold text-slate-600 dark:text-slate-300">h</span>
                      </div>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        (les réunions plus courtes n&apos;activeront pas le répondeur)
                      </span>
                    </div>
                  )}
                </div>
              )}

              {/* Configurable Eve-of-Return Cutoff */}
              {(config.triggers.includes('holiday') || config.triggers.includes('day_off')) && (
                <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200">
                    <Clock className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                    <span>Coupure avant le jour de reprise (Congés &amp; Jours off) :</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {[
                      {
                        id: 'eve_end' as OutlookEveCutoffMode,
                        label: 'Fin de la veille',
                        hint: 'Ex. lundi 17h30',
                      },
                      {
                        id: 'fixed_time' as OutlookEveCutoffMode,
                        label: 'Heure fixe la veille',
                        hint: 'Choix HH:MM',
                      },
                      {
                        id: 'until_return' as OutlookEveCutoffMode,
                        label: 'Jusqu’à la reprise',
                        hint: 'Sans coupure veille',
                      },
                    ].map(modeOpt => {
                      const active = normalizeEveCutoffMode(config.eveCutoffMode) === modeOpt.id;
                      return (
                        <label
                          key={modeOpt.id}
                          className={`flex items-start gap-2 p-2.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                            active
                              ? 'bg-white dark:bg-slate-900 border-indigo-400 dark:border-indigo-600 font-semibold text-slate-900 dark:text-slate-100'
                              : 'bg-white/60 dark:bg-slate-900/40 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          <input
                            type="radio"
                            name="eveCutoffMode"
                            value={modeOpt.id}
                            checked={active}
                            onChange={() =>
                              handleConfigChange(prev => ({
                                ...prev,
                                eveCutoffMode: modeOpt.id,
                                eveCutoffTime: prev.eveCutoffTime || '18:00',
                              }))
                            }
                            className="mt-0.5 text-indigo-600 focus:ring-indigo-500"
                          />
                          <div className="min-w-0">
                            <div>{modeOpt.label}</div>
                            <div className="text-[10px] font-normal text-slate-500 dark:text-slate-400">
                              {modeOpt.hint}
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                  {normalizeEveCutoffMode(config.eveCutoffMode) === 'fixed_time' && (
                    <div className="flex flex-wrap items-center gap-2 pt-0.5 text-xs text-slate-700 dark:text-slate-200">
                      <label htmlFor="eve-cutoff-time" className="font-medium">
                        Couper la veille à partir de :
                      </label>
                      <input
                        id="eve-cutoff-time"
                        type="time"
                        value={normalizeEveCutoffTime(config.eveCutoffTime)}
                        onChange={e =>
                          handleConfigChange(prev => ({
                            ...prev,
                            eveCutoffTime: normalizeEveCutoffTime(e.target.value),
                          }))
                        }
                        className="px-2.5 py-1 text-xs font-mono rounded-lg border border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Audience + Lang */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="outlook-external-audience"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1.5"
                >
                  Destinataires externes (hors organisation)
                </label>
                <select
                  id="outlook-external-audience"
                  value={config.externalAudience}
                  onChange={e =>
                    handleConfigChange(prev => ({
                      ...prev,
                      externalAudience: e.target.value as OutlookExternalAudience,
                    }))
                  }
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  <option value="all">Tout le monde (externe + interne)</option>
                  <option value="contactsOnly">Uniquement mes contacts Outlook</option>
                  <option value="none">Interne uniquement (aucun externe)</option>
                </select>
              </div>
              <div>
                <label
                  htmlFor="outlook-lang-select"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1.5"
                >
                  Langue des dates &amp; statuts injectés
                </label>
                <div className="flex items-center gap-2">
                  <select
                    id="outlook-lang-select"
                    value={config.lang === 'en' ? 'en' : 'fr'}
                    onChange={e =>
                      handleConfigChange(prev => ({
                        ...prev,
                        lang: e.target.value === 'en' ? 'en' : 'fr',
                      }))
                    }
                    className="flex-1 px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    <option value="fr">Français</option>
                    <option value="en">English</option>
                  </select>
                  <button
                    type="button"
                    onClick={() =>
                      handleConfigChange(prev => ({
                        ...prev,
                        template:
                          prev.lang === 'en'
                            ? DEFAULT_OUTLOOK_OOO_TEMPLATE_EN
                            : DEFAULT_OUTLOOK_OOO_TEMPLATE_FR,
                      }))
                    }
                    className="px-3 py-2 text-xs font-medium rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer whitespace-nowrap"
                  >
                    Modèle par défaut
                  </button>
                </div>
              </div>
            </div>

            {/* Dynamic Tag Chips */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                  <Tag className="w-3.5 h-3.5 text-indigo-500" />
                  Balises dynamiques cliquables (insertion au curseur) :
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {TEMPLATE_TAGS.map(item => (
                  <button
                    key={item.tag}
                    type="button"
                    onClick={() => handleInsertTag(item.tag)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200/80 dark:border-indigo-800 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 transition-colors cursor-pointer"
                    title={`Insérer ${item.tag}`}
                  >
                    <code className="font-mono font-semibold">{item.tag}</code>
                    <span className="text-indigo-500/80 dark:text-indigo-400/80">· {item.label}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Main Template Editor with Optional Per-Trigger Tabs */}
            <div className="space-y-2.5">
              {/* Trigger message selector tabs */}
              <div className="space-y-1.5">
                <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                  Message par motif (optionnel — laisse vide pour utiliser le modèle par défaut) :
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {TEMPLATE_TABS.map(tab => {
                    const isSelected = activeTemplateTab === tab.id;
                    const hasCustom =
                      tab.id !== 'default' && Boolean(config.triggerTemplates?.[tab.id]?.trim());
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setActiveTemplateTab(tab.id)}
                        title={tab.label}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer ${
                          isSelected
                            ? 'bg-slate-900 dark:bg-indigo-600 text-white border-slate-900 dark:border-indigo-500'
                            : 'bg-slate-50 dark:bg-slate-800/70 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-indigo-300 dark:hover:border-indigo-700'
                        }`}
                      >
                        <span>{tab.shortLabel}</span>
                        {hasCustom && (
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              isSelected ? 'bg-emerald-300' : 'bg-emerald-500'
                            }`}
                            aria-label="Message personnalisé défini"
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {(() => {
                const activeEditorValue = getCurrentEditorTemplate(config);
                const activeTabMeta = TEMPLATE_TABS.find(t => t.id === activeTemplateTab);
                const isCustomTab = activeTemplateTab !== 'default';
                const editorIsHtml = isHtmlOutlookTemplate(activeEditorValue || (isCustomTab ? '' : config.template));
                return (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <label
                          htmlFor="outlook-ooo-template"
                          className="text-xs font-semibold text-slate-700 dark:text-slate-200"
                        >
                          {isCustomTab
                            ? `Message dédié : ${activeTabMeta?.label}`
                            : 'Message modèle du répondeur automatique'}
                        </label>
                        {editorIsHtml && (
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-indigo-950/80 text-indigo-700 dark:text-indigo-300">
                            Mode HTML
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {isCustomTab && activeEditorValue.trim() && (
                          <button
                            type="button"
                            onClick={() => setCurrentEditorTemplate(() => '')}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800 hover:bg-amber-100 dark:hover:bg-amber-900/50 transition-colors cursor-pointer"
                            title="Revenir au modèle par défaut pour ce motif"
                          >
                            <span>Utiliser le modèle par défaut</span>
                          </button>
                        )}
                        <input
                          ref={htmlImportInputRef}
                          type="file"
                          accept=".html,.htm,.txt,text/html,text/plain"
                          onChange={e => void handleHtmlFileSelected(e)}
                          className="hidden"
                        />
                        <button
                          type="button"
                          onClick={() => triggerHtmlImport('signature')}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 transition-colors cursor-pointer"
                          title="Ajouter votre signature HTML en bas du message actuel"
                        >
                          <Upload className="w-3 h-3" />
                          <span>+ Signature .html</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => triggerHtmlImport('replace')}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors cursor-pointer"
                          title="Remplacer le message par un fichier HTML complet"
                        >
                          <Upload className="w-3 h-3" />
                          <span>Importer .html</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            handleDownloadHtmlFile(
                              activeTemplateTab === 'default'
                                ? 'modele-repondeur.html'
                                : `modele-repondeur-${activeTemplateTab}.html`,
                              isHtmlOutlookTemplate(activeEditorValue || config.template)
                                ? sanitizeOutlookEmailHtml(activeEditorValue || config.template)
                                : formatReplyMessageHtml(activeEditorValue || config.template)
                            )
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors cursor-pointer"
                          title="Exporter ce modèle (avec balises) en fichier .html"
                        >
                          <Download className="w-3 h-3" />
                          <span>Exporter .html</span>
                        </button>
                      </div>
                    </div>
                    <textarea
                      id="outlook-ooo-template"
                      ref={templateRef}
                      rows={8}
                      value={activeEditorValue}
                      onChange={e => setCurrentEditorTemplate(() => e.target.value)}
                      className="w-full px-3.5 py-2.5 text-xs sm:text-sm font-mono leading-relaxed rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950/60 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      placeholder={
                        isCustomTab
                          ? `Laissez vide pour utiliser automatiquement le modèle par défaut lors d'un événement « ${activeTabMeta?.label} ».`
                          : DEFAULT_OUTLOOK_OOO_TEMPLATE_FR
                      }
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                      <span>
                        Texte simple ou HTML acceptés : les scripts et attributs dangereux sont automatiquement nettoyés.
                      </span>
                      <span className="font-mono text-[10px]">
                        {activeEditorValue.length} / 32 000 car.
                      </span>
                    </div>
                  </>
                );
              })()}
            </div>

            {/* Optional separate internal message */}
            <div className="border-t border-slate-100 dark:border-slate-800 pt-3">
              <button
                type="button"
                onClick={() => setShowInternalEditor(v => !v)}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-400 cursor-pointer"
              >
                {showInternalEditor ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                <span>Message interne distinct (optionnel, pour vos collègues)</span>
              </button>
              {showInternalEditor && (
                <div className="mt-2.5">
                  <textarea
                    rows={4}
                    value={config.internalTemplate || ''}
                    onChange={e =>
                      handleConfigChange(prev => ({ ...prev, internalTemplate: e.target.value }))
                    }
                    className="w-full px-3.5 py-2 text-xs font-mono leading-relaxed rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950/60 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    placeholder="Laissez vide pour envoyer le même message en interne et en externe."
                  />
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <span
                data-testid="preview-sync-status"
                className="text-[11px] text-slate-400 dark:text-slate-500"
              >
                {saving ? 'Mise à jour de l’aperçu...' : 'Aperçu synchronisé en direct.'}
              </span>
              <button
                type="button"
                onClick={() => void postOutlookAction('save_config', config)}
                disabled={saving}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold text-white bg-slate-900 dark:bg-indigo-600 hover:bg-indigo-600 dark:hover:bg-indigo-500 disabled:opacity-60 transition-colors cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
                <span>Appliquer à la session serveur</span>
              </button>
            </div>
          </section>
        </div>

        {/* Right Column: Simulator, Preview & Cron Export */}
        <div className="lg:col-span-5 space-y-6">
          {/* Card 3: Preview & Live Sync Actions */}
          <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 sm:p-6 shadow-xs space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <CalendarClock className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                3. Aperçu &amp; Synchronisation
              </h2>
              {isCustomTestTime && (
                <button
                  type="button"
                  onClick={() => {
                    setTestTimeInput(formatDateTimeLocal(new Date()));
                    setIsCustomTestTime(false);
                  }}
                  className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                >
                  Revenir à maintenant
                </button>
              )}
            </div>

            {/* Simulator timestamp picker */}
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="outlook-test-time"
                  className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200"
                >
                  <Clock className="w-3.5 h-3.5 text-slate-400" />
                  Simulateur de date / heure :
                </label>
                {isCustomTestTime && (
                  <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300">
                    Simulation active
                  </span>
                )}
              </div>
              <input
                id="outlook-test-time"
                type="datetime-local"
                value={testTimeInput}
                onChange={e => {
                  const nextVal = e.target.value;
                  setTestTimeInput(nextVal);
                  setIsCustomTestTime(Boolean(nextVal.trim()));
                }}
                onBlur={() => {
                  if (!testTimeInput.trim()) {
                    setTestTimeInput(formatDateTimeLocal(new Date()));
                    setIsCustomTestTime(false);
                  }
                }}
                className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            {/* Computed Decision Badge */}
            {preview && (
              <div
                className={`p-3.5 rounded-xl border text-xs space-y-1 ${
                  preview.shouldBeActive
                    ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800/80 text-amber-900 dark:text-amber-200'
                    : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                }`}
              >
                <div className="flex items-center justify-between gap-2 font-semibold">
                  <span>
                    {preview.shouldBeActive
                      ? `Répondeur ACTIF (${preview.matchedTrigger})`
                      : !config.enabled
                      ? 'Répondeur DÉSACTIVÉ (coupé manuellement)'
                      : 'Répondeur DÉSACTIVÉ (statut non ciblé ou coupé avant reprise)'}
                  </span>
                  {availabilityStatus && (
                    <span className="font-mono text-[11px] opacity-80">
                      {availabilityStatus.status}
                    </span>
                  )}
                </div>
                <div className="text-[11px] opacity-90 space-y-0.5">
                  <div>
                    {!config.enabled ? (
                      <>Cochez <strong>Répondeur activé</strong> dans la section 2 pour autoriser l&apos;envoi automatique. · </>
                    ) : null}
                    Statut évalué : <strong>{availabilityStatus?.title || '—'}</strong>
                    {preview.payload.scheduledEndDateTime?.dateTime && (
                      <>
                        {' '}· Reprise :{' '}
                        <code
                          className="font-mono"
                          title={`${preview.payload.scheduledEndDateTime.dateTime} ${preview.payload.scheduledEndDateTime.timeZone || 'UTC'} · ${timezone}`}
                        >
                          {formatGraphDateTimeInTimezone(
                            preview.payload.scheduledEndDateTime.dateTime,
                            preview.payload.scheduledEndDateTime.timeZone,
                            timezone
                          )}
                        </code>
                      </>
                    )}
                  </div>
                  {preview.shouldBeActive && preview.autoOffAtText && (
                    <div className="font-medium text-amber-800 dark:text-amber-300">
                      Coupure automatique prévue : actif jusqu&apos;à <strong>{preview.autoOffAtText}</strong>
                    </div>
                  )}
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowPreviewModal(true)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
            >
              <Eye className="w-3.5 h-3.5" />
              <span>Voir le rendu HTML</span>
            </button>

            {/* Action Buttons */}
            <div className="flex flex-col sm:flex-row gap-2.5">
              <button
                type="button"
                onClick={() => void postOutlookAction('sync', config)}
                disabled={
                  syncing ||
                  (config.deliveryMode === 'graph' && !connection.connected) ||
                  (config.deliveryMode === 'imap' && !imapConnection.configured)
                }
                className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 transition-colors cursor-pointer shadow-xs"
              >
                <Send className="w-3.5 h-3.5" />
                <span>
                  {syncing
                    ? 'Exécution...'
                    : config.deliveryMode === 'powerautomate'
                    ? 'Rafraîchir l’évaluation'
                    : config.deliveryMode === 'imap'
                    ? 'Vérifier & répondre (IMAP)'
                    : 'Synchroniser Outlook maintenant'}
                </span>
              </button>
              {config.deliveryMode === 'graph' && (
                <button
                  type="button"
                  onClick={() => void postOutlookAction('disable', config)}
                  disabled={syncing || !connection.connected}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-red-50 dark:hover:bg-red-950/50 hover:text-red-600 dark:hover:text-red-400 border border-slate-200 dark:border-slate-700 disabled:opacity-50 transition-colors cursor-pointer"
                >
                  <Power className="w-3.5 h-3.5" />
                  <span>Couper</span>
                </button>
              )}
            </div>

            {/* Live Mailbox state if read (Graph mode) */}
            {config.deliveryMode === 'graph' && mailboxSetting && (
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 text-xs space-y-1">
                <div className="font-semibold text-slate-800 dark:text-slate-200">
                  État actuel enregistré dans Outlook : <code className="font-mono text-indigo-600 dark:text-indigo-400">{mailboxSetting.status}</code>
                </div>
                {mailboxSetting.scheduledEndDateTime?.dateTime && (
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Fin programmée : {mailboxSetting.scheduledEndDateTime.dateTime} ({mailboxSetting.scheduledEndDateTime.timeZone})
                  </div>
                )}
              </div>
            )}
            {config.deliveryMode === 'graph' && mailboxError && (
              <div className="text-xs text-red-600 dark:text-red-400">{mailboxError}</div>
            )}
          </section>

          {/* Card 4: Cron & .env Export */}
          <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 sm:p-6 shadow-xs space-y-3.5">
            <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <FileCode className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              4. Automatisation (Vercel / Cron) &amp; Variables .env
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              Sur un hébergement sans état (Vercel), enregistrez ces variables dans vos paramètres d&apos;environnement et utilisez l&apos;endpoint ci-dessous.
            </p>

            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                <span>
                  {config.deliveryMode === 'powerautomate'
                    ? 'Endpoint Power Automate (Évaluation JSON)'
                    : 'Endpoint de synchronisation automatique (Cron)'}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    handleCopy(
                      'cronUrl',
                      config.deliveryMode === 'powerautomate' ? evaluateUrl : cronSyncUrl
                    )
                  }
                  className="text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                >
                  {copiedKey === 'cronUrl' ? 'Copié' : 'Copier'}
                </button>
              </div>
              <code className="block text-[11px] font-mono text-slate-800 dark:text-slate-200 break-all">
                GET {config.deliveryMode === 'powerautomate' ? evaluateUrl : cronSyncUrl}
              </code>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                En-tête requis : <code className="font-mono">Authorization: Bearer &lt;CRON_SECRET&gt;</code>
              </div>
            </div>

            <button
              type="button"
              onClick={handleGenerateEnvExport}
              disabled={loadingEnvExport}
              className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-800 dark:text-slate-100 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 transition-colors cursor-pointer"
            >
              <FileCode className="w-3.5 h-3.5" />
              <span>
                {loadingEnvExport
                  ? 'Génération...'
                  : 'Exporter mes variables .env / Vercel'}
              </span>
            </button>

            {envExport && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-950 text-slate-100 p-3 space-y-2">
                <div className="flex items-center justify-between text-[11px] text-slate-400">
                  <span>À coller dans .env ou Vercel Environment Variables (secret confidentiel)</span>
                  <button
                    type="button"
                    onClick={() => handleCopy('env', envExport)}
                    className="inline-flex items-center gap-1 text-indigo-400 hover:underline cursor-pointer"
                  >
                    {copiedKey === 'env' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedKey === 'env' ? 'Copié' : 'Copier'}</span>
                  </button>
                </div>
                {isHtmlOutlookTemplate(config.template) && (
                  <p className="text-[11px] text-amber-300/90 leading-relaxed">
                    Format <code className="font-mono">b64:...</code> sur une seule ligne : évite que Vercel n&apos;échappe les guillemets HTML (<code className="font-mono">\&quot;</code>). Dans l&apos;interface Vercel, collez la valeur avec ou sans les guillemets extérieurs : les deux sont automatiquement pris en charge.
                  </p>
                )}
                <pre className="text-[11px] font-mono overflow-x-auto whitespace-pre-wrap break-all leading-relaxed">
                  {envExport}
                </pre>
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Full-Width Rendered Email Preview Modal */}
      {showPreviewModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs"
          onClick={() => setShowPreviewModal(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="outlook-preview-modal-title"
            onClick={e => e.stopPropagation()}
            className="w-full max-w-4xl max-h-[90vh] flex flex-col bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden"
          >
            {(() => {
              const previewHtml =
                preview?.renderedHtml ||
                (preview?.renderedText ? formatReplyMessageHtml(preview.renderedText) : '');
              const hasRichHtml = Boolean(preview?.isHtml || isHtmlOutlookTemplate(config.template));
              return (
                <>
                  <div className="px-5 py-3.5 bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-3 shrink-0">
                    <div className="flex flex-wrap items-center gap-3">
                      <h2
                        id="outlook-preview-modal-title"
                        className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2"
                      >
                        <Eye className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                        Rendu du message envoyé
                      </h2>
                      <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-600 overflow-hidden text-xs font-medium">
                        <button
                          type="button"
                          onClick={() => setPreviewViewMode('visual')}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 cursor-pointer ${
                            previewViewMode === 'visual'
                              ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400'
                              : 'bg-transparent text-slate-500 dark:text-slate-400 hover:text-slate-700'
                          }`}
                        >
                          <Eye className="w-3 h-3" />
                          <span>Aperçu visuel</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setPreviewViewMode('html')}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 cursor-pointer ${
                            previewViewMode === 'html'
                              ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400'
                              : 'bg-transparent text-slate-500 dark:text-slate-400 hover:text-slate-700'
                          }`}
                        >
                          <Code2 className="w-3 h-3" />
                          <span>Code HTML</span>
                        </button>
                      </div>
                    </div>
                    <div className="flex items-center gap-3 text-xs font-semibold">
                      <button
                        type="button"
                        onClick={() =>
                          preview &&
                          handleCopy(
                            'preview',
                            previewViewMode === 'html' ? previewHtml : preview.renderedText
                          )
                        }
                        className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                      >
                        {copiedKey === 'preview' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>
                          {copiedKey === 'preview'
                            ? 'Copié'
                            : previewViewMode === 'html'
                            ? 'Copier HTML'
                            : 'Copier le texte'}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          previewHtml && handleDownloadHtmlFile('repondeur-outlook.html', previewHtml)
                        }
                        className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-400 cursor-pointer"
                        title="Télécharger le HTML final avec balises résolues"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Télécharger .html</span>
                      </button>
                      <button
                        ref={previewCloseButtonRef}
                        type="button"
                        onClick={() => setShowPreviewModal(false)}
                        aria-label="Fermer l'aperçu HTML"
                        className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-700 transition-colors cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                  <div className="flex-1 overflow-auto min-h-0">
                    {previewViewMode === 'html' ? (
                      <pre className="p-4 bg-slate-950 text-slate-100 text-[11px] font-mono overflow-x-auto whitespace-pre-wrap break-all leading-relaxed min-h-[260px]">
                        {previewHtml || 'Chargement du HTML...'}
                      </pre>
                    ) : hasRichHtml && previewHtml ? (
                      <iframe
                        sandbox=""
                        title="Aperçu HTML du message"
                        srcDoc={previewHtml}
                        className="w-full min-h-[420px] bg-white border-0 block"
                      />
                    ) : (
                      <div className="p-6 bg-white dark:bg-slate-950 text-sm text-slate-800 dark:text-slate-200 whitespace-pre-line leading-relaxed min-h-[220px]">
                        {preview?.renderedText || 'Chargement de l’aperçu...'}
                      </div>
                    )}
                  </div>
                  <div className="px-5 py-3 bg-slate-50 dark:bg-slate-800/60 border-t border-slate-200 dark:border-slate-700 flex justify-end shrink-0">
                    <button
                      type="button"
                      onClick={() => setShowPreviewModal(false)}
                      className="px-4 py-1.5 rounded-xl text-xs font-semibold bg-slate-900 dark:bg-indigo-600 hover:bg-indigo-600 dark:hover:bg-indigo-500 text-white transition-colors cursor-pointer"
                    >
                      Fermer
                    </button>
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}
    </div>
  );
};
