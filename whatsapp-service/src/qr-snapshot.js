/**
 * QR-Code-Snapshot
 *
 * Speichert den aktuellen QR-Code parallel zum Terminal-Output als Datei
 * im Log-Verzeichnis. Notwendig, wenn der Service als Hintergrund-Dienst
 * laeuft (NSSM/PM2/systemd) und stdout nicht direkt sichtbar ist.
 *
 * Schreibt drei Dateien:
 *   - qr-current.png  → grafischer QR-Code (mit Bildbetrachter scannbar)
 *   - qr-current.txt  → ASCII-Variante als Fallback (z.B. via Notepad)
 *   - qr-current.json → Rohdaten + Timestamp (Debugging)
 *
 * Beim erfolgreichen Connect werden alle drei wieder geloescht.
 */

const fs = require('fs');
const path = require('path');
const { logger, LOG_DIR } = require('./logger');

// 'qrcode' ist optional. Wenn das Paket fehlt (z.B. weil npm install nicht
// gelaufen ist), bleibt der Service startfaehig - er kann nur eben kein
// PNG schreiben. ASCII-Fallback (qrcode-terminal) ist ohnehin separat.
let QRCode = null;
try {
    QRCode = require('qrcode');
} catch (err) {
    logger.warn(
        { err: err.message },
        'Paket "qrcode" nicht installiert - QR-PNG-Snapshot deaktiviert. '
        + 'Mit "npm install" beheben.'
    );
}

function pngPath() { return path.join(LOG_DIR, 'qr-current.png'); }
function txtPath() { return path.join(LOG_DIR, 'qr-current.txt'); }
function metaPath() { return path.join(LOG_DIR, 'qr-current.json'); }

/**
 * Schreibt den aktuellen QR-Code als Bild + Text in den Log-Ordner.
 *
 * @param {string} qr Rohstring aus Baileys connection.update event
 */
async function writeQrSnapshot(qr) {
    if (!qr) return;

    const meta = {
        time: new Date().toISOString(),
        host: require('os').hostname(),
        scannablePngPath: pngPath(),
        textFallbackPath: txtPath(),
        note: 'Bitte qr-current.png mit einem Bildbetrachter öffnen und mit WhatsApp scannen. '
            + 'Verknuepfte Geraete > Geraet hinzufuegen.'
    };

    if (!QRCode) {
        logger.warn('QR-Code-Snapshot uebersprungen - Paket "qrcode" fehlt');
    } else {
        // PNG erzeugen (320x320, mittlere Fehlerkorrektur)
        try {
            await QRCode.toFile(pngPath(), qr, {
                errorCorrectionLevel: 'M',
                type: 'png',
                margin: 2,
                width: 320
            });
            logger.info({ path: pngPath() }, 'QR-Code als PNG geschrieben');
        } catch (err) {
            logger.error({ err: err.message }, 'QR-Code PNG konnte nicht geschrieben werden');
        }

        // ASCII-Fallback
        try {
            const asText = await QRCode.toString(qr, { type: 'utf8', small: true });
            fs.writeFileSync(txtPath(), asText, 'utf8');
        } catch (err) {
            logger.error({ err: err.message }, 'QR-Code TXT konnte nicht geschrieben werden');
        }
    }

    // Metadaten
    try {
        fs.writeFileSync(metaPath(), JSON.stringify(meta, null, 2), 'utf8');
    } catch (err) {
        logger.error({ err: err.message }, 'QR-Code Meta konnte nicht geschrieben werden');
    }
}

/**
 * Loescht die QR-Snapshot-Dateien (z.B. nach erfolgreichem Connect).
 * Schlucken aller Fehler — die Files koennten schon weg sein.
 */
function clearQrSnapshot() {
    for (const p of [pngPath(), txtPath(), metaPath()]) {
        try {
            if (fs.existsSync(p)) {
                fs.unlinkSync(p);
            }
        } catch (_) { /* noop */ }
    }
}

function snapshotPaths() {
    return { png: pngPath(), txt: txtPath(), meta: metaPath() };
}

module.exports = {
    writeQrSnapshot,
    clearQrSnapshot,
    snapshotPaths
};
