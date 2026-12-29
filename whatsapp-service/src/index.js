/**
 * WhatsApp-osTicket Bridge Service
 * Main entry point
 */

require('dotenv').config();

const { logger, closeStreams, LOG_DIR } = require('./logger');
const alerter = require('./alerter');
const { connectWhatsApp } = require('./whatsapp');
const { drainPending } = require('./webhook');
const { startServer } = require('./api');

async function main() {
    console.log('========================================');
    console.log('  WhatsApp-osTicket Bridge Service');
    console.log('========================================');
    console.log(`Log-Verzeichnis: ${LOG_DIR}\n`);

    // Check required environment
    if (!process.env.WEBHOOK_URL) {
        logger.warn('WEBHOOK_URL not set - incoming messages will not be forwarded');
    }
    if (!process.env.API_KEY) {
        logger.error('API_KEY ist nicht gesetzt - alle API-Anfragen werden abgelehnt (siehe .env.example)');
    }

    try {
        // Email-Alerter konfigurieren (falls ALERT_TO + ALERT_SMTP_HOST gesetzt)
        alerter.initialize();

        // Start REST API server
        startServer();

        // Connect to WhatsApp
        console.log('Connecting to WhatsApp...');
        console.log('Scan the QR code with your WhatsApp app\n');

        await connectWhatsApp();

    } catch (error) {
        logger.error({ error: error.message, stack: error.stack }, 'Failed to start service');
        alerter.close();
        closeStreams();
        process.exit(1);
    }
}

async function shutdown(signal) {
    logger.info({ signal }, 'Shutting down...');
    // In-flight Webhooks noch zustellen, bevor die Streams geschlossen werden.
    await drainPending(5000).catch(() => {});
    alerter.close();
    closeStreams();
    process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

// Start the service
main();
