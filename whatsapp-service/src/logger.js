/**
 * Persistent Logger
 *
 * Pino-Multistream, der parallel nach stdout und in tägliche Logdateien schreibt.
 * Zusätzlich existiert ein dedizierter Connection-Event-Stream für Disconnect-
 * Forensik.
 *
 * Warum nicht einfach pino-roll? Wir wollen keine zusätzliche Dependency und
 * keinen Worker-Thread, der zerbrechen kann. Stattdessen schreiben wir mit
 * pro-Tages-Dateien (whatsapp-service-YYYY-MM-DD.log) und einem Append-Stream
 * für Connection-Events.
 *
 * Der Platzbedarf ist zweifach gedeckelt, beides ohne Konfigurationszwang:
 *   - pro Datei eine Groessenbremse (LOG_MAX_FILE_MB, Default 2 MB) mit genau
 *     EINER Ueberlauf-Generation (<name>.1.log) → hoechstens 2x pro Log
 *   - Tageslogs aelter als LOG_RETENTION_DAYS (Default 14) werden geloescht
 * Worst Case im Default also ~15 Tage x 2 Dateien x 2 MB plus die beiden
 * Connection-Event-Dateien — rund 62 MB statt unbegrenzt.
 */

const fs = require('fs');
const path = require('path');
const pino = require('pino');
const os = require('os');
const constants = require('./config/constants');

const REQUESTED_LOG_DIR = process.env.LOG_DIR
    ? path.resolve(process.env.LOG_DIR)
    : path.join(__dirname, '..', 'logs');

/**
 * Stellt sicher, dass das Log-Verzeichnis schreibbar ist. Faellt bei
 * Permission-Fehlern auf einen Fallback unter os.tmpdir() zurueck, damit
 * der Service startfaehig bleibt und der Operator im stderr-Log eine
 * unmissverstaendliche Fehlermeldung bekommt.
 *
 * Klassischer Fall: LOG_DIR zeigt auf ein ACL-geschuetztes Verzeichnis
 * (z.B. Bitnami nginx logs), aber der NSSM-Service-User darf dort nicht
 * schreiben. Ohne dieser Faengt-Logik stirbt der Service ohne Spur.
 */
function ensureWritable(dir) {
    try {
        fs.mkdirSync(dir, { recursive: true });
        // Schreibrecht aktiv pruefen, nicht nur Existenz.
        const probe = path.join(dir, '.write-probe');
        fs.writeFileSync(probe, '');
        fs.unlinkSync(probe);
        return { dir, fellBack: false };
    } catch (err) {
        const fallback = path.join(os.tmpdir(), 'whatsapp-service-logs');
        const banner = '[logger] LOG_DIR "' + dir + '" nicht beschreibbar ('
            + err.code + ': ' + err.message + '). Fallback: ' + fallback;
        process.stderr.write(banner + '\n');
        try {
            fs.mkdirSync(fallback, { recursive: true });
            return { dir: fallback, fellBack: true };
        } catch (err2) {
            process.stderr.write('[logger] FATAL: auch Fallback nicht beschreibbar: '
                + err2.message + '\n');
            throw err2;
        }
    }
}

const { dir: LOG_DIR, fellBack: LOG_DIR_FALLBACK } = ensureWritable(REQUESTED_LOG_DIR);

const LEVEL = process.env.LOG_LEVEL || 'info';

const MAX_FILE_BYTES = Math.max(1, Number(process.env.LOG_MAX_FILE_MB) || constants.LOG_MAX_FILE_MB)
    * 1024 * 1024;
const RETENTION_DAYS = Math.max(1, Number(process.env.LOG_RETENTION_DAYS) || constants.LOG_RETENTION_DAYS);

// Nur Dateien aus unserem eigenen Namensschema werden aufgeraeumt. NSSM-Logs,
// QR-Snapshots und last-disconnect.json bleiben unangetastet.
const DAILY_LOG_PATTERN = /^whatsapp-service-\d{4}-\d{2}-\d{2}(\.1)?\.log$/;

/**
 * Minimaler groessenbasierter Rotator ohne Fremd-Dependency.
 *
 * Haelt pro Logdatei genau EINE Ueberlauf-Generation (<name>.1<ext>): ist die
 * aktive Datei voll, wandert sie nach .1 (eine dort liegende aeltere Generation
 * wird ueberschrieben) und es geht frisch weiter. Damit ist der Platzbedarf je
 * Log hart auf 2 x maxBytes gedeckelt, ohne dass jemand etwas konfigurieren
 * oder manuell aufraeumen muss.
 */
function createRotatingStream(filePath, maxBytes) {
    let stream = null;
    let written = 0;

    const ext = path.extname(filePath);
    const overflowPath = path.join(
        path.dirname(filePath),
        path.basename(filePath, ext) + '.1' + ext
    );

    function open() {
        // Groesse der bestehenden Datei uebernehmen - sonst wuerde ein
        // Service-Neustart den Zaehler auf 0 setzen und die Bremse waere weg.
        try {
            written = fs.statSync(filePath).size;
        } catch (_) {
            written = 0;
        }
        stream = fs.createWriteStream(filePath, { flags: 'a' });
        stream.on('error', (err) => {
            process.stderr.write(`[logger] stream error (${filePath}): ${err.message}\n`);
        });
    }

    function rotate() {
        try { if (stream) stream.end(); } catch (_) { /* noop */ }
        stream = null;
        try {
            fs.rmSync(overflowPath, { force: true });
            fs.renameSync(filePath, overflowPath);
        } catch (err) {
            // Rename gescheitert (Datei gesperrt, Virenscanner, ...). Lieber
            // ueber das Limit hinaus weiterschreiben als Logs zu verlieren -
            // der naechste Versuch kommt beim naechsten Ueberschreiten.
            process.stderr.write(`[logger] rotate failed (${filePath}): ${err.message}\n`);
        }
        open();
    }

    open();

    return {
        write(chunk) {
            if (!stream) open();
            const size = Buffer.byteLength(chunk);
            // written > 0 verhindert eine Endlosrotation, falls ein einzelner
            // Eintrag fuer sich schon groesser als maxBytes ist.
            if (written > 0 && written + size > maxBytes) rotate();
            written += size;
            stream.write(chunk);
        },
        end() {
            try { if (stream) stream.end(); } catch (_) { /* noop */ }
            stream = null;
        }
    };
}

