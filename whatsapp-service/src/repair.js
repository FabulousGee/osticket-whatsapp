/**
 * Re-Pairing per Einmal-Link
 *
 * Hintergrund: Wird das verknuepfte Geraet serverseitig entfernt
 * (stream:error conflict / device_removed), reconnected der Service bewusst
 * NICHT - es entsteht also auch kein neuer QR-Code. Bisher musste jemand auf
 * den Server, auth_info loeschen und den Dienst neu starten.
 *
 * Stattdessen enthaelt die Alarm-Mail (und damit das osTicket-Ticket) jetzt
 * einen Link. Der QR-Code wird erst beim Oeffnen der Seite erzeugt - deshalb
 * spielt die extrem kurze QR-Lebensdauer (rund 60 Sekunden je Code, danach
 * rotiert Baileys weiter) keine Rolle mehr. Das Token selbst laeuft NICHT ab,
 * es wird erst durch eine wiederhergestellte Verbindung entwertet.
 *
 * Alle Routen haengen hinter der CIDR-Beschraenkung aus api.js.
 */

const express = require('express');
const { logger } = require('./logger');
const constants = require('./config/constants');
const repairToken = require('./repair-token');
const { getQrInfo, getQrCode, startRepair } = require('./whatsapp');

// Wie in qr-snapshot.js: 'qrcode' ist optional, der Service bleibt ohne das
// Paket startfaehig - dann gibt es eben kein PNG.
let QRCode = null;
try {
    QRCode = require('qrcode');
} catch (_) {
    logger.warn('Paket "qrcode" fehlt - die Re-Pair-Seite kann kein QR-Bild rendern');
}

const router = express.Router();

/**
 * Holt das Token aus Query oder Body und prueft es.
 * Antwortet selbst mit 403, wenn es nicht passt.
 */
function requireToken(req, res, next) {
    const token = req.query.token || (req.body && req.body.token);
    if (!repairToken.isValid(token)) {
        logger.warn({ ip: req.ip, path: req.path }, 'Re-Pair-Zugriff mit ungueltigem Token');
        res.status(403);
        // Die Seite selbst soll eine lesbare Meldung zeigen, die JSON-Routen
        // bleiben bei JSON.
        if (req.path === '/') {
            return res.type('html').send(errorPage(
                'Link ungültig',
                'Dieser Link wurde bereits verwendet oder gehört zu einem älteren Vorfall. '
                + 'Er wird ungültig, sobald die WhatsApp-Verbindung wiederhergestellt ist. '
                + 'Falls der Service erneut abgemeldet wurde, enthält das neue Ticket einen neuen Link.'
            ));
        }
        return res.json({ success: false, error: constants.ERRORS.INVALID_REPAIR_TOKEN });
    }
    req.repairTokenValue = token;
    next();
}

/**
 * GET /repair - die Seite selbst.
 */
router.get('/', requireToken, (req, res) => {
    res.type('html').send(repairPage(req.repairTokenValue));
});

/**
 * POST /repair/start - loescht die toten Credentials und verbindet neu,
 * damit WhatsApp einen frischen QR-Code ausliefert.
 */
router.post('/start', requireToken, async (req, res) => {
    try {
        const result = await startRepair();
        logger.info({ ip: req.ip, ...result }, 'Re-Pairing ueber Link angestossen');
        res.json({ success: true, ...result });
    } catch (err) {
        // ALREADY_CONNECTED / NOT_NEEDED sind erwartbare Zustaende, keine
        // Serverfehler - 409 statt 500, damit die Seite sie sauber anzeigt.
        const expected = err.code === 'ALREADY_CONNECTED' || err.code === 'NOT_NEEDED';
        if (!expected) {
            logger.error({ err: err.message }, 'Re-Pairing fehlgeschlagen');
        }
        res.status(expected ? 409 : 500).json({ success: false, error: err.message });
    }
});

/**
 * GET /repair/state - Polling-Ziel der Seite.
 */
router.get('/state', requireToken, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ success: true, ...getQrInfo(), canRenderPng: !!QRCode });
});

/**
 * GET /repair/qr.png - der aktuelle QR-Code als Bild.
 */
router.get('/qr.png', requireToken, async (req, res) => {
    const info = getQrInfo();
    const qr = getQrCode();

    if (!qr) {
        return res.status(404).json({ success: false, error: 'Aktuell kein QR-Code vorhanden' });
    }
    if (!QRCode) {
        return res.status(503).json({
            success: false,
            error: 'Paket "qrcode" nicht installiert - bitte npm install ausfuehren'
        });
    }

    try {
        const png = await QRCode.toBuffer(qr, {
            errorCorrectionLevel: 'M',
            type: 'png',
            margin: 2,
            width: 320
        });
        res.set('Cache-Control', 'no-store');
        res.type('png').send(png);
    } catch (err) {
        logger.error({ err: err.message, seq: info.seq }, 'QR-PNG konnte nicht gerendert werden');
        res.status(500).json({ success: false, error: 'QR-Code konnte nicht gerendert werden' });
    }
});

// ============================================
// HTML
// ============================================

