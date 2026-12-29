/**
 * REST API for WhatsApp Service
 *
 * Provides endpoints for sending messages and checking status.
 * Uses centralized validation middleware for consistent error handling.
 */

const express = require('express');
const { logger } = require('./logger');
const { sendMessage, sendMediaMessage, sendInteractiveMessage, getStatus, getQrCode, isConnected } = require('./whatsapp');
const {
    validateSendRequest,
    validateInteractiveRequest,
    requireConnection,
    requireApiKey,
    restrictToCidrs,
    requestLogger
} = require('./middleware/validation');
const constants = require('./config/constants');
const { router: repairRouter } = require('./repair');

const app = express();

// ============================================
// Netz-Gate
// ============================================
// Zwei getrennte Listen: die Sende-Endpunkte bleiben auf Loopback, nur die
// Re-Pair-Seite ist aus dem internen Netz erreichbar. Beides ueber .env
// ueberschreibbar.
//
// Das Gate steht BEWUSST als allererste Middleware - vor dem
// JSON-Body-Parser. Sonst wuerde ein Fremder den Server erst einen 20-MB-Body
// parsen lassen und dann den 403 bekommen. Die Pruefung ist die zweite
// Verteidigungslinie; die erste ist, gar nicht erst auf einer oeffentlichen
// Schnittstelle zu lauschen (siehe startServer).
const API_CIDRS = process.env.API_ALLOWED_CIDRS || constants.DEFAULT_API_CIDRS;
const REPAIR_CIDRS = process.env.REPAIR_ALLOWED_CIDRS || constants.REPAIR.DEFAULT_ALLOWED_CIDRS;

const guardApi = restrictToCidrs(API_CIDRS);
const guardRepair = restrictToCidrs(REPAIR_CIDRS);

app.use((req, res, next) => {
    const guard = req.path === '/repair' || req.path.startsWith('/repair/')
        ? guardRepair
        : guardApi;
    return guard(req, res, next);
});

// Middleware
app.use(express.json({ limit: '20mb' }));
app.use(requestLogger);

// Connection check middleware (muss hier definiert werden wegen isConnected)
const checkConnection = requireConnection(isConnected);

/**
 * Health check endpoint
 *
 * Echte Readiness-Probe: liefert 200 nur wenn der Service tatsaechlich mit
 * WhatsApp verbunden ist. Sonst 503 mit Detail-State. Damit funktionieren
 * externe Monitor-Tools (Uptime-Robot, Nagios, k8s readinessProbe) ohne
 * den JSON-Body parsen zu muessen - sie sehen einfach den HTTP-Status.
 */
app.get('/health', (req, res) => {
    const status = getStatus();
    const connected = status.state === constants.CONNECTION_STATES.CONNECTED;
    res.status(connected ? 200 : 503).json({
        status: connected ? 'ok' : 'degraded',
        whatsapp: status.state,
        hasQr: status.hasQr,
        uptimeMs: status.uptimeMs,
        reconnectAttempts: status.reconnectAttempts,
        timestamp: Date.now()
    });
});

/**
 * Get WhatsApp connection status
 */
app.get('/status', requireApiKey, (req, res) => {
    const status = getStatus();
    res.json({
        success: true,
        ...status,
        timestamp: Date.now()
    });
});

/**
 * Get QR code for authentication
 * Returns QR code string that can be rendered
 */
app.get('/qr', requireApiKey, (req, res) => {
    const qr = getQrCode();

    if (!qr) {
        const status = getStatus();
        if (status.state === constants.CONNECTION_STATES.CONNECTED) {
            return res.json({
                success: false,
                error: 'Already connected - no QR code needed'
            });
        }
        return res.json({
            success: false,
            error: 'QR code not available yet - wait for connection'
        });
    }

    res.json({
        success: true,
        qr: qr
    });
});

/**
 * Send a WhatsApp message
 * POST /send
 * Body: { phone: string, message: string }
 */
app.post('/send',
    requireApiKey,
    validateSendRequest,
    checkConnection,
    async (req, res) => {
        const { phone, message } = req.body;

        try {
            const result = await sendMessage(phone, message);
            res.json(result);
        } catch (error) {
            logger.error({ error: error.message, phone }, 'Failed to send message');
            res.status(500).json({
                success: false,
                error: error.message
            });
        }
    }
);

/**
 * Send a media message via WhatsApp
 * POST /send-media
 * Body: { phone: string, data: base64string, mimetype: string, fileName: string, caption?: string }
 */
app.post('/send-media',
    requireApiKey,
    checkConnection,
    async (req, res) => {
        const { phone, data, mimetype, fileName, caption } = req.body;

        if (!phone || !data || !mimetype) {
            return res.status(400).json({
                success: false,
                error: 'phone, data (base64), and mimetype are required'
            });
        }

        try {
            const mediaBuffer = Buffer.from(data, 'base64');
            const result = await sendMediaMessage(phone, mediaBuffer, {
                mimetype,
                fileName: fileName || 'attachment',
                caption: caption || undefined
            });
            res.json(result);
        } catch (error) {
            logger.error({ error: error.message, phone, mimetype }, 'Failed to send media message');
            res.status(500).json({
                success: false,
                error: error.message
            });
        }
    }
);

/**
 * Send interactive message (buttons/list) for testing
 * POST /sendInteractive
 * Body: { phone: string, type: string, text: string, buttons: array, ... }
 *
 * Types:
 * - "buttons": Legacy button format
 * - "list": List/menu format
 * - "interactive": Native flow with quick_reply, cta_url, cta_copy
 */
