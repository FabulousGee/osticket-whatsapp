/**
 * WhatsApp Client using Baileys
 * Handles connection, authentication, and message handling
 */

// ============================================
// Console Filter for Non-Critical Errors
// ============================================
// Baileys/libsignal sometimes logs directly to console.error
// Filter out known non-critical Signal protocol errors
const originalConsoleError = console.error;
const originalConsoleWarn = console.warn;

const nonCriticalPatterns = [
    'Bad MAC',
    'Failed to decrypt',
    'decrypt',
    'no matching sessions',
    'MessageCounterError',
    'invalid PreKey',
    'Session error',
    'Error: Bad MAC',
];

function shouldFilter(args) {
    const message = args.map(a => String(a)).join(' ');
    return nonCriticalPatterns.some(pattern =>
        message.toLowerCase().includes(pattern.toLowerCase())
    );
}

console.error = (...args) => {
    if (!shouldFilter(args)) {
        originalConsoleError.apply(console, args);
    }
};

console.warn = (...args) => {
    if (!shouldFilter(args)) {
        originalConsoleWarn.apply(console, args);
    }
};

const {
    default: makeWASocket,
    DisconnectReason,
    fetchLatestBaileysVersion,
    makeCacheableSignalKeyStore,
    downloadMediaMessage,
    proto,
    isJidBroadcast,
    isJidNewsletter,
    isJidGroup
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const path = require('path');
const fs = require('fs');
const qrcodeTerminal = require('qrcode-terminal');
const NodeCache = require('node-cache');
const { sendWebhookWithRetry, drainPending } = require('./webhook');
const constants = require('./config/constants');
const { logger: persistentLogger, logConnectionEvent } = require('./logger');
const { writeQrSnapshot, clearQrSnapshot, snapshotPaths } = require('./qr-snapshot');
const alerter = require('./alerter');
const repairToken = require('./repair-token');
const { useAtomicMultiFileAuthState } = require('./auth-state');

// ============================================
// Ring Buffer für Disconnect-Forensik
// ============================================
// Hält die letzten N Events, die direkt vor einem Disconnect passiert sind.
// Wird beim Disconnect mit ins Log geschrieben, damit man weiß, was der
// Auslöser war (z. B. ein bestimmtes message-Event, ein stream:error).
const EVENT_RING_SIZE = 30;
const eventRing = [];

function pushEvent(type, info = {}) {
    eventRing.push({
        t: new Date().toISOString(),
        type,
        ...info
    });
    if (eventRing.length > EVENT_RING_SIZE) {
        eventRing.shift();
    }
}

function snapshotEventRing() {
    return eventRing.slice();
}

// ============================================
// Verbindungs-Statistik (für Disconnect-Forensik)
// ============================================
let lastConnectAt = null;
let connectAttempts = 0;

// ============================================
// Media Download Helpers
// ============================================

// WhatsApp-Protokollnachrichten, die kein Plugin-relevanter Inhalt sind.
// Treten massenhaft beim History-Sync nach Pairing auf - sollen NICHT an den
// Webhook geschickt werden, sonst wird das Plugin mit 'unknown_type_ignored'
// geflutet.
const PROTOCOL_MESSAGE_KEYS = new Set([
    'reactionMessage',
    'protocolMessage',
    'senderKeyDistributionMessage',
    'messageContextInfo',
    'pollUpdateMessage',
    'pollCreationMessage',
    'editedMessage',
    'keepInChatMessage'
]);

/**
 * Erkennt Nachrichten, die nur aus Protokoll-/Reaction-Properties bestehen.
 * Eine Nachricht mit z.B. {conversation, messageContextInfo} ist weiterhin
 * eine echte Nachricht und wird nicht gefiltert (every-Check faellt durch).
 */
function isProtocolMessage(message) {
    if (!message) return false;
    const keys = Object.keys(message);
    if (keys.length === 0) return false;
    return keys.every(k => PROTOCOL_MESSAGE_KEYS.has(k));
}

/**
 * Map common MIME types to file extensions
 */
function mimeToExtension(mimetype) {
    const map = {
        'image/jpeg': 'jpg',
        'image/png': 'png',
        'image/gif': 'gif',
        'image/webp': 'webp',
        'video/mp4': 'mp4',
        'video/3gpp': '3gp',
        'video/quicktime': 'mov',
        'audio/ogg': 'ogg',
        'audio/ogg; codecs=opus': 'ogg',
        'audio/mpeg': 'mp3',
        'audio/mp4': 'm4a',
        'audio/aac': 'aac',
        'application/pdf': 'pdf',
        'application/msword': 'doc',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
        'application/vnd.ms-excel': 'xls',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
        'text/vcard': 'vcf',
    };
    // Exact match first, then prefix match
    if (map[mimetype]) return map[mimetype];
    const base = mimetype.split(';')[0].trim();
    if (map[base]) return map[base];
    // Fallback: derive from subtype (e.g. image/png → png)
    const parts = base.split('/');
    return parts[1] || 'bin';
}

/**
 * Map MIME type to WhatsApp media type for sending
 */
function mimeToWhatsAppType(mimetype) {
    const base = (mimetype || '').split('/')[0];
    if (base === 'image') return 'image';
    if (base === 'video') return 'video';
    if (base === 'audio') return 'audio';
    return 'document';
}

/**
 * Safely download media from a WhatsApp message
 * Returns { data: base64, mimetype, filename } or null on failure
 */
async function downloadMediaSafe(msg, type) {
    try {
        const message = msg.message;
        const buffer = await downloadMediaMessage(msg, 'buffer', {});

        // Size check
        const maxSize = constants.MAX_MEDIA_SIZE_BYTES || (10 * 1024 * 1024);
        if (buffer.length > maxSize) {
            logger.warn({ type, size: buffer.length, maxSize }, 'Media too large, skipping download');
            return null;
        }

        let mimetype, filename;
        const ts = Date.now();

        switch (type) {
            case 'image':
                mimetype = message.imageMessage.mimetype || 'image/jpeg';
                filename = `bild_${ts}.${mimeToExtension(mimetype)}`;
                break;
            case 'video':
                mimetype = message.videoMessage.mimetype || 'video/mp4';
                filename = `video_${ts}.${mimeToExtension(mimetype)}`;
                break;
            case 'audio':
                mimetype = message.audioMessage.mimetype || 'audio/ogg';
                filename = `sprachnachricht_${ts}.${mimeToExtension(mimetype)}`;
                break;
            case 'document':
                mimetype = message.documentMessage.mimetype || 'application/octet-stream';
                filename = message.documentMessage.fileName || `dokument_${ts}.${mimeToExtension(mimetype)}`;
                break;
            default:
                mimetype = 'application/octet-stream';
                filename = `datei_${ts}.bin`;
        }

        return {
            data: buffer.toString('base64'),
            mimetype,
            filename
        };
    } catch (err) {
        logger.error({ err: err.message, type }, 'Failed to download media');
        return null;
    }
}

// Store for connection state
let sock = null;
let qrCode = null;
let connectionState = 'disconnected';
let reconnectAttempts = 0;

// ============================================
// Re-Pairing-Zustand
// ============================================
// - pairingRequiredAt: gesetzt, sobald feststeht, dass die Session verloren ist:
//                     entweder hat WhatsApp uns serverseitig abgemeldet
//                     (loggedOut), oder WhatsApp verlangt einen QR-Code, ohne
//                     dass jemand das Re-Pairing angestossen hat (creds.json
//                     fehlte oder war leer). Wieder null beim naechsten 'open'.
//                     Dient als Sicherung: startRepair() loescht auth_info NUR
//                     in diesem Zustand, damit ein versehentlich geoeffneter
//                     Link keine funktionierende Session wegwerfen kann.
// - credsStatus:      Ergebnis des letzten Ladens von creds.json ('ok' |
//                     'missing' | 'corrupt'), fuer Log und Alarm-Mail.
// - qrSeq:            zaehlt jeden neuen QR hoch, damit die Re-Pair-Seite
//                     erkennt, wann sie das Bild neu laden muss.
// - repairInProgress: verhindert, dass ein zweiter Klick mitten im Pairing
//                     die frischen Credentials wieder loescht.
let pairingRequiredAt = null;
let credsStatus = null;
let qrSeq = 0;
let repairInProgress = false;

// ============================================
// Reconnect-Steuerung
// ============================================
// - reconnectTimer:      es darf immer nur EIN Reconnect geplant sein, sonst
//                        laufen parallele Verbindungs-Loops.
// - connectingWatchdog:  erzwingt einen Reconnect, falls 'connecting' nie zu
//                        'open' wird (halboffener Socket / stiller Netzausfall).
// - exhaustedAlertSent:  Warnmail nach RECONNECT_WARN_AFTER nur einmal pro
//                        Down-Phase; der Service gibt NIE endgueltig auf.
const RECONNECT_BASE_DELAY_MS = constants.RECONNECT_BASE_DELAY_MS;
const RECONNECT_MAX_DELAY_MS = constants.RECONNECT_MAX_DELAY_MS;
const RECONNECT_WARN_AFTER = constants.RECONNECT_WARN_AFTER_ATTEMPTS;
const CONNECTING_WATCHDOG_MS = constants.CONNECTING_WATCHDOG_MS;
let reconnectTimer = null;
let connectingWatchdog = null;
let exhaustedAlertSent = false;

// Message deduplication cache (Message-ID -> timestamp)
const processedMessages = new Map();
const MESSAGE_CACHE_TTL = 60000; // 60 seconds
const MESSAGE_CACHE_CLEANUP_INTERVAL = 30000; // 30 seconds

// ============================================
// Baileys Store & Retry Configuration
// ============================================
// Using NodeCache as recommended by Baileys for retry handling
// This helps with Bad MAC errors by properly tracking retry attempts

// Message retry counter cache - MUST be external to prevent retry loops
const msgRetryCounterCache = new NodeCache({
    stdTTL: 600,        // 10 minutes TTL
    checkperiod: 60,    // Check for expired entries every 60 seconds
    useClones: false
});

// Simple message store for retry mechanism
// Stores messages by JID and message ID for getMessage callback
const messageStore = new NodeCache({
    stdTTL: 3600,       // 1 hour TTL
    checkperiod: 120,   // Check every 2 minutes
    useClones: false
});

/**
 * Store a message for potential retry requests
 */
function storeMessage(msg) {
    if (msg?.key?.remoteJid && msg?.key?.id && msg?.message) {
        const key = `${msg.key.remoteJid}_${msg.key.id}`;
        messageStore.set(key, msg.message);
    }
}

/**
 * Retrieve a stored message for retry
 */
function getStoredMessage(key) {
    const storeKey = `${key.remoteJid}_${key.id}`;
    return messageStore.get(storeKey);
}

// Cleanup old entries periodically (only processedMessages, NodeCache handles its own cleanup)
setInterval(() => {
    const now = Date.now();
    // Cleanup processed messages cache
    for (const [id, timestamp] of processedMessages) {
        if (now - timestamp > MESSAGE_CACHE_TTL) {
            processedMessages.delete(id);
        }
    }
}, MESSAGE_CACHE_CLEANUP_INTERVAL);

const logger = persistentLogger;
const authFolder = path.join(__dirname, '..', 'auth_info');

// ============================================
// Signal Protocol Error Handling
// ============================================
// "Bad MAC" errors are non-critical and occur due to:
// - Session mismatches after reconnects
// - Out-of-order messages
// - Duplicate decryption attempts
// - Key rotation with pending messages
// These are handled internally by Baileys and don't affect functionality.

/**
 * Check if an error is a non-critical Signal protocol error
 */
function isNonCriticalSignalError(error) {
    if (!error) return false;
    const message = error.message || error.toString() || '';
    const nonCriticalPatterns = [
        'Bad MAC',
        'decrypt',
        'Failed to decrypt',
        'no matching sessions',
        'MessageCounterError',
        'invalid PreKey',
    ];
    return nonCriticalPatterns.some(pattern =>
        message.toLowerCase().includes(pattern.toLowerCase())
    );
}

// Global handler for unhandled promise rejections
process.on('unhandledRejection', (reason, promise) => {
    if (isNonCriticalSignalError(reason)) {
        logger.debug({ reason: reason?.message }, 'Ignored non-critical Signal protocol error');
        return;
    }
    logger.error({ reason }, 'Unhandled promise rejection');
});

// Global handler for uncaught exceptions (safety net)
process.on('uncaughtException', (error) => {
    if (isNonCriticalSignalError(error)) {
        logger.debug({ error: error.message }, 'Ignored non-critical Signal protocol exception');
        return;
    }
    logger.error({ error }, 'Uncaught exception');
    // Vor dem Exit noch in-flight Webhooks zu Ende laufen lassen (max 5s),
    // damit eingehende Nachrichten nicht still verloren gehen. Danach exit(1) –
    // PM2 startet neu (Restart-Limits siehe ecosystem.config.js).
    drainPending(5000)
        .catch(() => {})
        .finally(() => process.exit(1));
});

// ============================================
// Reconnect-Helfer
// ============================================

function clearReconnectTimer() {
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
}

function clearConnectingWatchdog() {
    if (connectingWatchdog) { clearTimeout(connectingWatchdog); connectingWatchdog = null; }
}

/**
 * Exponentielles Backoff mit Deckel. attempt=1 → BASE, danach Verdopplung
 * bis RECONNECT_MAX_DELAY_MS. Vermeidet, dass ein 503/428-Sturm durch
 * 3-Sekunden-Hammern zusaetzlich rate-limitiert wird.
 */
function reconnectDelayFor(attempt) {
    const d = RECONNECT_BASE_DELAY_MS * Math.pow(2, Math.max(0, attempt - 1));
    return Math.min(d, RECONNECT_MAX_DELAY_MS);
}

/**
 * Baut den bestehenden Socket sauber ab und entfernt seine Event-Listener.
 * Ohne das koennte ein verwaister alter Socket spaeter noch ein 'close'
 * feuern und einen zweiten, parallelen Reconnect-Loop starten.
 */
function teardownSocket() {
    const dead = sock;
    sock = null;
    if (!dead) return;
    try { dead.ev.removeAllListeners(); } catch (_) { /* noop */ }
    try { dead.end(new Error('reconnect')); } catch (_) { /* noop */ }
    try { if (dead.ws && dead.ws.close) dead.ws.close(); } catch (_) { /* noop */ }
}

/**
 * Sendet die 'reconnect_exhausted'-Warnmail EINMAL pro Down-Phase, sobald die
 * Schwelle ueberschritten ist - gibt aber NICHT auf, sondern probiert weiter.
 * Zuruecksetzen passiert erst beim naechsten erfolgreichen 'open'.
 */
function maybeAlertExhausted() {
    if (exhaustedAlertSent) return;
    if (reconnectAttempts < RECONNECT_WARN_AFTER) return;
    exhaustedAlertSent = true;
    logger.error({ reconnectAttempts, warnAfter: RECONNECT_WARN_AFTER },
        'Reconnect seit mehreren Versuchen erfolglos - Warnung, Versuche laufen weiter');
    logConnectionEvent('reconnect_exhausted', { reconnectAttempts });
    alerter.alertReconnectExhausted({ reconnectAttempts }).catch(() => { /* schon geloggt */ });
}

/**
 * Plant genau EINEN Reconnect (Backoff, sofern kein fixer Delay uebergeben
 * wird). Ein bereits geplanter Reconnect wird vorher abgebrochen, damit nie
 * zwei Loops parallel laufen.
 */
function scheduleReconnect(reason, delayMs) {
    clearReconnectTimer();
    const delay = delayMs != null ? delayMs : reconnectDelayFor(reconnectAttempts);
    logger.info({ attempt: reconnectAttempts, delayMs: delay, reason }, 'Reconnect geplant');
    logConnectionEvent('reconnect', { attempt: reconnectAttempts, reason, delayMs: delay });
    reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connectWhatsApp().catch(err => {
            // connectWhatsApp kann schon beim Aufbau werfen (z. B.
            // fetchLatestBaileysVersion ohne Netz). Als Fehlversuch werten
            // und weiter probieren - niemals endgueltig aufgeben.
            logger.error({ err: err?.message, reason }, 'connectWhatsApp warf beim Reconnect');
            reconnectAttempts++;
            maybeAlertExhausted();
            scheduleReconnect('connect_threw');
        });
    }, delay);
}

