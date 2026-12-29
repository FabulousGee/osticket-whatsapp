/**
 * WhatsApp Service Constants
 *
 * Zentrale Definition aller Konstanten für den WhatsApp-Service.
 * Vermeidet Magic Numbers und Strings im gesamten Code.
 */

module.exports = {
    // ==========================================
    // RECONNECTION
    // ==========================================
    // Exponentielles Backoff: BASE, dann Verdopplung bis MAX_DELAY.
    // Der Service gibt NIE endgueltig auf - nach WARN_AFTER erfolglosen
    // Versuchen geht einmalig eine Warnmail raus, die Versuche laufen weiter.
    RECONNECT_BASE_DELAY_MS: 3000,
    RECONNECT_MAX_DELAY_MS: 60000,
    RECONNECT_WARN_AFTER_ATTEMPTS: 5,
    // Watchdog: bleibt die Verbindung nach 'connecting' so lange ohne 'open'
    // haengen, wird ein harter Reconnect erzwungen (verhindert den Dauer-Hang
    // im Zustand 'connecting').
    CONNECTING_WATCHDOG_MS: 90000,

    // ==========================================
    // CACHING
    // ==========================================
    MESSAGE_CACHE_TTL_MS: 60000,
    MESSAGE_CACHE_CLEANUP_INTERVAL_MS: 30000,
    RETRY_COUNTER_TTL_SEC: 600,
    RETRY_CHECK_PERIOD_SEC: 60,
    MESSAGE_STORE_TTL_SEC: 3600,

    // ==========================================
    // TIMEOUTS
    // ==========================================
    QUERY_TIMEOUT_MS: 60000,
    CONNECT_TIMEOUT_MS: 60000,
    KEEPALIVE_INTERVAL_MS: 30000,

    // ==========================================
    // SERVER
    // ==========================================
    DEFAULT_PORT: 3000,
    DEFAULT_HOST: '127.0.0.1',

    // Netze, die auf die normale API (/send, /status, ...) zugreifen duerfen.
    // Bewusst nur Loopback: auch wenn HOST=0.0.0.0 gesetzt ist, bleibt die
    // Sende-API lokal. Nur die Re-Pair-Seite bekommt den weiteren Bereich.
    DEFAULT_API_CIDRS: '127.0.0.1/32,::1/128',

    // ==========================================
    // LOGGING
    // ==========================================
    // Groessenbremse je Logdatei; bei Ueberschreitung wandert die Datei nach
    // <name>.1.log und es geht frisch weiter (genau eine Generation).
    LOG_MAX_FILE_MB: 2,
    // Tageslogs aelter als das werden beim Tageswechsel geloescht.
    LOG_RETENTION_DAYS: 14,

    // ==========================================
    // RE-PAIRING (QR-Link im Alarm-Ticket)
    // ==========================================
    REPAIR: {
        // Liegt im LOG_DIR, damit ein Service-Neustart den Link nicht entwertet.
        TOKEN_FILE: 'repair-token.json',
        TOKEN_BYTES: 32,
        // Takt, in dem die Re-Pair-Seite den Status/QR nachlaedt.
        POLL_INTERVAL_MS: 2000,
        // Wie die uebrige API: nur Loopback. Wer die Seite vom Arbeitsplatz aus
        // oeffnen will, traegt sein Netz bewusst in REPAIR_ALLOWED_CIDRS ein -
        // zusammen mit REPAIR_BIND_HOST. Ein Default, der ein ganzes /24
        // freigibt, waere auf einem extern erreichbaren Host die falsche
        // Voreinstellung.
        DEFAULT_ALLOWED_CIDRS: '127.0.0.1/32,::1/128'
    },

    // ==========================================
    // WEBHOOK
    // ==========================================
    WEBHOOK_MAX_RETRIES: 3,
    WEBHOOK_RETRY_DELAY_MS: 1000,

    // ==========================================
    // MEDIA
    // ==========================================
    MAX_MEDIA_SIZE_BYTES: 10 * 1024 * 1024,  // 10 MB

    // ==========================================
    // VALIDATION
    // ==========================================
    MIN_PHONE_LENGTH: 10,
    MAX_PHONE_LENGTH: 15,
    MAX_MESSAGE_LENGTH: 4096,

    // ==========================================
    // MESSAGE TYPES
    // ==========================================
    MESSAGE_TYPES: {
        TEXT: 'text',
        IMAGE: 'image',
        DOCUMENT: 'document',
        AUDIO: 'audio',
        VIDEO: 'video',
        STICKER: 'sticker',
        CONTACT: 'contact',
        LOCATION: 'location'
    },

    // ==========================================
    // FALLBACK LABELS (German)
    // ==========================================
    LABELS: {
        IMAGE: '[Bild]',
        DOCUMENT: '[Dokument]',
        AUDIO: '[Sprachnachricht]',
        VIDEO: '[Video]',
        STICKER: '[Sticker]',
        CONTACT: '[Kontakt]',
        LOCATION: '[Standort]',
        UNKNOWN: '[Unbekannter Nachrichtentyp]'
    },

    // ==========================================
    // CONNECTION STATES
    // ==========================================
    CONNECTION_STATES: {
        DISCONNECTED: 'disconnected',
        CONNECTING: 'connecting',
        CONNECTED: 'connected',
        QR_READY: 'qr_ready'
    },

    // ==========================================
    // GERMAN COUNTRY CODE
    // ==========================================
    GERMAN_COUNTRY_CODE: '49',

    // ==========================================
    // ERROR MESSAGES
    // ==========================================
    ERRORS: {
        PHONE_REQUIRED: 'Phone number is required',
        MESSAGE_REQUIRED: 'Message is required',
        INVALID_PHONE: 'Invalid phone number format',
        NOT_CONNECTED: 'WhatsApp not connected',
        INVALID_API_KEY: 'Invalid API key',
        API_KEY_NOT_SET: 'Server misconfiguration: API_KEY not set',
        WEBHOOK_URL_NOT_SET: 'WEBHOOK_URL not configured',
        FORBIDDEN_NETWORK: 'Zugriff aus diesem Netz nicht erlaubt',
        INVALID_REPAIR_TOKEN: 'Link ungueltig oder bereits verbraucht',
        REPAIR_ALREADY_CONNECTED: 'WhatsApp ist verbunden - Re-Pairing nicht noetig',
        REPAIR_NOT_NEEDED: 'Session ist nicht verloren - Re-Pairing gesperrt'
    }
};