app.post('/sendInteractive',
    requireApiKey,
    validateInteractiveRequest,
    checkConnection,
    async (req, res) => {
        const { phone, type, text, footer, title, buttons, sections } = req.body;

        try {
            const result = await sendInteractiveMessage(phone, {
                type,
                text,
                footer,
                title,
                buttons,
                sections
            });
            res.json(result);
        } catch (error) {
            logger.error({ error: error.message, phone, type }, 'Failed to send interactive message');
            res.status(500).json({
                success: false,
                error: error.message
            });
        }
    }
);

/**
 * Re-Pairing per Einmal-Link (GET /repair, /repair/start, /repair/state,
 * /repair/qr.png). Muss vor dem 404-Handler stehen.
 */
app.use('/repair', repairRouter);

/**
 * 404 handler
 */
app.use((req, res) => {
    res.status(404).json({
        success: false,
        error: 'Endpoint not found'
    });
});

/**
 * Error handler
 */
app.use((error, req, res, next) => {
    logger.error({ error: error.message, stack: error.stack }, 'Unhandled error');
    res.status(500).json({
        success: false,
        error: 'Internal server error'
    });
});

/**
 * Start the API server
 */
/**
 * Start the API server
 *
 * Bindet standardmaessig NUR auf Loopback - das osTicket-Plugin ruft den
 * Service ueber 127.0.0.1 auf, mehr braucht der Normalbetrieb nicht.
 *
 * Damit die Re-Pair-Seite trotzdem vom Arbeitsplatz aus erreichbar ist, kann
 * ueber REPAIR_BIND_HOST ein ZWEITER Listener auf der LAN-Adresse des Servers
 * gestartet werden (z.B. 192.168.0.10). Das ist 0.0.0.0 deutlich vorzuziehen:
 * dieser Host ist auch von aussen erreichbar, und 0.0.0.0 wuerde den Port auf
 * JEDER Schnittstelle oeffnen - inklusive der oeffentlichen. Mit einer
 * konkreten LAN-IP bleibt die externe Schnittstelle unbelegt.
 */
function startServer() {
    const port = process.env.PORT || constants.DEFAULT_PORT;
    const host = process.env.HOST || constants.DEFAULT_HOST;
    const repairHost = process.env.REPAIR_BIND_HOST || null;

    function listen(bindHost, label) {
        // 'host' kollidiert mit dem hostname-base des Loggers - separat benennen.
        const server = app.listen(port, bindHost, () => {
            logger.info({ bindHost, bindPort: port, label }, 'API listener gestartet');
            console.log(`API Server (${label}) running at http://${bindHost}:${port}`);
        });
        server.on('error', (err) => {
            // Haeufigster Fall: LAN-IP stimmt nicht mehr (DHCP) -> EADDRNOTAVAIL.
            // Der Loopback-Listener soll davon unberuehrt weiterlaufen.
            logger.error({ err: err.message, bindHost, bindPort: port, label },
                'Listener konnte nicht gestartet werden');
        });
        return server;
    }

    console.log('');
    listen(host, 'lokal');

    const wildcard = host === '0.0.0.0' || host === '::';
    if (repairHost && !wildcard && repairHost !== host) {
        listen(repairHost, 'LAN/repair');
    } else if (repairHost && wildcard) {
        logger.warn({ host },
            'REPAIR_BIND_HOST ignoriert - HOST lauscht bereits auf allen Schnittstellen');
    }

    logger.info({ apiCidrs: API_CIDRS, repairCidrs: REPAIR_CIDRS }, 'Netz-Gate aktiv');
    console.log('\nEndpoints:');
    console.log('  GET  /status          - Connection status');
    console.log('  GET  /qr              - Get QR code');
    console.log('  POST /send            - Send message');
    console.log('  POST /send-media      - Send media message');
    console.log('  POST /sendInteractive - Send interactive message (buttons/list)');
    console.log('  GET  /health          - Health check');
    console.log('  GET  /repair?token=   - Re-Pairing per Einmal-Link');
    console.log('\nZugriff (IP-Allowlist, unabhaengig vom Binding):');
    console.log(`  API      : ${API_CIDRS}`);
    console.log(`  /repair  : ${REPAIR_CIDRS}`);
    // Haelfte konfiguriert ist schlimmer als gar nichts: der LAN-Listener
    // nimmt Verbindungen an, das Gate wirft sie dann alle mit 403 ab. Das
    // sieht nach einem Fehler aus, ist aber nur eine fehlende Variable.
    if (repairHost && !process.env.REPAIR_ALLOWED_CIDRS) {
        logger.warn({ repairHost, repairCidrs: REPAIR_CIDRS },
            'REPAIR_BIND_HOST gesetzt, aber REPAIR_ALLOWED_CIDRS nicht - '
            + 'LAN-Zugriffe auf /repair werden mit 403 abgewiesen');
        console.log('  WARNUNG  : REPAIR_BIND_HOST ist gesetzt, REPAIR_ALLOWED_CIDRS');
        console.log('             aber nicht - /repair bleibt aus dem LAN gesperrt.');
    }
    if (!repairHost && !wildcard) {
        console.log('  Hinweis  : Fuer Zugriff vom Arbeitsplatz BEIDE setzen:');
        console.log('             REPAIR_BIND_HOST=<LAN-IP> und REPAIR_ALLOWED_CIDRS');
    }
    if (wildcard) {
        console.log('  WARNUNG  : HOST lauscht auf ALLEN Schnittstellen. Bei extern');
        console.log('             erreichbarem Host besser eine konkrete LAN-IP binden.');
    }
    console.log('');
}

module.exports = { app, startServer };