/**
 * Watchdog gegen den Dauer-Hang im Zustand 'connecting': Wird nach jedem
 * 'connecting' scharf gestellt und beim naechsten Statuswechsel ('open' oder
 * 'close') wieder entschaerft. Feuert er, ist die Verbindung stumm haengen
 * geblieben (halboffener Socket, stiller Netzausfall) - wir bauen den Socket
 * hart ab und erzwingen einen Reconnect. Ohne ihn kann aus einem
 * Routine-Disconnect ein Dauerausfall werden.
 */
function armConnectingWatchdog() {
    clearConnectingWatchdog();
    connectingWatchdog = setTimeout(() => {
        connectingWatchdog = null;
        if (connectionState === 'connected') return;  // hat es doch noch geschafft
        if (connectionState === 'qr_ready') return;   // wartet auf Scan, haengt nicht
        logger.warn({ connectAttempts, timeoutMs: CONNECTING_WATCHDOG_MS },
            'Connecting-Watchdog: kein open innerhalb der Frist - erzwinge Reconnect');
        logConnectionEvent('connecting_watchdog', { connectAttempts });
        teardownSocket();
        connectionState = 'disconnected';
        reconnectAttempts++;
        maybeAlertExhausted();
        // Als Down-Zustand melden. Idempotent: pro Phase geht max. eine
        // Down-Mail raus, ein evtl. schon vom vorherigen 'close' laufender
        // Timer wird nicht dupliziert.
        alerter.alertDown({
            reasonName: 'connecting_watchdog',
            statusCode: null,
            reconnectAttempts,
            connectAttempts
        }).catch(() => { /* schon geloggt */ });
        scheduleReconnect('connecting_watchdog');
    }, CONNECTING_WATCHDOG_MS);
}

