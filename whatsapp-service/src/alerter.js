/**
 * Email-Alerter fuer kritische Service-Ereignisse
 *
 * Pro Ausfall-Phase geht jede Mail-Art hoechstens einmal raus, und am Ende
 * (sofern ueberhaupt etwas gesendet wurde) genau eine Recovery-Mail. Mehrere
 * consecutive Disconnects ohne dazwischenliegendes 'open' fuehren NICHT zu
 * mehreren Mails derselben Art.
 *
 * Eskalation innerhalb einer Phase ist ausdruecklich erlaubt: eine fruehere
 * 'close'-Mail darf eine spaetere Mail mit Re-Pair-Link NICHT blockieren -
 * genau das hat im Oktober 2026 den Link verschluckt. Rangfolge:
 *   - 'close'               nur, wenn in dieser Phase noch nichts raus ist
 *   - 'reconnect_exhausted' nur, wenn noch keine Re-Pair-Mail raus ist
 *   - 'loggedOut' / 'pairing_required' (beide mit Link) einmal pro Phase
 *
 * Schutz gegen Mailfluten durch kurzzeitige Glitches:
 *   - 'close' (normaler Disconnect mit Reconnect-Versuch) wartet ALERT_MIN_DOWN_MS
 *     (Default 60s), bevor die Down-Mail rausgeht. Wenn die Verbindung in
 *     dieser Zeit wieder steht, wird der Timer abgebrochen und niemand
 *     bekommt eine Mail (weder Down noch Recovery).
 *   - 'loggedOut', 'pairing_required' und 'reconnect_exhausted' loesen die
 *     Mail sofort aus und brechen eine noch wartende 'close'-Mail ab.
 *
 * Konfiguration via .env (siehe .env.example). Wenn ALERT_TO oder
 * ALERT_SMTP_HOST nicht gesetzt sind, ist der Alerter komplett deaktiviert.
 */

const path = require('path');
const { logger, LOG_DIR } = require('./logger');

const DEFAULT_MIN_DOWN_MS = 60_000;

let transporter = null;
let enabled = false;
let cfg = null;
let minDownMs = DEFAULT_MIN_DOWN_MS;

// State-Maschine fuer Down/Recovery
let inDown = false;             // sind wir gerade in einer Down-Phase?
let sentKinds = new Set();      // welche Mail-Arten sind in DIESER Phase raus?
let pendingDownTimer = null;    // Timer fuer verzoegerte 'close'-Mail
let phaseKind = null;           // schwerster Grund der Phase (fuer Recovery-Betreff)

// Schwere der Gruende - bestimmt den Recovery-Betreff.
const KIND_RANK = { close: 0, reconnect_exhausted: 1, loggedOut: 2, pairing_required: 2 };
const REPAIR_KINDS = ['loggedOut', 'pairing_required'];

function initialize() {
    const to = process.env.ALERT_TO;
    const host = process.env.ALERT_SMTP_HOST;

    minDownMs = Number(process.env.ALERT_MIN_DOWN_MS) || DEFAULT_MIN_DOWN_MS;

    if (!to || !host) {
        enabled = false;
        logger.info('Email-Alerter deaktiviert (ALERT_TO oder ALERT_SMTP_HOST nicht gesetzt)');
        return;
    }

    let nodemailer;
    try {
        nodemailer = require('nodemailer');
    } catch (err) {
        logger.error({ err: err.message }, 'nodemailer nicht installiert - Email-Alerter deaktiviert');
        return;
    }

    cfg = {
        to,
        from: process.env.ALERT_FROM || `whatsapp-service@${require('os').hostname()}`,
        host,
        port: Number(process.env.ALERT_SMTP_PORT) || 587,
        secure: String(process.env.ALERT_SMTP_SECURE).toLowerCase() === 'true',
        user: process.env.ALERT_SMTP_USER || null,
        pass: process.env.ALERT_SMTP_PASS || null
    };

    const transportOpts = {
        host: cfg.host,
        port: cfg.port,
        secure: cfg.secure,
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 15000
    };
    if (cfg.user && cfg.pass) {
        transportOpts.auth = { user: cfg.user, pass: cfg.pass };
    }

    transporter = nodemailer.createTransport(transportOpts);
    enabled = true;
    logger.info(
        { smtpHost: cfg.host, smtpPort: cfg.port, to: cfg.to, from: cfg.from, minDownMs },
        'Email-Alerter aktiviert'
    );
}

