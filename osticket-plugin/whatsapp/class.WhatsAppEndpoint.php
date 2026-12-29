<?php
/**
 * WhatsApp Webhook Endpunkt
 *
 * Nimmt die Anfragen des WhatsApp-Service entgegen. Zwei Wege führen hierher:
 * - /api/http.php/whatsapp-webhook  (vom Plugin angemeldet, keine Datei zu kopieren)
 * - /api/whatsapp-webhook.php       (kopierte Datei, manuelle Installation)
 *
 * @package WhatsAppPlugin
 */

require_once __DIR__ . '/class.WhatsAppPlugin.php';
require_once __DIR__ . '/class.WhatsAppWebhook.php';

class WhatsAppEndpoint
{
    /**
     * Verarbeitet die aktuelle HTTP-Anfrage und beendet das Skript
     *
     * @param array $plugin Array mit plugin_id und instance_id
     * @param bool $requireSecret true = ohne hinterlegtes Webhook Secret ablehnen
     * @return void
     */
    public static function run($plugin, $requireSecret)
    {
        if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
            self::respond(405, ['error' => 'Method not allowed']);
        }

        $config = self::loadConfig($plugin);

        $provided = $_SERVER['HTTP_X_WEBHOOK_SECRET'] ?? '';
        $expected = (string) $config->get('webhook_secret');
        if ($expected === '' && $requireSecret) {
            self::respond(403, ['error' => 'Webhook secret not configured']);
        }
        if ($expected !== '' && !hash_equals($expected, $provided)) {
            self::respond(401, ['error' => 'Invalid webhook secret']);
        }

        $payload = json_decode(file_get_contents('php://input'), true);
        if (!is_array($payload)) {
            self::respond(400, ['error' => 'Invalid JSON']);
        }

        try {
            $handler = new WhatsAppWebhook($config);
            $result = $handler->handle($payload);
        } catch (Throwable $e) {
            error_log('WhatsApp Webhook Error: ' . $e->getMessage());
            self::respond(500, ['error' => 'Internal error']);
        }
        self::respond($result['success'] ? 200 : 400, $result);
    }

    /**
     * Liest die Konfiguration der Instanz direkt aus der Datenbank (Rohwerte)
     *
     * @param array $plugin Array mit plugin_id und instance_id
     * @return object Objekt mit get($key)
     */
    private static function loadConfig($plugin)
    {
        $namespace = sprintf('plugin.%d.instance.%d', $plugin['plugin_id'], $plugin['instance_id']);
        $values = [];
        $res = db_query('SELECT `key`, value FROM ' . CONFIG_TABLE . ' WHERE namespace = ' . db_input($namespace));
        while ($row = db_fetch_array($res)) {
            $values[$row['key']] = $row['value'];
        }

        return new class($values) {
            private $values;

            public function __construct($values)
            {
                $this->values = $values;
            }

            public function get($key)
            {
                return $this->values[$key] ?? null;
            }
        };
    }

    private static function respond($status, $data)
    {
        http_response_code($status);
        header('Content-Type: application/json');
        echo json_encode($data);
        exit;
    }
}
