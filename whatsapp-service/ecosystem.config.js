/**
 * PM2 Ecosystem Configuration
 * Use: pm2 start ecosystem.config.js
 */

module.exports = {
    apps: [{
        name: 'whatsapp-osticket',
        script: 'src/index.js',
        instances: 1,
        autorestart: true,
        watch: false,
        max_memory_restart: '500M',
        // Crash-Loop-Schutz: nach 10 Neustarts innerhalb von min_uptime gibt
        // PM2 auf, statt den Prozess endlos neu zu starten (z.B. bei einem
        // dauerhaft werfenden uncaughtException). kill_timeout lässt dem
        // Graceful Shutdown (drainPending) genug Zeit.
        max_restarts: 10,
        min_uptime: 60000,
        restart_delay: 2000,
        kill_timeout: 8000,
        env: {
            NODE_ENV: 'production',
            PORT: 3000,
            HOST: '127.0.0.1'
            // Zu neuer Root-CA der Webhook-Domain (Node-Bundle kennt ihn noch
            // nicht) -> Webhook scheitert mit UNABLE_TO_GET_ISSUER_CERT_LOCALLY.
            // PEM-Datei mit dem ROOT-Zert eintragen und Service neu starten.
            // NODE_EXTRA_CA_CERTS: 'C:\\path\\to\\new-root-ca.pem'
        },
        error_file: 'logs/error.log',
        out_file: 'logs/out.log',
        log_file: 'logs/combined.log',
        time: true
    }]
};
