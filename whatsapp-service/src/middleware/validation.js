/**
 * Validation Middleware for WhatsApp Service API
 *
 * Zentrale Validierungslogik für alle API-Endpoints.
 * Vermeidet Code-Duplikation und gewährleistet konsistente Fehlerbehandlung.
 */

const crypto = require('crypto');
const { logger } = require('../logger');
const constants = require('../config/constants');

/**
 * Validiert Send-Requests (phone + message)
 */
const validateSendRequest = (req, res, next) => {
    const { phone, message } = req.body;

    // Phone Validation
    if (!phone || typeof phone !== 'string' || phone.trim() === '') {
        return res.status(400).json({
            success: false,
            error: constants.ERRORS.PHONE_REQUIRED
        });
    }

    // Message Validation
    if (!message || typeof message !== 'string' || message.trim() === '') {
        return res.status(400).json({
            success: false,
            error: constants.ERRORS.MESSAGE_REQUIRED
        });
    }

    // Phone Format Validation
    const cleanPhone = phone.replace(/\D/g, '');
    if (cleanPhone.length < constants.MIN_PHONE_LENGTH ||
        cleanPhone.length > constants.MAX_PHONE_LENGTH) {
        return res.status(400).json({
            success: false,
            error: constants.ERRORS.INVALID_PHONE
        });
    }

    // Message Length Validation
    if (message.length > constants.MAX_MESSAGE_LENGTH) {
        return res.status(400).json({
            success: false,
            error: `Message too long (max ${constants.MAX_MESSAGE_LENGTH} characters)`
        });
    }

    next();
};

/**
 * Validiert Interactive Message Requests
 */
const validateInteractiveRequest = (req, res, next) => {
    const { phone, type, buttons } = req.body;

    if (!phone || typeof phone !== 'string' || phone.trim() === '') {
        return res.status(400).json({
            success: false,
            error: constants.ERRORS.PHONE_REQUIRED
        });
    }

    if (!type) {
        return res.status(400).json({
            success: false,
            error: 'Message type is required'
        });
    }

    if (!buttons || !Array.isArray(buttons) || buttons.length === 0) {
        return res.status(400).json({
            success: false,
            error: 'Buttons array is required'
        });
    }

    const cleanPhone = phone.replace(/\D/g, '');
    if (cleanPhone.length < constants.MIN_PHONE_LENGTH ||
        cleanPhone.length > constants.MAX_PHONE_LENGTH) {
        return res.status(400).json({
            success: false,
            error: constants.ERRORS.INVALID_PHONE
        });
    }

    next();
};

/**
 * Prüft WhatsApp-Verbindung
 */
const requireConnection = (isConnectedFn) => (req, res, next) => {
    if (!isConnectedFn()) {
        return res.status(503).json({
            success: false,
            error: constants.ERRORS.NOT_CONNECTED
        });
    }
    next();
};

/**
 * API-Key-Prüfung (Header X-API-Key)
 *
 * Ohne konfigurierten API_KEY wird jede Anfrage abgelehnt. Verglichen werden
 * die Hashes, damit weder Inhalt noch Länge über die Antwortzeit ablesbar sind.
 */
const requireApiKey = (req, res, next) => {
    const expected = process.env.API_KEY;
    if (!expected) {
        logger.error('API_KEY ist nicht gesetzt - Anfrage abgelehnt');
        return res.status(500).json({
            success: false,
            error: constants.ERRORS.API_KEY_NOT_SET
        });
    }

    const hash = value => crypto.createHash('sha256').update(String(value)).digest();
    if (!crypto.timingSafeEqual(hash(req.headers['x-api-key'] || ''), hash(expected))) {
        logger.warn({ ip: req.ip, path: req.path }, 'Ungültiger API-Key');
        return res.status(401).json({
            success: false,
            error: constants.ERRORS.INVALID_API_KEY
        });
    }

    next();
};

/**
 * Normalisiert die Remote-Adresse.
 *
 * Node liefert bei einem auf 0.0.0.0/:: gebundenen Server IPv4-Clients als
 * IPv4-mapped IPv6 (::ffff:192.168.0.5). Ohne das Abschneiden wuerde jede
 * IPv4-Regel ins Leere laufen.
 */
function normalizeIp(ip) {
    if (!ip) return '';
    const lower = String(ip).toLowerCase();
    return lower.startsWith('::ffff:') ? lower.slice(7) : lower;
}

function ipv4ToInt(ip) {
    const parts = ip.split('.');
    if (parts.length !== 4) return null;
    let n = 0;
    for (const part of parts) {
        if (part === '' || !/^\d{1,3}$/.test(part)) return null;
        const value = Number(part);
        if (value > 255) return null;
        n = (n * 256) + value;
    }
    return n;
}

/**
 * Parst einen Eintrag wie '192.168.0.0/24', '127.0.0.1' oder '::1/128'.
 * IPv6 wird bewusst nur als exakte Adresse unterstuetzt - praktisch geht es
 * dabei ausschliesslich um Loopback, und ein vollstaendiger IPv6-Parser waere
 * fuer diesen Zweck deutlich zu viel Apparat.
 */
function parseCidr(entry) {
    const trimmed = String(entry || '').trim();
    if (!trimmed) return null;

    const [addr, bitsRaw] = trimmed.split('/');
    if (addr.includes(':')) {
        return { v6: addr.toLowerCase() };
    }

    const base = ipv4ToInt(addr);
    if (base === null) return null;

    const bits = bitsRaw === undefined ? 32 : Number(bitsRaw);
    if (!Number.isInteger(bits) || bits < 0 || bits > 32) return null;

    // Sonderfall 0: '-1 << 32' ist in JS wegen Shift-modulo-32 wieder -1.
    const mask = bits === 0 ? 0 : ((-1 << (32 - bits)) >>> 0);
    return { base: (base & mask) >>> 0, mask };
}

function matchesRule(ip, rule) {
    if (rule.v6) return ip === rule.v6;
    const value = ipv4ToInt(ip);
    if (value === null) return false;
    return ((value & rule.mask) >>> 0) === rule.base;
}

/**
 * Beschraenkt Zugriffe auf eine Liste von Netzen (Komma-getrennte CIDRs).
 *
 * Wir setzen bewusst KEIN 'trust proxy' - req.ip ist damit die echte
 * Socket-Adresse und laesst sich nicht ueber X-Forwarded-For faelschen.
 */
const restrictToCidrs = (cidrSpec) => {
    const rules = String(cidrSpec || '')
        .split(',')
        .map(parseCidr)
        .filter(Boolean);

    if (rules.length === 0) {
        logger.error({ cidrSpec }, 'Keine gueltige CIDR-Regel - Zugriff wird komplett gesperrt');
    }

    return (req, res, next) => {
        const ip = normalizeIp(req.ip);
        if (rules.some(rule => matchesRule(ip, rule))) return next();

        logger.warn({ ip: req.ip, path: req.path },
            'Request aus nicht erlaubtem Netz abgewiesen');
        return res.status(403).json({
            success: false,
            error: constants.ERRORS.FORBIDDEN_NETWORK
        });
    };
};

/**
 * Request Logging Middleware
 */
const requestLogger = (req, res, next) => {
    const start = Date.now();

    res.on('finish', () => {
        const duration = Date.now() - start;
        logger.debug({
            method: req.method,
            path: req.path,
            status: res.statusCode,
            duration: `${duration}ms`
        }, 'API request completed');
    });

    next();
};

module.exports = {
    validateSendRequest,
    validateInteractiveRequest,
    requireConnection,
    requireApiKey,
    restrictToCidrs,
    requestLogger
};