/**
 * Initialize WhatsApp connection
 */
async function connectWhatsApp() {
    // Vor jedem (Neu-)Aufbau den alten Socket samt verwaisten Listenern
    // entfernen - sonst koennen Events eines ersetzten Sockets nachfeuern.
    teardownSocket();
    const authState = await useAtomicMultiFileAuthState(authFolder);
    const { state, saveCreds } = authState;
    credsStatus = authState.credsStatus;
    const { version } = await fetchLatestBaileysVersion();

    sock = makeWASocket({
        version,
        logger: pino({ level: 'silent' }),
        auth: {
            creds: state.creds,
            keys: makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' }))
        },
        generateHighQualityLinkPreview: false,
        // Skip JIDs that we don't need - reduces Bad MAC errors significantly
        // See: https://github.com/WhiskeySockets/Baileys/issues/1769#issuecomment-3702277925
        shouldIgnoreJid: jid => isJidBroadcast(jid) || isJidNewsletter(jid) || isJidGroup(jid),
        // Message retry mechanism for Bad MAC errors
        // NodeCache is recommended by Baileys to prevent retry loops
        msgRetryCounterCache,
        // getMessage is called when the OTHER party requests a retry
        // or when we need to retry decryption
        getMessage: async (key) => {
            // Try to get message from our store
            const storedMsg = getStoredMessage(key);
            if (storedMsg) {
                logger.info({ id: key.id }, 'Retrieved message from store for retry');
                return storedMsg;
            }
            // Fallback: return empty proto message to allow retry mechanism to work
            logger.debug({ id: key.id }, 'Message not in store, returning empty proto');
            return proto.Message.fromObject({});
        },
        // Retry and timeout settings
        retryRequestDelayMs: 250,         // Delay before requesting retry
        defaultQueryTimeoutMs: 60000,     // Query timeout
        connectTimeoutMs: 60000,          // Connection timeout
        keepAliveIntervalMs: 30000,       // Keep-alive interval
        markOnlineOnConnect: true,        // Mark as online when connected
        emitOwnEvents: true,
    });

    // Handle WebSocket/Baileys errors
    sock.ev.on('error', (error) => {
        if (isNonCriticalSignalError(error)) {
            logger.debug({ error: error?.message }, 'Non-critical Baileys error (ignored)');
            pushEvent('baileys.error.nonCritical', { msg: error?.message });
            return;
        }
        logger.error({
            error: error?.message,
            stack: error?.stack,
            data: error?.data || null,
            output: error?.output || null
        }, 'Baileys WebSocket error');
        pushEvent('baileys.error', {
            msg: error?.message,
            statusCode: error?.output?.statusCode
        });
    });

    // Handle connection updates
    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr, isNewLogin, receivedPendingNotifications } = update;
        pushEvent('connection.update', { connection, hasQr: !!qr, isNewLogin });

        if (qr) {
            qrCode = qr;
            qrSeq++;
            connectionState = 'qr_ready';
            // Ein QR-Code heisst: die Verbindung steht, WhatsApp wartet nur auf
            // den Scan. Der Watchdog wuerde das als Haenger werten und den QR
            // nach 90 s abraeumen - also entschaerfen. Laeuft der QR ab,
            // schliesst Baileys selbst (408), siehe 'wasAwaitingScan' unten.
            clearConnectingWatchdog();
            logger.info({ qrSeq }, 'QR Code ready - scan with WhatsApp');
            logConnectionEvent('qr', { reconnectAttempts, qrSeq });

            // QR ohne angestossenes Re-Pairing = die Session ist lokal verloren
            // (creds.json fehlt oder war leer), ohne dass WhatsApp je ein
            // loggedOut geschickt haette. Wie einen Logout behandeln: Link
            // ausstellen und per Mail verschicken. Nur einmal pro Phase -
            // pairingRequiredAt bleibt bis zum naechsten 'open' gesetzt.
            if (!repairInProgress && pairingRequiredAt === null) {
                pairingRequiredAt = Date.now();
                let repairUrl = null;
                try {
                    repairUrl = repairToken.publicUrl(repairToken.ensure('pairingRequired').token);
                } catch (err) {
                    logger.error({ err: err.message }, 'Repair-Link konnte nicht erzeugt werden');
                }
                logger.error({ credsStatus },
                    'WhatsApp verlangt einen QR-Code - keine gueltige Session vorhanden, Re-Pairing noetig');
                logConnectionEvent('pairing_required', { credsStatus });
                alerter.alertPairingRequired({ credsStatus, repairUrl })
                    .catch(() => { /* schon geloggt */ });
            }
            console.log('\n========================================');
            console.log('Scanne diesen QR-Code mit WhatsApp:');
            console.log('========================================\n');
            qrcodeTerminal.generate(qr, { small: true });
            console.log('\n========================================');
            // QR auch in den Log-Ordner schreiben, damit er bei Dienstbetrieb
            // ohne sichtbare stdout gescannt werden kann.
            await writeQrSnapshot(qr);
            const paths = snapshotPaths();
            console.log(`QR-Code-Bild: ${paths.png}`);
            console.log(`QR-Code-Text: ${paths.txt}`);
            console.log('========================================\n');
        }

        if (connection === 'close') {
            const err = lastDisconnect?.error;
            const statusCode = err?.output?.statusCode;
            const reasonName = Object.entries(DisconnectReason)
                .find(([, v]) => v === statusCode)?.[0] || 'unknown';
            const shouldReconnect = statusCode !== DisconnectReason.loggedOut;

            // 515 (restartRequired) unmittelbar nach isNewLogin ist KEIN Fehler:
            // WhatsApp fordert nach jedem ersten Pairing genau einen Restart an,
            // damit der Client mit frischen Credentials neu verbindet. Baileys
            // reconnected automatisch; wir loggen das als 'info' statt 'warn'
            // und planen keine Down-Mail.
            const recentEvents = eventRing.slice(-5);
            const isPairingRestart = statusCode === DisconnectReason.restartRequired
                && recentEvents.some(e => e.isNewLogin === true);
            // Close waehrend ein QR angezeigt wurde: in aller Regel ist der QR
            // ohne Scan abgelaufen (408). Kein Verbindungsfehler - die Lage ist
            // bereits ueber 'pairing_required' gemeldet.
            const wasAwaitingScan = connectionState === 'qr_ready';

            // Volles Forensik-Snapshot: was Baileys/Boom mitgeteilt hat,
            // plus Uptime, Reconnect-Counter und die letzten Events.
            const uptimeMs = lastConnectAt ? (Date.now() - lastConnectAt) : null;
            const details = {
                statusCode,
                reasonName,
                shouldReconnect,
                uptimeMs,
                uptimeHuman: uptimeMs != null ? `${Math.round(uptimeMs / 1000)}s` : null,
                reconnectAttempts,
                connectAttempts,
                errorMessage: err?.message,
                errorData: err?.data || null,
                outputPayload: err?.output?.payload || null,
                outputHeaders: err?.output?.headers || null,
                errorStack: err?.stack,
                isBoom: !!err?.isBoom,
                eventRing: snapshotEventRing()
            };

            if (statusCode === DisconnectReason.loggedOut) {
                pairingRequiredAt = Date.now();
                repairInProgress = false;
                // Einmal-Link fuer das Re-Pairing bereitstellen und in die
                // Alarm-Mail (und damit ins Ticket) geben. ensure() gibt ein
                // bestehendes, unverbrauchtes Token zurueck - ein zweiter
                // Logout entwertet also keinen bereits verschickten Link.
                //
                // Der Link bleibt bewusst AUSSERHALB von 'details': das Objekt
                // landet im Tageslog, in connection-events.log und in
                // last-disconnect.json. Das Token gehoert in die Mail, nicht in
                // Dateien, die man zum Debuggen mal eben weitergibt.
                let repairUrl = null;
                try {
                    repairUrl = repairToken.publicUrl(repairToken.ensure('loggedOut').token);
                } catch (err) {
                    logger.error({ err: err.message }, 'Repair-Link konnte nicht erzeugt werden');
                }
                logger.error(details, 'WhatsApp LOGGED OUT (server-side). Linked device removed.');
                logConnectionEvent('loggedOut', details);
                alerter.alertLoggedOut({ ...details, repairUrl }).catch(() => { /* schon geloggt */ });
            } else if (isPairingRestart) {
                logger.info(
                    { ...details, isPairingRestart: true },
                    'Pairing-Restart (515 nach isNewLogin) - erwartetes Baileys-Verhalten, Reconnect laeuft automatisch'
                );
                logConnectionEvent('pairing_restart', { ...details, isPairingRestart: true });
                // Bewusst KEIN alerter.alertDown() - das ist Teil des normalen Pairing-Flows.
            } else if (wasAwaitingScan) {
                logger.info({ statusCode, reasonName }, 'QR-Code ohne Scan abgelaufen - neuer QR folgt');
                logConnectionEvent('qr_expired', { statusCode, reasonName });
            } else {
                logger.warn(details, `Connection closed (${reasonName})`);
                logConnectionEvent('close', details);
                // Down-Mail mit Schwelle: nur wenn die Verbindung laenger
                // als ALERT_MIN_DOWN_MS unten bleibt, geht eine Mail raus.
                alerter.alertDown(details).catch(() => { /* schon geloggt */ });
            }

            connectionState = 'disconnected';
            qrCode = null;
            lastConnectAt = null;
            // Der Connecting-Watchdog gilt nur bis zum naechsten Statuswechsel.
            clearConnectingWatchdog();

            if (shouldReconnect) {
                if (isPairingRestart) {
                    // Pairing-Restart zaehlt nicht als Fehlversuch: fixer kurzer
                    // Delay, kein Hochzaehlen, keine Down-/Exhausted-Mail.
                    scheduleReconnect('pairing_restart', RECONNECT_BASE_DELAY_MS);
                } else if (wasAwaitingScan) {
                    // Abgelaufener QR ist ebenfalls kein Fehlversuch: gleich einen
                    // frischen QR holen, damit der Link jederzeit funktioniert.
                    scheduleReconnect('qr_expired', RECONNECT_BASE_DELAY_MS);
                } else {
                    reconnectAttempts++;
                    // Warnmail nach Schwelle (einmalig) - aber niemals aufgeben.
                    maybeAlertExhausted();
                    scheduleReconnect('close');
                }
            } else if (statusCode === DisconnectReason.loggedOut) {
                logger.error(
                    'Linked device wurde von WhatsApp entfernt. Pruefe in der WhatsApp-App '
                    + 'unter "Verknuepfte Geraete". Mögliche Ursachen: Anti-Spam-Heuristik, '
                    + 'veraltete Baileys-Version, Phone-Inaktivitaet > 14 Tage, manuelles '
                    + 'Entfernen, Account-Migration. auth_info-Ordner loeschen und QR-Code '
                    + 'neu scannen.'
                );
            }
        }

        if (connection === 'connecting') {
            connectAttempts++;
            connectionState = 'connecting';
            // Watchdog scharf stellen: bleibt 'connecting' zu lange ohne 'open',
            // wird ein harter Reconnect erzwungen.
            armConnectingWatchdog();
            logger.info({ connectAttempts }, 'Connecting to WhatsApp...');
            logConnectionEvent('connecting', { connectAttempts });
        }

        if (connection === 'open') {
            connectionState = 'connected';
            qrCode = null;
            // Erfolg: alle Reconnect-Timer/Watchdogs entschaerfen und Zaehler
            // zuruecksetzen, damit die naechste Down-Phase frisch startet.
            clearConnectingWatchdog();
            clearReconnectTimer();
            const previousAttempts = reconnectAttempts;
            reconnectAttempts = 0;
            exhaustedAlertSent = false;
            lastConnectAt = Date.now();
            logger.info({ isNewLogin, receivedPendingNotifications, previousAttempts }, 'WhatsApp connected successfully');
            logConnectionEvent('open', { isNewLogin, receivedPendingNotifications, previousAttempts });
            // QR-Snapshot ist nach dem Connect veraltet — wegraeumen.
            clearQrSnapshot();

            // Re-Pair-Zustand aufloesen. Das Token wird bei JEDEM erfolgreichen
            // Connect verbraucht, nicht nur nach einem Klick auf den Link: wenn
            // jemand stattdessen am Server manuell neu gepairt hat, darf der
            // alte Link im Ticket die frische Session nicht mehr wegwerfen.
            pairingRequiredAt = null;
            repairInProgress = false;
            if (repairToken.consume()) {
                logConnectionEvent('repair_completed', { isNewLogin });
            }
            // Recovery-Mail nur wenn vorher ein Down-Zustand gemeldet wurde.
            alerter.alertRecovered({ isNewLogin, previousAttempts })
                .catch(() => { /* schon geloggt */ });
        }
    });

    // Save credentials on update
    sock.ev.on('creds.update', async () => {
        pushEvent('creds.update');
        await saveCreds();
    });

    // Handle incoming messages
    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        pushEvent('messages.upsert', { count: messages.length, type });
        // Store all messages for retry mechanism
        for (const msg of messages) {
            storeMessage(msg);
        }

        if (type !== 'notify') return;

        for (const msg of messages) {
            // Skip messages from self and status broadcasts
            if (msg.key.fromMe) continue;
            if (msg.key.remoteJid === 'status@broadcast') continue;

            await handleIncomingMessage(msg);
        }
    });

    // Handle message history (for session sync)
    // Note: Messages are automatically stored by store.bind(sock.ev)
    sock.ev.on('messaging-history.set', ({ messages }) => {
        logger.info({ count: messages.length }, 'Received message history sync');
    });

    // Handle message updates (includes retry events)
    sock.ev.on('messages.update', (updates) => {
        for (const update of updates) {
            // Log retry-related updates
            if (update.update?.messageStubType) {
                logger.info({
                    messageId: update.key?.id,
                    stubType: update.update.messageStubType
                }, 'Message update received');
            }
        }
    });

    // Handle message receipt updates (delivery, read status)
    sock.ev.on('message-receipt.update', (updates) => {
        for (const update of updates) {
            logger.debug({
                messageId: update.key?.id,
                receipt: update.receipt
            }, 'Receipt update');
        }
    });

    return sock;
}

