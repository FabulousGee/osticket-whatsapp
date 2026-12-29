<?php
/**
 * WhatsApp Webhook Endpoint (manuelle Installation)
 *
 * Kopieren nach: {osticket}/api/whatsapp-webhook.php
 *
 * Bei der Installation als .phar nicht nötig, dort gilt die Adresse
 * /api/http.php/whatsapp-webhook. Die Datei funktioniert mit beiden Varianten.
 */

$mainFile = null;
foreach ([dirname(__DIR__), dirname(__DIR__, 2)] as $root) {
    if (file_exists($root . '/main.inc.php')) {
        $mainFile = $root . '/main.inc.php';
        break;
    }
}
if (!$mainFile) {
    http_response_code(500);
    die(json_encode(['error' => 'osTicket not found - check installation path']));
}
require_once $mainFile;

// Aktive Plugin-Instanz suchen, egal ob als Ordner oder als .phar installiert
$plugin = db_fetch_array(db_query(
    'SELECT p.id AS plugin_id, pi.id AS instance_id, p.install_path, p.isphar
     FROM ' . PLUGIN_TABLE . ' p
     JOIN ' . PLUGIN_INSTANCE_TABLE . " pi ON p.id = pi.plugin_id
     WHERE p.install_path LIKE '%whatsapp%'
     AND p.isactive = 1
     AND pi.flags & 1 = 1
     LIMIT 1"
));
$endpoint = $plugin
    ? ($plugin['isphar'] ? 'phar://' : '') . INCLUDE_DIR . $plugin['install_path'] . '/class.WhatsAppEndpoint.php'
    : '';
if (!$endpoint || !file_exists($endpoint)) {
    http_response_code(503);
    header('Content-Type: application/json');
    die(json_encode(['error' => 'WhatsApp plugin not active']));
}

require_once $endpoint;
WhatsAppEndpoint::run($plugin, false);
