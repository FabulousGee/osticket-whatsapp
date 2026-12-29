/**
 * Ausfallsicherer Ersatz fuer Baileys' useMultiFileAuthState()
 *
 * Gleiche Dateistruktur und gleiche API wie das Original - ein bestehender
 * auth_info-Ordner wird unveraendert weiterverwendet. Zwei Unterschiede:
 *
 *   1. Atomares Schreiben. Das Original nutzt fs.writeFile(), das die Datei
 *      zuerst auf 0 Byte kuerzt und dann befuellt. Wird der Prozess in diesem
 *      Moment hart beendet (Server-Shutdown, Stromausfall, Dienst gekillt),
 *      bleibt eine LEERE creds.json zurueck. Genau das ist nach den
 *      Wartungsarbeiten im Oktober 2026 passiert. Hier wird in eine .tmp-Datei
 *      geschrieben, auf die Platte geflusht und dann per rename() ersetzt -
 *      die alte Datei bleibt bis zum letzten Moment vollstaendig erhalten.
 *
 *   2. Lautes Scheitern. Das Original ersetzt eine unlesbare creds.json
 *      kommentarlos durch frische Credentials - der Service zeigt dann einfach
 *      einen QR-Code. Hier wird der Zustand als credsStatus ('ok' | 'missing'
 *      | 'corrupt') zurueckgegeben und die kaputte Datei zur Forensik beiseite
 *      gelegt, statt sie beim naechsten saveCreds() zu ueberschreiben.
 */

const fsp = require('fs/promises');
const path = require('path');
const { BufferJSON, initAuthCreds, proto } = require('@whiskeysockets/baileys');
const { logger } = require('./logger');

const CREDS_FILE = 'creds.json';
const TMP_SUFFIX = '.tmp';

// Windows: rename() scheitert gelegentlich mit EPERM/EBUSY, wenn ein
// Virenscanner die Zieldatei gerade offen hat. Kurz warten und erneut.
const RENAME_RETRIES = 5;
const RENAME_RETRY_DELAY_MS = 50;

function fixFileName(file) {
    return file.replace(/\//g, '__').replace(/:/g, '-');
}

async function renameWithRetry(from, to) {
    for (let attempt = 0; ; attempt++) {
        try {
            await fsp.rename(from, to);
            return;
        } catch (err) {
            const retryable = err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES';
            if (!retryable || attempt >= RENAME_RETRIES) throw err;
            await new Promise(r => setTimeout(r, RENAME_RETRY_DELAY_MS * (attempt + 1)));
        }
    }
}

/**
 * @param {string} folder auth_info-Ordner
 * @returns {Promise<{state: object, saveCreds: Function,
 *                    credsStatus: 'ok'|'missing'|'corrupt'}>}
 */
async function useAtomicMultiFileAuthState(folder) {
    // Pro Datei eine Promise-Kette: Schreibvorgaenge auf dieselbe Datei laufen
    // strikt nacheinander, sonst koennten sich zwei rename() ueberholen.
    const locks = new Map();

    function withFileLock(filePath, fn) {
        const prev = locks.get(filePath) || Promise.resolve();
        const next = prev.then(fn, fn);
        const tail = next.catch(() => { /* Fehler gehen an den Aufrufer */ });
        locks.set(filePath, tail);
        tail.then(() => { if (locks.get(filePath) === tail) locks.delete(filePath); });
        return next;
    }

    function writeData(data, file) {
        const filePath = path.join(folder, fixFileName(file));
        return withFileLock(filePath, async () => {
            const tmpPath = filePath + TMP_SUFFIX;
            const fh = await fsp.open(tmpPath, 'w');
            try {
                await fh.writeFile(JSON.stringify(data, BufferJSON.replacer), 'utf8');
                // Ohne sync() kann nach einem Stromausfall trotz rename() eine
                // leere Datei auf der Platte stehen (Metadaten vor Daten).
                await fh.sync();
            } finally {
                await fh.close();
            }
            await renameWithRetry(tmpPath, filePath);
        });
    }

    async function readData(file) {
        try {
            const raw = await fsp.readFile(path.join(folder, fixFileName(file)), 'utf8');
            return JSON.parse(raw, BufferJSON.reviver);
        } catch (_) {
            return null;
        }
    }

    async function removeData(file) {
        try {
            await fsp.unlink(path.join(folder, fixFileName(file)));
        } catch (_) { /* existiert nicht - auch gut */ }
    }

    const folderInfo = await fsp.stat(folder).catch(() => null);
    if (folderInfo && !folderInfo.isDirectory()) {
        throw new Error(`Auth-Pfad ist kein Verzeichnis: ${folder}`);
    }
    if (!folderInfo) {
        await fsp.mkdir(folder, { recursive: true });
    }

    // Reste eines abgebrochenen Schreibvorgangs: die Zieldatei ist dank
    // rename() noch intakt, die .tmp-Datei ist wertlos.
    try {
        for (const name of await fsp.readdir(folder)) {
            if (name.endsWith(TMP_SUFFIX)) {
                await fsp.unlink(path.join(folder, name)).catch(() => {});
            }
        }
    } catch (_) { /* nicht kritisch */ }

    // creds.json gesondert laden, damit "fehlt" und "kaputt" unterscheidbar sind.
    const credsPath = path.join(folder, CREDS_FILE);
    let creds = null;
    let credsStatus = 'ok';
    let raw = null;
    try {
        raw = await fsp.readFile(credsPath, 'utf8');
    } catch (err) {
        if (err.code !== 'ENOENT') {
            logger.error({ err: err.message, file: credsPath }, 'creds.json nicht lesbar');
        }
    }
    if (raw === null) {
        credsStatus = 'missing';
    } else {
        try {
            creds = JSON.parse(raw, BufferJSON.reviver);
        } catch (err) {
            credsStatus = 'corrupt';
            const aside = `${credsPath}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`;
            await fsp.rename(credsPath, aside).catch(() => {});
            logger.error(
                { err: err.message, bytes: Buffer.byteLength(raw), movedTo: aside },
                'creds.json ist leer oder beschaedigt - WhatsApp-Session verloren, Re-Pairing noetig'
            );
        }
    }
    if (!creds) {
        creds = initAuthCreds();
    }

    return {
        credsStatus,
        state: {
            creds,
            keys: {
                get: async (type, ids) => {
                    const data = {};
                    await Promise.all(ids.map(async id => {
                        let value = await readData(`${type}-${id}.json`);
                        if (type === 'app-state-sync-key' && value) {
                            value = proto.Message.AppStateSyncKeyData.fromObject(value);
                        }
                        data[id] = value;
                    }));
                    return data;
                },
                set: async data => {
                    const tasks = [];
                    for (const category in data) {
                        for (const id in data[category]) {
                            const value = data[category][id];
                            const file = `${category}-${id}.json`;
                            tasks.push(value ? writeData(value, file) : removeData(file));
                        }
                    }
                    await Promise.all(tasks);
                }
            }
        },
        saveCreds: () => writeData(creds, CREDS_FILE)
    };
}

module.exports = { useAtomicMultiFileAuthState };