/**
 * Extract phone number from message (handles LID and regular JID)
 * Priority: remoteJidAlt/participantAlt > regular JID > LID mapping > LID fallback
 */
async function extractPhoneNumber(jid, msg = null) {
    // Priority 1: Use remoteJidAlt (for DMs) or participantAlt (for groups) - Baileys v7
    if (msg) {
        const altJid = msg.key?.remoteJidAlt || msg.key?.participantAlt;
        if (altJid && altJid.includes('@s.whatsapp.net')) {
            const phone = altJid.replace('@s.whatsapp.net', '');
            logger.debug({ altJid, phone }, 'Using remoteJidAlt/participantAlt for phone number');
            return phone;
        }
    }

    // Priority 2: Regular phone number JID
    if (jid.endsWith('@s.whatsapp.net')) {
        return jid.replace('@s.whatsapp.net', '');
    }

    // Priority 3: LID format - try to get phone number from mapping
    if (jid.endsWith('@lid')) {
        const lid = jid.replace('@lid', '');

        try {
            // Try to get phone number from Baileys LID mapping cache
            if (sock && sock.signalRepository && sock.signalRepository.lidMapping) {
                const pn = await sock.signalRepository.lidMapping.getPNForLID(lid);
                if (pn) {
                    logger.debug({ lid, pn }, 'Resolved LID to phone number via mapping');
                    return pn.replace('@s.whatsapp.net', '');
                }
            }
        } catch (error) {
            logger.debug({ lid, error: error.message }, 'Could not resolve LID to phone number');
        }

        // Fallback: return LID if phone number not found
        logger.warn({ lid }, 'Using LID as fallback - phone number not available');
        return lid;
    }

    // Unknown format - return as-is
    return jid.replace(/@.*$/, '');
}