function summarizeDetails(details = {}) {
    const lines = [];
    if (details.reasonName) lines.push(`Grund: ${details.reasonName} (statusCode ${details.statusCode})`);
    if (details.uptimeHuman) lines.push(`Verbindung war stabil: ${details.uptimeHuman}`);
    if (details.reconnectAttempts != null) lines.push(`Reconnect-Versuche: ${details.reconnectAttempts}`);
    if (details.errorMessage) lines.push(`Fehler: ${details.errorMessage}`);
    if (details.outputPayload) {
        try { lines.push('Payload: ' + JSON.stringify(details.outputPayload)); } catch (_) { /* noop */ }
    }
    return lines.join('\n');
}

async function sendMail(subject, text) {
    if (!enabled || !transporter) return false;
    try {
        await transporter.sendMail({ from: cfg.from, to: cfg.to, subject, text });
        logger.info({ subject, to: cfg.to }, 'Alert-Email versendet');
        return true;
    } catch (err) {
        logger.error({ err: err.message, subject }, 'Alert-Email fehlgeschlagen');
        return false;
    }
}

/**
 * Der Re-Pair-Link ist der eigentliche Handlungsweg - deshalb steht er oben,
 * nicht unter "Naechste Schritte". Fehlt er (Token liess sich nicht erzeugen),
 * bleibt der manuelle Weg als Fallback stehen.
 */
function repairBlock(details, manualSteps) {
    if (details.repairUrl) {
        return [
            '── Wiederherstellen ──',
            'Diesen Link oeffnen und den QR-Code mit dem Smartphone scannen:',
            '',
            `  ${details.repairUrl}`,
            '',
            'Der QR-Code wird erst beim Oeffnen der Seite erzeugt - der Link',
            'laeuft daher NICHT ab. Er wird ungueltig, sobald die Verbindung',
            'wieder steht, und funktioniert nur aus dem internen Netz.',
            ''
        ];
    }
    return [
        '── Wiederherstellen ──',
        'Kein Re-Pair-Link verfuegbar (Token konnte nicht erzeugt werden).',
        ...manualSteps,
        ''
    ];
}

