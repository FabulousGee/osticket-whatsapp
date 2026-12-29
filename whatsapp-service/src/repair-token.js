/**
 * Einmal-Token fuer das Re-Pairing
 *
 * Es ist immer hoechstens EIN Token aktiv. Es hat bewusst KEINE Ablaufzeit:
 * der Link landet in einem osTicket-Ticket, und niemand schaut dort im
 * Minutentakt rein. Ungueltig wird das Token erst, wenn die WhatsApp-
 * Verbindung wieder steht — dann ruft whatsapp.js consume() auf.
 *
 * Persistiert als JSON im LOG_DIR, damit ein Service-Neustart (oder ein
 * erneuter Logout) den bereits verschickten Link nicht entwertet: ensure()
 * gibt ein vorhandenes, noch nicht verbrauchtes Token unveraendert zurueck.
 *
 * Dieses Modul haengt bewusst NICHT an whatsapp.js — sonst entstuende ein
 * Require-Zyklus (whatsapp.js braucht ensure()/consume(), die Re-Pair-Routen
 * in repair.js brauchen beides).
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { logger, LOG_DIR } = require('./logger');
const constants = require('./config/constants');

const TOKEN_PATH = path.join(LOG_DIR, constants.REPAIR.TOKEN_FILE);

// In-Memory-Spiegel der Datei. null = noch nicht gelesen bzw. nicht vorhanden.
let cached = null;
let loaded = false;

function load() {
    if (loaded) return cached;
    loaded = true;
    try {
        cached = JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf8'));
    } catch (_) {
        // Datei fehlt oder ist kaputt - beides heisst schlicht "kein Token".
        cached = null;
    }
    return cached;
}

function persist(entry) {
    cached = entry;
    loaded = true;
    try {
        fs.writeFileSync(TOKEN_PATH, JSON.stringify(entry, null, 2), 'utf8');
    } catch (err) {
        // Nicht fatal: der Link funktioniert in diesem Prozess trotzdem, er
        // ueberlebt nur keinen Neustart. Laut loggen, nicht werfen.
        logger.error({ err: err.message, file: TOKEN_PATH },
            'Repair-Token konnte nicht gespeichert werden');
    }
}

/**
 * Liefert das aktive Token oder stellt ein neues aus.
 *
 * Ein bereits ausgestelltes, noch nicht verbrauchtes Token wird
 * WIEDERVERWENDET. Sonst wuerde jeder erneute loggedOut-Event den Link im
 * bereits offenen Ticket entwerten.
 *
 * @param {string} reason Ausloeser, nur fuer die Forensik (z.B. 'loggedOut')
 * @returns {{token: string, createdAt: string, reason: string,
 *            startedAt: ?string, consumedAt: ?string}}
 */
function ensure(reason) {
    const existing = load();
    if (existing && existing.token && !existing.consumedAt) {
        return existing;
    }

    const entry = {
        token: crypto.randomBytes(constants.REPAIR.TOKEN_BYTES).toString('hex'),
        reason: reason || 'unknown',
        createdAt: new Date().toISOString(),
        startedAt: null,
        consumedAt: null
    };
    persist(entry);
    logger.info({ reason: entry.reason }, 'Neues Repair-Token ausgestellt');
    return entry;
}

/**
 * Prueft einen Kandidaten gegen das aktive Token (timing-safe).
 */
function isValid(candidate) {
    const active = load();
    if (!active || !active.token || active.consumedAt) return false;
    if (typeof candidate !== 'string') return false;

    const a = Buffer.from(candidate);
    const b = Buffer.from(active.token);
    // timingSafeEqual wirft bei Laengenungleichheit - vorher abfangen.
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

/**
 * Vermerkt, dass ueber diesen Link ein Re-Pairing angestossen wurde.
 * Macht das Token NICHT ungueltig - das passiert erst in consume().
 */
function markStarted() {
    const active = load();
    if (!active || active.consumedAt) return;
    persist({ ...active, startedAt: new Date().toISOString() });
}

/**
 * Verbraucht das aktive Token. Wird bei erfolgreichem 'connection open'
 * aufgerufen — unabhaengig davon, ob ueber den Link oder manuell am Server
 * neu gepairt wurde. Sobald die Verbindung steht, hat der Link seinen Zweck
 * erfuellt und darf keine laufende Session mehr wegwerfen koennen.
 *
 * @returns {boolean} true, wenn tatsaechlich ein Token entwertet wurde
 */
function consume() {
    const active = load();
    if (!active || !active.token || active.consumedAt) return false;
    persist({ ...active, consumedAt: new Date().toISOString() });
    logger.info({ createdAt: active.createdAt, startedAt: active.startedAt },
        'Repair-Token verbraucht - Verbindung steht wieder');
    return true;
}

/**
 * Statusabbild ohne das Geheimnis selbst (fuer Logs und /status).
 */
function describe() {
    const active = load();
    if (!active) return { present: false };
    return {
        present: true,
        reason: active.reason,
        createdAt: active.createdAt,
        startedAt: active.startedAt,
        consumedAt: active.consumedAt,
        valid: !active.consumedAt
    };
}

/**
 * Baut die Adresse, die im Alarm-Ticket landet.
 *
 * REPAIR_BASE_URL explizit setzen, wenn der Host unter einem anderen Namen
 * oder hinter einem Reverse-Proxy erreichbar ist. Ohne die Variable raten wir
 * ueber den Hostnamen - im LAN mit funktionierendem DNS reicht das.
 */
function publicUrl(token) {
    const port = process.env.PORT || constants.DEFAULT_PORT;
    const base = (process.env.REPAIR_BASE_URL || `http://${os.hostname()}:${port}`)
        .replace(/\/+$/, '');
    return `${base}/repair?token=${encodeURIComponent(token)}`;
}

module.exports = {
    ensure,
    isValid,
    markStarted,
    consume,
    describe,
    publicUrl,
    TOKEN_PATH
};