/**
 * Handle incoming WhatsApp message
 */
async function handleIncomingMessage(msg) {
    try {
        const messageId = msg.key.id;

        // Deduplication: Skip if we've already processed this message
        if (processedMessages.has(messageId)) {
            logger.debug({ messageId }, 'Skipping duplicate message');
            return;
        }

        // Mark message as processed
        processedMessages.set(messageId, Date.now());

        const jid = msg.key.remoteJid;
        const isGroup = jid.endsWith('@g.us');

        // Skip group messages (optional - can be enabled later)
        if (isGroup) {
            logger.debug({ jid }, 'Skipping group message');
            return;
        }

        // Extract phone number - handle remoteJidAlt, LID and regular JID
        const phone = await extractPhoneNumber(jid, msg);

        // Get sender name
        const pushName = msg.pushName || 'Unknown';

        // Pre-Filter: WhatsApp-Protokollnachrichten (Reactions, Read-Receipts,
        // App-State, Sender-Key-Distribution, Poll-Updates) gehoeren nicht
        // ans Plugin. Werden waehrend message-history sync massenhaft
        // ausgeliefert und wuerden den Webhook unnoetig fluten.
        if (isProtocolMessage(msg.message)) {
            logger.debug({
                phone,
                messageId,
                types: Object.keys(msg.message || {})
            }, 'Skipping WhatsApp protocol message');
            return;
        }

        // Extract message content (async for media downloads)
        const content = await extractMessageContent(msg);
        if (!content) {
            logger.debug('No content to process');
            return;
        }

        // Unknown Typ → hier loggen mit Message-Keys (Diagnose), nicht an
        // den Webhook weiterleiten. Das Plugin wuerde nur 'unknown_type_ignored'
        // zurueckgeben - sinnvoller schon hier filtern.
        if (content.type === 'unknown') {
            logger.debug({
                phone,
                messageId,
                types: Object.keys(msg.message || {})
            }, 'Unknown message type - not forwarded');
            return;
        }

        logger.info({
            phone,
            name: pushName,
            type: content.type,
            hasMedia: !!content.media,
            preview: content.text?.substring(0, 50)
        }, 'Incoming message');

        // Send to webhook (osTicket) – mit Retry + Dead-Letter-Queue
        await sendWebhookWithRetry({
            messageId: msg.key.id,
            phone,
            name: pushName,
            type: content.type,
            text: content.text,
            media: content.media || null,
            timestamp: msg.messageTimestamp
        });

    } catch (error) {
        logger.error({ error: error.message }, 'Error handling message');
    }
}