const PAGE_STYLE = `
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: flex; align-items: center;
    justify-content: center; padding: 24px;
    font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
    background: #f1f3f5; color: #1a1d20;
  }
  .card {
    background: #fff; border-radius: 12px; padding: 32px; max-width: 460px;
    width: 100%; box-shadow: 0 2px 16px rgba(0,0,0,.09); text-align: center;
  }
  h1 { font-size: 1.25rem; margin: 0 0 4px; }
  .sub { color: #6c757d; font-size: .875rem; margin: 0 0 24px; }
  .qr-box {
    min-height: 320px; display: flex; align-items: center; justify-content: center;
    background: #f8f9fa; border-radius: 8px; margin-bottom: 20px; padding: 12px;
  }
  .qr-box img { max-width: 100%; height: auto; display: block; }
  .status { font-size: .9375rem; line-height: 1.5; }
  .muted { color: #6c757d; }
  .ok { color: #1a7f37; font-weight: 600; }
  .err { color: #b42318; }
  .steps {
    text-align: left; font-size: .875rem; color: #495057; line-height: 1.6;
    background: #f8f9fa; border-radius: 8px; padding: 14px 18px; margin-top: 20px;
  }
  .steps ol { margin: 6px 0 0; padding-left: 20px; }
  .spinner {
    width: 28px; height: 28px; border: 3px solid #dee2e6; border-top-color: #868e96;
    border-radius: 50%; animation: spin .8s linear infinite;
  }
  @keyframes spin { to { transform: rotate(360deg); } }
  button {
    font: inherit; padding: 10px 20px; border-radius: 8px; border: 1px solid #ced4da;
    background: #fff; cursor: pointer;
  }
  button:hover { background: #f1f3f5; }
  @media (prefers-color-scheme: dark) {
    body { background: #16191d; color: #e9ecef; }
    .card { background: #1f2328; box-shadow: none; }
    .qr-box, .steps { background: #16191d; }
    .steps { color: #adb5bd; }
    .sub, .muted { color: #868e96; }
    button { background: #1f2328; color: #e9ecef; border-color: #343a40; }
    button:hover { background: #2a2f35; }
  }
`;

function page(title, bodyHtml) {
    return `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${title}</title>
<style>${PAGE_STYLE}</style>
</head>
<body><div class="card">${bodyHtml}</div></body>
</html>`;
}

function errorPage(title, message) {
    return page(title, `
    <h1>${title}</h1>
    <p class="status err">${message}</p>
  `);
}

function repairPage(token) {
    // Das Token stammt aus unserem eigenen Generator (Hex) und wurde bereits
    // validiert. Trotzdem hart filtern, bevor es in den Script-Kontext geht.
    const safeToken = String(token).replace(/[^0-9a-f]/g, '');
    const pollMs = constants.REPAIR.POLL_INTERVAL_MS;

    return page('WhatsApp neu verbinden', `
    <h1>WhatsApp neu verbinden</h1>
    <p class="sub">Das verknüpfte Gerät wurde entfernt. Hier neu koppeln.</p>

    <div class="qr-box" id="qrBox"><div class="spinner"></div></div>
    <p class="status muted" id="status">Pairing wird vorbereitet…</p>

    <div class="steps">
      <strong>So geht's:</strong>
      <ol>
        <li>WhatsApp auf dem Smartphone öffnen</li>
        <li>Einstellungen → <em>Verknüpfte Geräte</em></li>
        <li><em>Gerät hinzufügen</em> antippen</li>
        <li>Den QR-Code oben abscannen</li>
      </ol>
    </div>

<script>
(function () {
  var TOKEN = ${JSON.stringify(safeToken)};
  var POLL_MS = ${pollMs};
  var qrBox = document.getElementById('qrBox');
  var statusEl = document.getElementById('status');
  var lastSeq = -1;
  var timer = null;
  var done = false;

  function setStatus(text, cls) {
    statusEl.textContent = text;
    statusEl.className = 'status ' + (cls || 'muted');
  }

  function stop() {
    done = true;
    if (timer) { clearInterval(timer); timer = null; }
  }

  function showRetry() {
    qrBox.innerHTML = '';
    var btn = document.createElement('button');
    btn.textContent = 'Erneut versuchen';
    btn.onclick = function () { location.reload(); };
    qrBox.appendChild(btn);
  }

  function render(state) {
    if (state.state === 'connected') {
      stop();
      qrBox.innerHTML = '<div style="font-size:48px">&#10003;</div>';
      setStatus('Verbunden. Der Service läuft wieder — dieser Link ist jetzt verbraucht.', 'ok');
      return;
    }
    if (state.hasQr) {
      if (state.seq !== lastSeq) {
        lastSeq = state.seq;
        qrBox.innerHTML = '<img alt="QR-Code" src="/repair/qr.png?token=' + TOKEN
          + '&seq=' + state.seq + '">';
      }
      setStatus('QR-Code bereit — jetzt mit WhatsApp scannen. '
        + 'Der Code erneuert sich automatisch.', 'muted');
      return;
    }
    setStatus('Warte auf QR-Code von WhatsApp…', 'muted');
  }

  function poll() {
    if (done) return;
    fetch('/repair/state?token=' + TOKEN)
      .then(function (r) { return r.json(); })
      .then(function (s) { if (s.success) render(s); })
      .catch(function () { setStatus('Service nicht erreichbar.', 'err'); });
  }

  fetch('/repair/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: TOKEN })
  })
    .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, body: j }; }); })
    .then(function (res) {
      if (!res.ok && !res.body.success) {
        stop();
        setStatus(res.body.error || 'Re-Pairing nicht möglich.', 'err');
        showRetry();
        return;
      }
      poll();
      timer = setInterval(poll, POLL_MS);
    })
    .catch(function () {
      stop();
      setStatus('Service nicht erreichbar.', 'err');
      showRetry();
    });
})();
</script>
  `);
}

module.exports = { router };