/**
 * Entfernt Tageslogs, die aelter als RETENTION_DAYS sind. Laeuft beim Start
 * und bei jedem Tageswechsel - haeufiger ist nicht noetig, weil pro Tag
 * ohnehin nur eine neue Datei entsteht.
 */
function pruneOldLogs() {
    const cutoff = Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000;

    let entries;
    try {
        entries = fs.readdirSync(LOG_DIR);
    } catch (err) {
        process.stderr.write(`[logger] prune: readdir failed: ${err.message}\n`);
        return;
    }

    for (const name of entries) {
        if (!DAILY_LOG_PATTERN.test(name)) continue;
        const full = path.join(LOG_DIR, name);
        try {
            if (fs.statSync(full).mtimeMs < cutoff) {
                fs.rmSync(full, { force: true });
                process.stdout.write(`[logger] altes Tageslog entfernt: ${name}\n`);
            }
        } catch (_) { /* noop - Datei ist weg oder gesperrt */ }
    }
}

/**
 * Datei-Stream für das Tageslog. Wird beim ersten Aufruf erzeugt.
 * Beim Tageswechsel rotiert der Stream automatisch (nächste Schreibaktion
 * stellt fest, dass sich das Datum geändert hat).
 */
let currentDate = null;
let currentDailyStream = null;

function dailyLogPath(date = new Date()) {
    const yyyy = date.getFullYear();
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    const dd = String(date.getDate()).padStart(2, '0');
    return path.join(LOG_DIR, `whatsapp-service-${yyyy}-${mm}-${dd}.log`);
}

function getDailyStream() {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== currentDate) {
        if (currentDailyStream) currentDailyStream.end();
        currentDate = today;
        currentDailyStream = createRotatingStream(dailyLogPath(), MAX_FILE_BYTES);
        // Tageswechsel ist der natuerliche Moment fuers Aufraeumen.
        pruneOldLogs();
    }
    return currentDailyStream;
}

const dailyProxy = {
    write(chunk) {
        try {
            getDailyStream().write(chunk);
        } catch (err) {
            process.stderr.write(`[logger] could not write daily log: ${err.message}\n`);
        }
    }
};

const streams = [
    { level: LEVEL, stream: process.stdout },
    { level: LEVEL, stream: dailyProxy }
];

const baseLogger = pino(
    { level: LEVEL, base: { pid: process.pid, host: require('os').hostname() } },
    pino.multistream(streams)
);

/**
 * Dedizierter Append-Stream für Connection-Lifecycle-Events.
 * Wird beim Disconnect/Connect/QR/Reconnect bewusst zusätzlich befüllt,
 * damit man die Historie auch dann noch hat, wenn das Tageslog rotiert
 * oder vom Operator gelöscht wurde.
 *
 * Gleiche Groessenbremse wie das Tageslog, aber KEINE Altersregel: die
 * Disconnect-Historie ist das Werkzeug fuer genau die Faelle, die man erst
 * Wochen spaeter untersucht. Sie darf nur nicht unbegrenzt wachsen.
 */
const connectionEventsFile = path.join(LOG_DIR, 'connection-events.log');
const connectionEventsStream = createRotatingStream(connectionEventsFile, MAX_FILE_BYTES);

/**
 * Schreibt ein Connection-Event sowohl ins Standard-Log (Level: info) als auch
 * append-only in connection-events.log und zusätzlich als „letzter Stand"-
 * Snapshot in last-disconnect.json (bei close/loggedOut).
 *
 * @param {string} event open|close|qr|reconnect|loggedOut|...
 * @param {object} details Beliebige Zusatzfelder (uptimeMs, statusCode, error, ...)
 */
function logConnectionEvent(event, details = {}) {
    const entry = {
        time: new Date().toISOString(),
        event,
        ...details
    };

    // Standard-Logger (geht ins Tageslog + stdout)
    baseLogger.info({ connectionEvent: event, ...details }, `[connection] ${event}`);

    // Append-only History
    try {
        connectionEventsStream.write(JSON.stringify(entry) + '\n');
    } catch (err) {
        process.stderr.write(`[logger] could not append connection event: ${err.message}\n`);
    }

    // Letzter Stand bei terminal events
    if (event === 'close' || event === 'loggedOut') {
        const snapshotPath = path.join(LOG_DIR, 'last-disconnect.json');
        try {
            fs.writeFileSync(snapshotPath, JSON.stringify(entry, null, 2));
        } catch (err) {
            process.stderr.write(`[logger] could not write last-disconnect.json: ${err.message}\n`);
        }
    }
}

/**
 * Sauberer Shutdown der Streams (z. B. vor process.exit).
 */
function closeStreams() {
    try { connectionEventsStream.end(); } catch (_) { /* noop */ }
    try { if (currentDailyStream) currentDailyStream.end(); } catch (_) { /* noop */ }
}

module.exports = {
    logger: baseLogger,
    logConnectionEvent,
    closeStreams,
    LOG_DIR
};
