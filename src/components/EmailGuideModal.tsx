import React from 'react';
import {
  HelpCircle,
  Lightbulb,
  Server,
  Layers,
  ShieldCheck,
  CalendarCheck2,
  CalendarClock,
  CalendarOff,
  FlaskConical,
  Lock,
  MailCheck,
} from 'lucide-react';

export const EmailGuideModal: React.FC = () => {
  return (
    <div className="max-w-4xl mx-auto space-y-8 pb-16">
      {/* Header */}
      <div className="text-center space-y-3">
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800/70 text-indigo-700 dark:text-indigo-300 text-xs font-semibold">
          <Lightbulb className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
          Comprendre & Configurer
        </div>
        <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-slate-50 tracking-tight">
          Comment fonctionne une image dynamique dans un e-mail ?
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 max-w-2xl mx-auto">
          Découvrez les coulisses techniques et suivez le tutoriel pas-à-pas pour intégrer votre badge dans Gmail, Outlook ou Apple Mail.
        </p>
      </div>

      {/* Explanatory Cards Grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 shadow-xs space-y-3">
          <div className="w-10 h-10 rounded-xl bg-blue-100 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300 flex items-center justify-center">
            <Server className="w-5 h-5" />
          </div>
          <h3 className="font-bold text-sm text-slate-900 dark:text-slate-100">1. Génération à la volée</h3>
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            Plutôt qu'un fichier figé sur disque, notre serveur calcule en une fraction de seconde votre disponibilité exacte (agenda + horaires) chaque fois que l'image est appelée.
          </p>
        </div>

        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 shadow-xs space-y-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 flex items-center justify-center">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <h3 className="font-bold text-sm text-slate-900 dark:text-slate-100">2. En-têtes Anti-Cache</h3>
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            L'image est servie avec <code className="bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 px-1 py-0.5 rounded text-[10px]">Cache-Control: no-cache, no-store</code>. Ainsi, à chaque fois qu'un correspondant ouvre votre e-mail, son client télécharge le statut le plus récent.
          </p>
        </div>

        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 shadow-xs space-y-3">
          <div className="w-10 h-10 rounded-xl bg-violet-100 dark:bg-violet-950/70 text-violet-700 dark:text-violet-300 flex items-center justify-center">
            <Layers className="w-5 h-5" />
          </div>
          <h3 className="font-bold text-sm text-slate-900 dark:text-slate-100">3. Formats PNG & SVG</h3>
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            Le format <strong>PNG</strong> garantit une compatibilité totale avec tous les clients (y compris Outlook desktop). Le <strong>SVG</strong> offre un rendu vectoriel Retina ultra-net avec animations.
          </p>
        </div>
      </div>

      {/* Webmail Proxy Cache Notice */}
      <div className="rounded-2xl border border-amber-200/80 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/30 p-5 flex items-start gap-3.5">
        <HelpCircle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
        <div className="space-y-1 text-xs leading-relaxed text-amber-950 dark:text-amber-100">
          <p className="font-bold">À savoir : cache proxy des webmails (Gmail &amp; Apple Mail)</p>
          <p className="text-amber-900/90 dark:text-amber-200/90">
            Gmail (<code className="font-mono bg-amber-100/80 dark:bg-amber-900/60 px-1 py-0.5 rounded text-[11px]">googleusercontent.com</code>) et{' '}
            <strong>Apple Mail Privacy Protection</strong> passent les images par leurs propres serveurs proxy et peuvent conserver en cache l'image d'un e-mail déjà ouvert pendant plusieurs minutes à quelques heures. En revanche, chaque nouvel e-mail ouvert déclenche un appel frais, et le lien cliquable vers votre <strong>page publique</strong> (ainsi que le flux <code className="font-mono">/api/badge.json</code>) reflète toujours votre statut à la seconde près.
          </p>
        </div>
      </div>

      {/* Exceptional Workdays & Closures Guide */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 sm:p-8 shadow-xs space-y-6">
        <div className="space-y-1.5">
          <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
            <CalendarCheck2 className="w-4 h-4" />
            <span>Exceptions ponctuelles</span>
          </div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
            Jours travaillés &amp; congés exceptionnels (via votre agenda ou le .env)
          </h2>
          <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
            Vous ne travaillez pas le lundi mais devez assurer une permanence exceptionnelle, ou au contraire poser un jeudi off ? Pilotez-le directement depuis votre agenda Google Calendar / Outlook / Apple Calendar sans modifier le serveur.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Exceptional Opening */}
          <div className="p-4 sm:p-5 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-800/60 space-y-2.5">
            <div className="flex items-center gap-2 font-bold text-sm text-emerald-950 dark:text-emerald-100">
              <CalendarCheck2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span>Travailler un jour normalement off</span>
            </div>
            <p className="text-xs text-emerald-900/90 dark:text-emerald-200/90 leading-relaxed">
              Libellé <strong>seul</strong> (ex.{' '}
              <code className="font-mono font-semibold bg-white dark:bg-slate-900 px-1.5 py-0.5 rounded border border-emerald-200 dark:border-emerald-800">Travail</code>
              ) ou <strong>entre crochets</strong> avec texte/horaires (ex.{' '}
              <code className="font-mono font-semibold bg-white dark:bg-slate-900 px-1.5 py-0.5 rounded border border-emerald-200 dark:border-emerald-800">[Travail] Permanence</code>
              ,{' '}
              <code className="font-mono font-semibold bg-white dark:bg-slate-900 px-1.5 py-0.5 rounded border border-emerald-200 dark:border-emerald-800">[Travail 08:30-17:30]</code>
              ).
            </p>
            <p className="text-[11px] text-emerald-900/85 dark:text-emerald-200/85 leading-relaxed">
              <strong>Mots reconnus :</strong> <code className="font-mono">Travail</code>, <code className="font-mono">Travail exceptionnel</code>, <code className="font-mono">Jour travaillé</code>, <code className="font-mono">Ouvert</code>, <code className="font-mono">Ouverture</code>, <code className="font-mono">Ouverture exceptionnelle</code>, <code className="font-mono">Work</code>, <code className="font-mono">Open</code>.
            </p>
            <ul className="space-y-1 text-[11px] text-emerald-900/85 dark:text-emerald-200/85 list-disc list-inside">
              <li>
                Conseil : réglez l&apos;événement sur <strong>« Libre / Disponible »</strong> afin de ne pas bloquer votre prise de rendez-vous.
              </li>
              <li>
                Vos réunions réelles de la journée gardent toujours la <strong>priorité au 1er plan</strong>.
              </li>
            </ul>
          </div>

          {/* Exceptional Closure */}
          <div className="p-4 sm:p-5 rounded-xl bg-violet-50/70 dark:bg-violet-950/30 border border-violet-200/80 dark:border-violet-800/60 space-y-2.5">
            <div className="flex items-center gap-2 font-bold text-sm text-violet-950 dark:text-violet-100">
              <CalendarOff className="w-4 h-4 text-violet-600 dark:text-violet-400 shrink-0" />
              <span>Poser un congé ou jour férié</span>
            </div>
            <p className="text-xs text-violet-900/90 dark:text-violet-200/90 leading-relaxed">
              En journée entière (ou ≥ 6 h), libellé <strong>seul</strong> (ex.{' '}
              <code className="font-mono font-semibold bg-white dark:bg-slate-900 px-1.5 py-0.5 rounded border border-violet-200 dark:border-violet-800">Off</code>
              ,{' '}
              <code className="font-mono font-semibold bg-white dark:bg-slate-900 px-1.5 py-0.5 rounded border border-violet-200 dark:border-violet-800">Férié</code>
              ) ou <strong>entre crochets</strong> (ex.{' '}
              <code className="font-mono font-semibold bg-white dark:bg-slate-900 px-1.5 py-0.5 rounded border border-violet-200 dark:border-violet-800">[Congés] Formation</code>
              ,{' '}
              <code className="font-mono font-semibold bg-white dark:bg-slate-900 px-1.5 py-0.5 rounded border border-violet-200 dark:border-violet-800">[Férié] Saint-Éloi</code>
              ).
            </p>
            <p className="text-[11px] text-violet-900/85 dark:text-violet-200/85 leading-relaxed">
              <strong>Congés / absences :</strong> <code className="font-mono">Off</code>, <code className="font-mono">Congé</code>, <code className="font-mono">Congés</code>, <code className="font-mono">Repos</code>, <code className="font-mono">Vacance</code>, <code className="font-mono">Vacances</code>, <code className="font-mono">Fermé</code>, <code className="font-mono">Fermeture</code>, <code className="font-mono">Closed</code>, <code className="font-mono">Vacation</code>.
              <br />
              <strong>Jours fériés :</strong> <code className="font-mono">Férié</code>, <code className="font-mono">Jour férié</code>, <code className="font-mono">Holiday</code>.
            </p>
            <ul className="space-y-1 text-[11px] text-violet-900/85 dark:text-violet-200/85 list-disc list-inside">
              <li>
                Affiche <strong>En congés</strong> / <strong>Jour férié</strong> avec reprise au prochain jour ouvré, sans fausser le compteur de RDV.
              </li>
              <li>
                Un bloc <code className="font-mono">[Off]</code> de moins de 6 h (ex. 14h–16h) ne bloque que ces heures-là.
              </li>
            </ul>
          </div>
        </div>

        <div className="p-3.5 rounded-xl bg-rose-50/60 dark:bg-rose-950/25 border border-rose-200/80 dark:border-rose-800/60 text-xs text-rose-950 dark:text-rose-100 space-y-1.5">
          <div className="flex items-center gap-2 font-semibold">
            <CalendarClock className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
            <span>Afficher un libellé public sur un RDV (optionnel, entre crochets uniquement)</span>
          </div>
          <p className="leading-relaxed text-rose-900/90 dark:text-rose-200/90">
            Pour afficher volontairement un titre sur un créneau occupé (sans le transformer en congé), utilisez un tag entre crochets :{' '}
            <code className="font-mono font-semibold bg-white/80 dark:bg-slate-900 px-1 py-0.5 rounded">[Formation] Expert médical</code>,{' '}
            <code className="font-mono font-semibold bg-white/80 dark:bg-slate-900 px-1 py-0.5 rounded">[RDV] RDV famille</code> ou{' '}
            <code className="font-mono font-semibold bg-white/80 dark:bg-slate-900 px-1 py-0.5 rounded">[Public] Réunion direction</code>.
            Tags reconnus : <code className="font-mono">Formation</code>, <code className="font-mono">RDV</code>, <code className="font-mono">Rendez-vous</code>, <code className="font-mono">Réunion</code>, <code className="font-mono">Meeting</code>, <code className="font-mono">Consultation</code>, <code className="font-mono">Atelier</code>, <code className="font-mono">Séminaire</code>, <code className="font-mono">Congrès</code>, <code className="font-mono">Colloque</code>, <code className="font-mono">Cours</code>, <code className="font-mono">Garde</code>, <code className="font-mono">Astreinte</code>, <code className="font-mono">Déplacement</code>, <code className="font-mono">Visite</code>, <code className="font-mono">Événement</code>, <code className="font-mono">Event</code>, <code className="font-mono">Public</code>, <code className="font-mono">Afficher</code>.
          </p>
          <p className="text-[11px] text-rose-900/80 dark:text-rose-200/80 leading-relaxed">
            <strong>Confidentialité garantie :</strong> sans crochets (ex. <em>« RDV famille »</em>, <em>« Formation Expert »</em>) ou avec un tag inconnu (ex. <em>« [Confidentiel] M. X »</em>), rien n&apos;est exposé — le créneau reste affiché <strong>Créneau réservé</strong>.
          </p>
        </div>

        <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300 space-y-1.5">
          <div className="flex items-center gap-2 font-semibold text-slate-800 dark:text-slate-100">
            <FlaskConical className="w-4 h-4 text-amber-500 shrink-0" />
            <span>Syntaxes, libellés optionnels &amp; confidentialité</span>
          </div>
          <p className="leading-relaxed">
            Insensible à la casse et aux accents. 3 formes fonctionnent : le <strong>mot seul</strong> (ex. <code className="font-mono">Off</code>, <code className="font-mono">Travail</code>), les <strong>crochets</strong> avec ou sans texte ajouté (ex. <code className="font-mono">[Off] Pont</code>, <code className="font-mono">[Travail] Permanence</code>), ou les préfixes <code className="font-mono">DispoLive: ...</code> / <code className="font-mono">#DispoLive-...</code>. La balise seule n&apos;affiche que la date ; le texte ajouté après devient le libellé affiché. Les titres ordinaires multi-mots sans crochets (ex. <em>« Réunion de travail »</em>, <em>« Congés Jean »</em>) sont ignorés et restent anonymes. Note : <code className="font-mono">Formation</code> seul reste compté comme un RDV occupé anonyme — utilisez <code className="font-mono">[Formation] ...</code> pour afficher un titre public ou <code className="font-mono">[Off] Formation</code> / <code className="font-mono">[Congés] Formation</code> pour le classer en absence. Pour des règles permanentes côté serveur, utilisez{' '}
            <code className="font-mono font-semibold">SCHEDULE_OPENINGS</code> / <code className="font-mono font-semibold">SCHEDULE_CLOSURES</code> dans <code className="font-mono">.env</code>, ou testez dans le <strong>Bac à sable du Simulateur</strong>.
          </p>
        </div>

        <div className="p-3.5 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200/80 dark:border-indigo-800/60 text-xs text-indigo-950 dark:text-indigo-100 space-y-1">
          <div className="flex items-center gap-2 font-semibold">
            <Lock className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
            <span>Protéger la page publique par mot de passe (optionnel)</span>
          </div>
          <p className="leading-relaxed text-indigo-900/90 dark:text-indigo-200/90">
            Ajoutez <code className="font-mono font-semibold bg-white/80 dark:bg-slate-900 px-1 py-0.5 rounded">PUBLIC_PASSWORD</code> dans votre <code className="font-mono">.env</code> pour réserver la page publique (et <code className="font-mono">/api/status</code>) aux personnes disposant du mot de passe. Sans cette variable, la page reste librement accessible. Définissez aussi <code className="font-mono font-semibold bg-white/80 dark:bg-slate-900 px-1 py-0.5 rounded">STUDIO_PASSWORD</code> pour séparer l&apos;accès administrateur de l&apos;accès visiteur.
          </p>
        </div>

        <div className="p-3.5 rounded-xl bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200/80 dark:border-sky-800/60 text-xs text-sky-950 dark:text-sky-100 space-y-1">
          <div className="flex items-center gap-2 font-semibold">
            <MailCheck className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
            <span>Répondeur automatique e-mail &amp; Outlook (3 modes compatibles)</span>
          </div>
          <p className="leading-relaxed text-sky-900/90 dark:text-sky-200/90">
            L&apos;onglet <strong>Répondeur Outlook</strong> permet de personnaliser votre message d&apos;absence avec la date de reprise (<code className="font-mono font-semibold">{'{{date_reprise}}'}</code>, <code className="font-mono font-semibold">{'{{heure_reprise}}'}</code>, <code className="font-mono font-semibold">{'{{reprise}}'}</code>), un filtre optionnel sur la durée des réunions (<em>journée complète</em> ou <em>&ge; X heures</em>), et 3 modes : <strong>Power Automate</strong> via <code className="font-mono font-semibold">/api/outlook-ooo/evaluate</code> (sans accès Entra ID), <strong>Microsoft Graph OAuth</strong>, ou <strong>IMAP / SMTP</strong> via <code className="font-mono font-semibold">/api/outlook-ooo-sync</code>.
          </p>
        </div>
      </div>

      {/* Step by Step Tutorials */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 sm:p-8 shadow-xs space-y-8">
        <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
          Guide d'installation pas-à-pas par messagerie
        </h2>

        {/* Gmail Guide */}
        <div className="space-y-4">
          <div className="flex items-center gap-2 font-bold text-sm text-slate-900 dark:text-slate-100">
            <div className="w-6 h-6 rounded-md bg-red-100 dark:bg-red-950/70 text-red-600 dark:text-red-300 flex items-center justify-center font-bold text-xs">
              G
            </div>
            Pour Gmail (Google Workspace & Personnel)
          </div>
          <ol className="list-decimal list-inside space-y-2 text-xs sm:text-sm text-slate-600 dark:text-slate-300 ml-2">
            <li>Dans DispoLive, allez dans l'onglet <strong>Générateur de Signature</strong> et cliquez sur <strong>Copier la signature visuelle (Ctrl+V)</strong> (ou copiez le <strong>Lien direct vers l'image (.png)</strong>).</li>
            <li>Ouvrez Gmail sur votre navigateur et cliquez sur la <strong>Roue crantée ⚙️</strong> en haut à droite &gt; <strong>Voir tous les paramètres</strong>.</li>
            <li>Faites défiler jusqu'à la section <strong>Signature</strong>.</li>
            <li>Collez directement avec <strong>Ctrl+V</strong> / <strong>Cmd+V</strong>, ou utilisez l'icône <strong>Insérer une image 🖼️</strong> &gt; <strong>"Adresse Web (URL)"</strong> pour n'ajouter que le badge.</li>
            <li>Gmail affiche immédiatement le voyant dynamique ! Cliquez sur <strong>Enregistrer les modifications</strong> en bas de page.</li>
          </ol>
        </div>

        {/* Outlook Guide */}
        <div className="space-y-4 pt-6 border-t border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2 font-bold text-sm text-slate-900 dark:text-slate-100">
            <div className="w-6 h-6 rounded-md bg-blue-100 dark:bg-blue-950/70 text-blue-600 dark:text-blue-300 flex items-center justify-center font-bold text-xs">
              O
            </div>
            Pour Microsoft Outlook
          </div>
          <ol className="list-decimal list-inside space-y-2 text-xs sm:text-sm text-slate-600 dark:text-slate-300 ml-2">
            <li>Dans DispoLive, cliquez sur <strong>Copier le code HTML</strong> dans l'onglet Signature.</li>
            <li>Dans Outlook Web : Paramètres &gt; Courrier &gt; Composer et répondre &gt; Signature électronique &gt; Collez le code.</li>
            <li>Dans Outlook Desktop : Fichier &gt; Options &gt; Courrier &gt; Signatures &gt; Collez le bloc de signature ou insérez l'image en cochant "Lier au fichier" lors de l'insertion d'image.</li>
          </ol>
        </div>

        {/* Apple Mail */}
        <div className="space-y-4 pt-6 border-t border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2 font-bold text-sm text-slate-900 dark:text-slate-100">
            <div className="w-6 h-6 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center justify-center font-bold text-xs">
              A
            </div>
            Pour Apple Mail (Mac & iOS)
          </div>
          <ol className="list-decimal list-inside space-y-2 text-xs sm:text-sm text-slate-600 dark:text-slate-300 ml-2">
            <li>Ouvrez Mail &gt; Préférences &gt; <strong>Signatures</strong>.</li>
            <li>Collez la signature HTML générée directement dans l'éditeur de signature.</li>
            <li>Apple Mail affichera automatiquement le badge interactif avec son lien vers votre page publique !</li>
          </ol>
        </div>
      </div>

      {/* Vercel Deployment Card */}
      <div className="bg-gradient-to-br from-slate-900 to-indigo-950 rounded-2xl p-6 sm:p-8 text-white shadow-xl space-y-5 border border-slate-800">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-white text-black flex items-center justify-center font-black text-lg">
            ▲
          </div>
          <div>
            <h2 className="text-base sm:text-lg font-bold">
              Déploiement en 1 Clic sur Vercel
            </h2>
            <p className="text-xs text-slate-300">
              Le dépôt est 100% configuré pour Vercel (avec vercel.json et Vercel Serverless Functions dans /api).
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
          <div className="p-4 rounded-xl bg-white/10 border border-white/10 space-y-2">
            <div className="text-xs font-bold text-indigo-300">Étape 1 : GitHub</div>
            <p className="text-xs text-slate-200">
              Poussez ce projet sur votre compte GitHub (ou téléchargez les fichiers du dépôt).
            </p>
          </div>

          <div className="p-4 rounded-xl bg-white/10 border border-white/10 space-y-2">
            <div className="text-xs font-bold text-indigo-300">Étape 2 : Importer sur Vercel</div>
            <p className="text-xs text-slate-200">
              Sur <a href="https://vercel.com/new" target="_blank" rel="noreferrer" className="underline hover:text-white">vercel.com/new</a>, sélectionnez votre dépôt GitHub. Vercel détecte automatiquement Vite et les Serverless Functions.
            </p>
          </div>

          <div className="p-4 rounded-xl bg-white/10 border border-white/10 space-y-2">
            <div className="text-xs font-bold text-indigo-300">Étape 3 : Déployer !</div>
            <p className="text-xs text-slate-200">
              Cliquez sur <strong>Deploy</strong>. Votre image dynamique sera instantanément accessible sur <code className="bg-black/40 px-1 py-0.5 rounded text-[11px]">https://votre-projet.vercel.app/api/badge.png</code> !
            </p>
          </div>
        </div>

        <div className="p-3.5 rounded-xl bg-black/40 border border-white/10 text-xs text-slate-300 font-mono space-y-1">
          <div className="text-slate-400 text-[11px] font-sans font-medium">Ou via la CLI Vercel :</div>
          <div className="text-emerald-400">npm install -g vercel</div>
          <div className="text-emerald-400">vercel --prod</div>
        </div>
      </div>
    </div>
  );
};