/**
 * Extract message content based on type
 * Downloads media for supported types (image, video, audio, document, contact)
 */
async function extractMessageContent(msg) {
    const message = msg.message;
    if (!message) return null;

    // Text message
    if (message.conversation) {
        return { type: 'text', text: message.conversation };
    }

    if (message.extendedTextMessage?.text) {
        return { type: 'text', text: message.extendedTextMessage.text };
    }

    // Location
    if (message.locationMessage) {
        const loc = message.locationMessage;
        return {
            type: 'location',
            text: `[Standort: ${loc.degreesLatitude}, ${loc.degreesLongitude}]`
        };
    }

    // Image
    if (message.imageMessage) {
        const media = await downloadMediaSafe(msg, 'image');
        return {
            type: 'image',
            text: message.imageMessage.caption || '[Bild]',
            media
        };
    }

    // Document
    if (message.documentMessage) {
        const media = await downloadMediaSafe(msg, 'document');
        return {
            type: 'document',
            text: `[Dokument: ${message.documentMessage.fileName || 'Unbekannt'}]`,
            media
        };
    }

    // Audio/Voice
    if (message.audioMessage) {
        const media = await downloadMediaSafe(msg, 'audio');
        return { type: 'audio', text: '[Sprachnachricht]', media };
    }

    // Video
    if (message.videoMessage) {
        const media = await downloadMediaSafe(msg, 'video');
        return {
            type: 'video',
            text: message.videoMessage.caption || '[Video]',
            media
        };
    }

    // Contact - vCard as .vcf file
    if (message.contactMessage) {
        const displayName = message.contactMessage.displayName || 'Unbekannt';
        const vcard = message.contactMessage.vcard;
        const media = vcard ? {
            data: Buffer.from(vcard).toString('base64'),
            mimetype: 'text/vcard',
            filename: `${displayName}.vcf`
        } : null;
        return {
            type: 'contact',
            text: `[Kontakt: ${displayName}]`,
            media
        };
    }

    // Sticker - no media download (stays rejected)
    if (message.stickerMessage) {
        return { type: 'sticker', text: '[Sticker]' };
    }

    // Unknown type
    logger.debug({ messageTypes: Object.keys(message) }, 'Unknown message type');
    return { type: 'unknown', text: '[Nicht unterstuetzter Nachrichtentyp]' };
}

