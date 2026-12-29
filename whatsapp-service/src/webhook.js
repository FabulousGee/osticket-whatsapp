/**
 * Webhook sender for outgoing notifications to osTicket
 *
 * Handles message forwarding to osTicket with retry logic
 * to prevent message loss during temporary outages.
 */

const fs = require('fs');
const path = require('path');
const { logger, LOG_DIR } = require('./logger');
const constants = require('./config/constants');

const DLQ_FILE = path.join(LOG_DIR, 'dlq.ndjson');

// In-Flight-Webhooks, damit ein Graceful Shutdown sie vor process.exit
// noch zu Ende laufen lassen kann (siehe drainPending / whatsapp.js).
const pending = new Set();

/**
 * Decide whether an HTTP status warrants a retry.
 *
 * Transient server-side / network issues are worth retrying; semantic
 * client errors (401/403/400 …) are not — they only produce log spam and
 * latency, because a misconfigured secret will fail identically every time.
 *
 * @param {number} status HTTP status (0 = no response / network error)
 * @returns {boolean} True if the request should be retried
 */
function isRetryableStatus(status) {
    if (status === 0) return true;            // network error, no response
    if (status >= 500) return true;           // server-side failure
    if (status === 408 || status === 429) return true; // timeout / rate limit
    return false;                             // 4xx semantic error → don't retry
}

/**
 * Send incoming message data to osTicket webhook
 *
 * @param {Object} data Message data to send
 * @returns {Promise<{success: boolean, status: number, retryable: boolean}>}
 */
async function sendWebhook(data) {
    const webhookUrl = process.env.WEBHOOK_URL;
    const webhookSecret = process.env.WEBHOOK_SECRET;

    if (!webhookUrl) {
        logger.error(constants.ERRORS.WEBHOOK_URL_NOT_SET);
        return { success: false, status: 0, retryable: false };
    }

    const payload = {
        event: 'message.received',
        timestamp: Date.now(),
        data: {
            messageId: data.messageId,
            phone: data.phone,
            name: data.name,
            type: data.type,
            text: data.text,
            media: data.media || null,
            originalTimestamp: data.timestamp
        }
    };

    try {
        const response = await fetch(webhookUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Webhook-Secret': webhookSecret || '',
                'User-Agent': 'WhatsApp-osTicket-Service/1.0'
            },
            body: JSON.stringify(payload)
        });

        if (!response.ok) {
            const text = await response.text();
            const retryable = isRetryableStatus(response.status);
            logger.error({
                status: response.status,
                retryable,
                body: text.substring(0, 200),
                messageId: data.messageId
            }, 'Webhook request failed');
            return { success: false, status: response.status, retryable };
        }

        logger.debug({ messageId: data.messageId }, 'Webhook sent successfully');
        return { success: true, status: response.status, retryable: false };

    } catch (error) {
        // Node-fetch verschluckt die wirkliche Ursache hinter "fetch failed".
        // Sie steckt in error.cause (Node >= 18). Typische cause.code-Werte:
        //   ENOTFOUND        → DNS-Aufloesung fehlgeschlagen
        //   EAI_AGAIN        → temporaerer DNS-Fehler
        //   ECONNREFUSED     → Service nicht auf dem Port erreichbar
        //   ECONNRESET       → Verbindung wurde unterbrochen
        //   ETIMEDOUT        → Netzwerk-Timeout
        //   CERT_HAS_EXPIRED → TLS-Zertifikat abgelaufen
        //   UNABLE_TO_VERIFY_LEAF_SIGNATURE → Self-signed / unbekannte CA
        //   DEPTH_ZERO_SELF_SIGNED_CERT     → Self-signed Cert
        const cause = error.cause || {};
        logger.error({
            error: error.message,
            causeCode: cause.code || null,
            causeMessage: cause.message || null,
            causeErrno: cause.errno || null,
            url: webhookUrl,
            messageId: data.messageId
        }, 'Webhook request error');
        // Netzwerkfehler sind transient → retrybar.
        return { success: false, status: 0, retryable: true };
    }
}

/**
 * Persist a permanently failed payload to the dead letter queue.
 *
 * Lightweight, dependency-free: one JSON object per line in LOG_DIR/dlq.ndjson.
 * Can be replayed later by an operator without Redis/DB.
 *
 * @param {Object} data Original message data
 * @param {string} reason Why it ended up in the DLQ
 */