function bodyForDown(kind, details) {
    const host = require('os').hostname();
    const when = new Date().toLocaleString('de-DE');
    const qrPng = path.join(LOG_DIR, 'qr-current.png');

    if (kind === 'pairing_required') {
        const credsLine = {
            corrupt: 'creds.json war leer oder beschaedigt (zur Analyse als creds.json.corrupt-* beiseitegelegt).',
            missing: 'creds.json fehlte im auth_info-Ordner.'
        }[details.credsStatus] || `creds.json-Status: ${details.credsStatus || 'unbekannt'}`;

        return [
            'Der WhatsApp-Service hat keine gueltige WhatsApp-Session und wartet',
            'auf ein neues Pairing per QR-Code. Bis dahin werden weder ein- noch',
            'ausgehende Nachrichten verarbeitet.',
            '',
            ...repairBlock(details, [
                `Manuell: QR-Code aus ${qrPng} scannen`,
                '(wird laufend erneuert, solange der Dienst laeuft).'
            ]),
            '── Details ──',
            credsLine,
            '',
            'Moegliche Ursachen:',
            '  1. Dienst/Server wurde hart beendet, waehrend creds.json geschrieben',
            '     wurde (Shutdown, Stromausfall, Dienst gekillt)',
            '  2. auth_info-Ordner wurde geloescht oder nicht mitkopiert',
            '  3. Erstinstallation',
            '',
            'Zur Ursachenforschung:',
            `  - ${path.join(LOG_DIR, 'connection-events.log')}: was passierte vor dem`,
            '    ersten "pairing_required"? Fehlt ein "close", wurde der Prozess hart beendet.',
            '',
            `Host: ${host}`,
            `Zeit: ${when}`
        ].join('\n');
    }

    if (kind === 'loggedOut') {
        return [
            'Der WhatsApp-Service wurde von WhatsApp Server-seitig abgemeldet.',
            '',
            'Das verknuepfte Geraet erscheint nicht mehr in der WhatsApp-App',
            'unter "Verknuepfte Geraete". Der Service kann derzeit weder ein-',
            'noch ausgehende Nachrichten verarbeiten.',
            '',
            ...repairBlock(details, [
                'Manuell: Dienst stoppen, auth_info-Ordner loeschen, Dienst starten,',
                `danach QR-Code aus ${qrPng} scannen.`
            ]),
            '── Details ──',
            summarizeDetails(details),
            '',
            'Moegliche Ursachen:',
            '  1. Anti-Spam-Heuristik (zu viele aehnliche Nachrichten in kurzer Zeit)',
            '  2. Veraltete Baileys-Version (Protokoll-Drift)',
            '  3. Gepairtes Telefon laenger als 14 Tage offline',
            '  4. Manuelles Entfernen in der WhatsApp-App',
            '  5. Account-Migration auf anderes Geraet',
            '',
            'Zur Ursachenforschung:',
            `  - ${path.join(LOG_DIR, 'last-disconnect.json')} einsehen`,
            `    (errorData.attrs.type: "device_removed" = entkoppelt,`,
            `     "replaced" = zweite Instanz mit denselben Credentials)`,
            `  - ${path.join(LOG_DIR, 'connection-events.log')} auf vorherige Signale pruefen`,
            '',
            `Host: ${host}`,
            `Zeit: ${when}`
        ].join('\n');
    }

    if (kind === 'reconnect_exhausted') {
        return [
            'Der WhatsApp-Service konnte sich nach mehreren Versuchen nicht',
            'wieder mit WhatsApp verbinden. Manueller Eingriff ist erforderlich.',
            '',
            '── Details ──',
            summarizeDetails(details),
            '',
            `Host: ${host}`,
            `Zeit: ${when}`
        ].join('\n');
    }

    // 'close' und alles andere
    return [
        `Der WhatsApp-Service ist seit mindestens ${Math.round(minDownMs / 1000)}s nicht verbunden.`,
        'Auto-Reconnect laeuft im Hintergrund weiter, aber waehrend dieser',
        'Zeit werden ein- und ausgehende Nachrichten ggf. verzoegert.',
        '',
        '── Details ──',
        summarizeDetails(details),
        '',
        `Host: ${host}`,
        `Zeit: ${when}`
    ].join('\n');
}

function subjectForDown(kind) {
    switch (kind) {
        case 'loggedOut':           return '[WhatsApp-Service] Linked Device wurde entfernt';
        case 'pairing_required':    return '[WhatsApp-Service] Session verloren - neues Pairing noetig';
        case 'reconnect_exhausted': return '[WhatsApp-Service] Reconnect fehlgeschlagen';
        default:                    return '[WhatsApp-Service] Verbindung verloren';
    }
}

/**
 * Darf eine Mail dieser Art in der laufenden Phase noch raus?
 * Siehe Rangfolge im Dateikopf.
 */
function maySend(kind) {
    if (sentKinds.has(kind)) return false;
    const repairSent = REPAIR_KINDS.some(k => sentKinds.has(k));
    if (kind === 'close') return sentKinds.size === 0;
    return !repairSent;
}

function send(kind, details) {
    // Vor dem (asynchronen) Versand markieren, damit ein paralleler Aufruf
    // nicht dieselbe Mail ein zweites Mal ausloest.
    sentKinds.add(kind);
    sendMail(subjectForDown(kind), bodyForDown(kind, details))
        .catch(() => { /* schon geloggt */ });
}

/**
 * Plant oder sendet eine Down-Mail je nach Modus. Mehrfachaufrufe derselben
 * Art innerhalb einer Phase haben keinen Effekt; eine schwerere Art geht
 * trotz bereits gesendeter leichterer Mail noch raus.
 */