/**
 * Send a media message (image, video, audio, document)
 *
 * @param {string} phone Phone number
 * @param {Buffer} mediaBuffer Binary media data
 * @param {Object} options { mimetype, fileName, caption }
 */
async function sendMediaMessage(phone, mediaBuffer, options) {
    if (!sock || connectionState !== 'connected') {
        throw new Error('WhatsApp not connected');
    }

    const jid = formatPhoneToJid(phone);
    const waType = mimeToWhatsAppType(options.mimetype);

    const payload = {
        [waType]: mediaBuffer,
        mimetype: options.mimetype,
    };
    if (options.fileName) payload.fileName = options.fileName;
    if (options.caption) payload.caption = options.caption;
    if (waType === 'audio') payload.ptt = false;

    const result = await sock.sendMessage(jid, payload);
    logger.info({ phone, type: waType, messageId: result.key.id }, 'Media message sent');

    return {
        success: true,
        messageId: result.key.id
    };
}

/**
 * Send a text message
 */
async function sendMessage(phone, text) {
    if (!sock || connectionState !== 'connected') {
        throw new Error('WhatsApp not connected');
    }

    // Format phone number to JID
    const jid = formatPhoneToJid(phone);

    const result = await sock.sendMessage(jid, { text });
    logger.info({ phone, messageId: result.key.id }, 'Message sent');

    // Note: Message is automatically stored by store.bind(sock.ev)

    return {
        success: true,
        messageId: result.key.id
    };
}

/**
 * Format phone number to WhatsApp JID
 *
 * Erwartet die Nummer mit Ländervorwahl. Nur eine führende 0 wird als deutsche
 * Schreibweise gelesen. Alles andere bleibt unverändert, sonst würde etwa aus
 * einer US-Nummer (1 571 ...) eine fremde deutsche Mobilnummer.
 */
function formatPhoneToJid(phone) {
    let cleaned = String(phone).replace(/\D/g, '');
    if (cleaned.startsWith('00')) {
        cleaned = cleaned.slice(2);
    } else if (cleaned.startsWith('0')) {
        cleaned = constants.GERMAN_COUNTRY_CODE + cleaned.slice(1);
    }
    return `${cleaned}@s.whatsapp.net`;
}

/**
 * Get current connection status
 *
 * uptimeMs: Millisekunden seit dem letzten erfolgreichen 'open'-Event.
 * null, solange die Verbindung nicht steht.
 */
function getStatus() {
    return {
        state: connectionState,
        hasQr: !!qrCode,
        uptimeMs: lastConnectAt ? (Date.now() - lastConnectAt) : null,
        reconnectAttempts
    };
}

/**
 * Get QR code for authentication
 */
function getQrCode() {
    return qrCode;
}

/**
 * Zustandsabbild fuer die Re-Pair-Seite.
 *
 * seq steigt mit jedem neuen QR-Code; die Seite laedt das Bild erst dann neu,
 * wenn sich der Wert geaendert hat, statt im Polling-Takt stumpf neu zu holen.
 */
function getQrInfo() {
    return {
        state: connectionState,
        hasQr: !!qrCode,
        seq: qrSeq,
        // Re-Pairing ist nur im Logout-Zustand erlaubt - die Seite kann das
        // anzeigen, statt den Nutzer in einen 409 laufen zu lassen.
        repairAllowed: pairingRequiredAt !== null
            && connectionState !== constants.CONNECTION_STATES.CONNECTED,
        repairInProgress
    };
}

/**
 * Startet das Re-Pairing: tote Credentials entfernen und neu verbinden,
 * damit WhatsApp einen frischen QR-Code ausliefert.
 *
 * Zwei Sicherungen, weil diese Funktion die Session zerstoert:
 *   1. Die Session muss verloren sein (pairingRequiredAt: loggedOut oder QR
 *      ohne gueltige creds.json). Ohne diese Sicherung koennte ein
 *      versehentlich geoeffneter Link eine gesunde Verbindung abraeumen -
 *      etwa in der 3-Sekunden-Luecke eines normalen Reconnects.
 *   2. Ein bereits laufendes Pairing wird nicht erneut angestossen, sonst
 *      loescht ein zweiter Klick die gerade geschriebenen Credentials.
 *
 * Kehrt zurueck, sobald der Verbindungsaufbau angestossen ist - der QR kommt
 * asynchron ueber 'connection.update' und wird ueber getQrInfo() abgeholt.
 */