function writeToDeadLetterQueue(data, reason) {
    try {
        const entry = JSON.stringify({
            failedAt: new Date().toISOString(),
            reason,
            data
        }) + '\n';
        fs.appendFileSync(DLQ_FILE, entry);
        logger.warn({ messageId: data.messageId, dlq: DLQ_FILE }, 'Message written to dead letter queue');
    } catch (err) {
        logger.error({
            error: err.message,
            messageId: data.messageId
        }, 'Failed to write to dead letter queue - MESSAGE LOST');
    }
}

/**
 * Send webhook with retry logic (iterative).
 *
 * Retries transient failures with linear backoff. Non-retryable responses
 * (4xx, missing config) fail fast. Permanently failed payloads are written
 * to the dead letter queue so they can be recovered later.
 *
 * The returned promise is tracked in `pending` so a graceful shutdown can
 * await in-flight deliveries before exiting.
 *
 * @param {Object} data Message data to send
 * @returns {Promise<boolean>} Success status
 */
function sendWebhookWithRetry(data) {
    const p = _sendWebhookWithRetry(data);
    pending.add(p);
    // finally entkoppeln, damit ein Reject hier nicht unhandled wird.
    p.finally(() => pending.delete(p)).catch(() => {});
    return p;
}

async function _sendWebhookWithRetry(data) {
    const maxRetries = constants.WEBHOOK_MAX_RETRIES;
    const baseDelay = constants.WEBHOOK_RETRY_DELAY_MS;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        let result;
        try {
            result = await sendWebhook(data);
        } catch (error) {
            // sendWebhook sollte nie werfen, aber zur Sicherheit als
            // transienten Fehler behandeln.
            logger.warn({
                attempt,
                error: error.message,
                messageId: data.messageId
            }, 'Unexpected webhook exception');
            result = { success: false, status: 0, retryable: true };
        }

        if (result.success) {
            if (attempt > 1) {
                logger.info({ attempt, messageId: data.messageId }, 'Webhook succeeded after retry');
            }
            return true;
        }

        // Nicht-retrybarer Fehler (z.B. 401/403/400): sofort aufgeben.
        if (!result.retryable) {
            logger.error({
                status: result.status,
                messageId: data.messageId,
                phone: data.phone
            }, 'Webhook failed with non-retryable status - not retrying');
            writeToDeadLetterQueue(data, `non-retryable-status-${result.status}`);
            return false;
        }

        // Retrybar, aber noch Versuche übrig?
        if (attempt < maxRetries) {
            const delay = baseDelay * attempt; // linearer Backoff: 1s, 2s, 3s …
            logger.warn({
                attempt,
                status: result.status,
                nextAttemptIn: `${delay}ms`,
                messageId: data.messageId
            }, 'Webhook failed, scheduling retry');
            await sleep(delay);
            continue;
        }

        // Versuche erschöpft.
        logger.error({
            messageId: data.messageId,
            phone: data.phone,
            attempts: attempt
        }, 'Webhook failed after max retries');
        writeToDeadLetterQueue(data, 'max-retries-exhausted');
        return false;
    }

    return false;
}

/**
 * Await in-flight webhook deliveries before shutdown (bounded by timeout).
 *
 * @param {number} timeoutMs Max time to wait for pending deliveries
 * @returns {Promise<void>}
 */
async function drainPending(timeoutMs = 5000) {
    if (pending.size === 0) return;

    logger.info({ count: pending.size, timeoutMs }, 'Draining pending webhooks before shutdown');
    const timeout = new Promise(resolve => setTimeout(resolve, timeoutMs));
    await Promise.race([
        Promise.allSettled([...pending]),
        timeout
    ]);
}

/**
 * Sleep helper function
 * @param {number} ms Milliseconds to sleep
 */
function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Check if webhook is configured
 * @returns {boolean} True if webhook URL is set
 */
function isWebhookConfigured() {
    return !!process.env.WEBHOOK_URL;
}

module.exports = {
    sendWebhook,
    sendWebhookWithRetry,
    drainPending,
    isWebhookConfigured
};