function scheduleOrSendDown(kind, details, immediate) {
    inDown = true;
    if (!phaseKind || KIND_RANK[kind] > KIND_RANK[phaseKind]) {
        phaseKind = kind;
    }

    if (!maySend(kind)) return;

    if (immediate) {
        // Eine noch wartende 'close'-Mail waere jetzt nur Rauschen hinter der
        // eigentlichen Nachricht.
        if (pendingDownTimer) {
            clearTimeout(pendingDownTimer);
            pendingDownTimer = null;
        }
        send(kind, details);
        return;
    }

    if (pendingDownTimer) return;    // Timer laeuft bereits

    pendingDownTimer = setTimeout(() => {
        pendingDownTimer = null;
        if (!inDown) return;          // inzwischen recovered
        if (!maySend(kind)) return;   // inzwischen ging eine andere Mail raus
        send(kind, details);
    }, minDownMs);
}

/**
 * Verzoegerte Down-Mail (Standard fuer normalen 'close' mit Reconnect-Versuch).
 * Wenn die Verbindung innerhalb ALERT_MIN_DOWN_MS wieder steht, geht keine
 * Mail raus.
 */
async function alertDown(details = {}) {
    scheduleOrSendDown('close', details, false);
}

/**
 * Sofortige Down-Mail bei endgueltigem Logout (Server-seitige
 * Session-Entfernung).
 */
async function alertLoggedOut(details = {}) {
    scheduleOrSendDown('loggedOut', details, true);
}

/**
 * Sofortige Mail mit Re-Pair-Link, wenn WhatsApp einen QR-Code verlangt,
 * ohne dass ein Logout vorausging (creds.json fehlt oder war leer).
 */
async function alertPairingRequired(details = {}) {
    scheduleOrSendDown('pairing_required', details, true);
}

/**
 * Sofortige Down-Mail wenn alle Reconnect-Versuche aufgegeben haben.
 */
async function alertReconnectExhausted(details = {}) {
    scheduleOrSendDown('reconnect_exhausted', details, true);
}

/**
 * Wird bei 'connection open' aufgerufen. Bricht laufenden Down-Timer ab,
 * setzt State zurueck und sendet eine Recovery-Mail GENAU DANN, wenn fuer
 * die abgeschlossene Down-Phase auch eine Down-Mail rausgegangen ist.
 */
async function alertRecovered(details = {}) {
    // Pending Timer abbrechen (Down war kuerzer als Schwelle → niemand wurde
    // informiert, niemand muss informiert werden)
    if (pendingDownTimer) {
        clearTimeout(pendingDownTimer);
        pendingDownTimer = null;
    }

    if (!inDown) return;  // ganz erster connect, keine vorherige Down-Phase

    const wasSent = sentKinds.size > 0;
    const previousKind = phaseKind || 'unknown';

    // State fuer naechsten Zyklus zuruecksetzen
    inDown = false;
    sentKinds = new Set();
    phaseKind = null;

    if (!wasSent) {
        logger.info({ kind: previousKind },
            'Verbindung wiederhergestellt - Down war kuerzer als Schwelle, keine Mail');
        return;
    }

    const subject = `[WhatsApp-Service] Verbindung wiederhergestellt (war: ${previousKind})`;
    const body = [
        'Der WhatsApp-Service ist wieder verbunden.',
        '',
        `Vorheriger Zustand: ${previousKind}`,
        details.isNewLogin ? 'Es wurde NEU gepairt (frischer Linked-Device-Eintrag).' : '',
        details.previousAttempts ? `Anzahl Reconnect-Versuche bis Erfolg: ${details.previousAttempts}` : '',
        '',
        `Host: ${require('os').hostname()}`,
        `Zeit: ${new Date().toLocaleString('de-DE')}`
    ].filter(Boolean).join('\n');

    await sendMail(subject, body);
}

function close() {
    if (pendingDownTimer) {
        clearTimeout(pendingDownTimer);
        pendingDownTimer = null;
    }
    try { if (transporter && transporter.close) transporter.close(); } catch (_) { /* noop */ }
}

module.exports = {
    initialize,
    alertDown,
    alertLoggedOut,
    alertPairingRequired,
    alertReconnectExhausted,
    alertRecovered,
    close,
    get enabled() { return enabled; }
};