async function startRepair() {
    if (connectionState === constants.CONNECTION_STATES.CONNECTED) {
        const err = new Error(constants.ERRORS.REPAIR_ALREADY_CONNECTED);
        err.code = 'ALREADY_CONNECTED';
        throw err;
    }
    if (pairingRequiredAt === null) {
        const err = new Error(constants.ERRORS.REPAIR_NOT_NEEDED);
        err.code = 'NOT_NEEDED';
        throw err;
    }
    if (repairInProgress) {
        return { started: false, alreadyRunning: true };
    }

    repairInProgress = true;
    clearReconnectTimer();
    clearConnectingWatchdog();
    teardownSocket();

    // Nach 'device_removed' sind die Credentials wertlos - mit ihnen im Ordner
    // laeuft jeder Verbindungsversuch sofort wieder in den 401, und es wird nie
    // ein QR-Code erzeugt. Genau das ist der Grund, warum /qr nach einem Logout
    // bisher dauerhaft leer blieb.
    try {
        fs.rmSync(authFolder, { recursive: true, force: true });
        logger.warn({ authFolder }, 'auth_info geloescht - Re-Pairing gestartet');
        logConnectionEvent('repair_started', { authFolder });
    } catch (err) {
        repairInProgress = false;
        logger.error({ err: err.message, authFolder }, 'auth_info konnte nicht geloescht werden');
        throw new Error('auth_info konnte nicht geloescht werden: ' + err.message);
    }

    qrCode = null;
    connectionState = constants.CONNECTION_STATES.DISCONNECTED;
    repairToken.markStarted();

    // Bewusst nicht awaiten: der HTTP-Request soll nicht bis zum QR haengen.
    connectWhatsApp().catch(err => {
        repairInProgress = false;
        logger.error({ err: err?.message }, 'connectWhatsApp warf beim Re-Pairing');
        scheduleReconnect('repair_failed');
    });

    return { started: true };
}

/**
 * Check if connected
 */
function isConnected() {
    return connectionState === 'connected';
}

/**
 * Send an interactive message (buttons/list) for testing
 * Supports multiple message types to test what works
 */
async function sendInteractiveMessage(phone, options) {
    if (!sock || connectionState !== 'connected') {
        throw new Error('WhatsApp not connected');
    }

    const jid = formatPhoneToJid(phone);
    const { type, text, footer, title, buttons, sections } = options;

    let message;
    let result;

    try {
        switch (type) {
            case 'buttons':
                // Legacy buttons message format
                message = {
                    text: text || 'Bitte wählen Sie eine Option:',
                    footer: footer || '',
                    buttons: buttons.map((btn, i) => ({
                        buttonId: btn.id || `btn_${i}`,
                        buttonText: { displayText: btn.text },
                        type: 1
                    })),
                    headerType: 1
                };
                result = await sock.sendMessage(jid, message);
                break;

            case 'list':
                // List message format
                message = {
                    text: text || 'Bitte wählen Sie aus der Liste:',
                    footer: footer || '',
                    title: title || 'Menü',
                    buttonText: 'Optionen anzeigen',
                    sections: sections || [{
                        title: 'Verfügbare Optionen',
                        rows: buttons.map((btn, i) => ({
                            title: btn.text,
                            rowId: btn.id || `row_${i}`,
                            description: btn.description || ''
                        }))
                    }]
                };
                result = await sock.sendMessage(jid, message);
                break;

            case 'interactive':
                // Native flow interactive message (WhatsApp Business style)
                const interactiveButtons = buttons.map(btn => {
                    if (btn.type === 'url') {
                        return {
                            name: 'cta_url',
                            buttonParamsJson: JSON.stringify({
                                display_text: btn.text,
                                url: btn.url
                            })
                        };
                    } else if (btn.type === 'copy') {
                        return {
                            name: 'cta_copy',
                            buttonParamsJson: JSON.stringify({
                                display_text: btn.text,
                                copy_code: btn.code
                            })
                        };
                    } else {
                        // Default: quick_reply
                        return {
                            name: 'quick_reply',
                            buttonParamsJson: JSON.stringify({
                                display_text: btn.text,
                                id: btn.id || `qr_${buttons.indexOf(btn)}`
                            })
                        };
                    }
                });

                message = {
                    interactiveMessage: {
                        body: { text: text || 'Bitte wählen Sie:' },
                        footer: { text: footer || '' },
                        header: { title: title || '', hasMediaAttachment: false },
                        nativeFlowMessage: {
                            buttons: interactiveButtons
                        }
                    }
                };

                // Use generateWAMessageFromContent for interactive messages
                const { generateWAMessageFromContent, proto } = require('@whiskeysockets/baileys');
                const msg = generateWAMessageFromContent(jid, {
                    viewOnceMessage: {
                        message: {
                            interactiveMessage: proto.Message.InteractiveMessage.create({
                                body: proto.Message.InteractiveMessage.Body.create({ text: text || 'Bitte wählen Sie:' }),
                                footer: proto.Message.InteractiveMessage.Footer.create({ text: footer || '' }),
                                header: proto.Message.InteractiveMessage.Header.create({
                                    title: title || '',
                                    hasMediaAttachment: false
                                }),
                                nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
                                    buttons: interactiveButtons
                                })
                            })
                        }
                    }
                }, { userJid: sock.user.id });

                result = await sock.relayMessage(jid, msg.message, { messageId: msg.key.id });
                result = { key: msg.key };
                break;

            default:
                throw new Error(`Unknown interactive message type: ${type}`);
        }

        logger.info({ phone, type, messageId: result?.key?.id }, 'Interactive message sent');

        return {
            success: true,
            messageId: result?.key?.id,
            type: type
        };

    } catch (error) {
        logger.error({ error: error.message, type, phone }, 'Failed to send interactive message');
        throw error;
    }
}

module.exports = {
    connectWhatsApp,
    sendMessage,
    sendMediaMessage,
    sendInteractiveMessage,
    getStatus,
    getQrCode,
    getQrInfo,
    startRepair,
    isConnected,
    formatPhoneToJid
};
