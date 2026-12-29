<?php
/**
 * WhatsApp Integration Plugin Main Class
 *
 * Hauptklasse des WhatsApp-Plugins für osTicket.
 * Verwaltet den Plugin-Lifecycle und registriert Event-Hooks
 * für die bidirektionale Kommunikation zwischen osTicket und WhatsApp.
 *
 * @package WhatsAppPlugin
 * @version 1.0.0
 */

require_once __DIR__ . '/config.php';
require_once __DIR__ . '/class.WhatsAppApi.php';
require_once __DIR__ . '/class.WhatsAppMapping.php';
require_once __DIR__ . '/class.WhatsAppConstants.php';
require_once __DIR__ . '/class.WhatsAppUtils.php';
require_once __DIR__ . '/class.WhatsAppPhoneLink.php';

class WhatsAppPlugin extends Plugin
{
    /**
     * Konfigurationsklasse für das Plugin
     *
     * @var string
     */
    var $config_class = 'WhatsAppPluginConfig';

    /** Bei neuen Tabellen erhöhen */
    const SCHEMA_VERSION = '1.5.0';

    /**
     * Gecachte Plugin-Konfiguration
     *
     * osTicket löscht den internen Config-Cache nach dem Bootstrap
     * (siehe class.plugin.php Zeile 206: $p->config = null).
     * Wir cachen die Config hier, um sie in Signal-Hooks verwenden zu können.
     *
     * @var PluginConfig|null
     */
    private $_cachedConfig = null;

    /**
     * Plugin Bootstrap
     *
     * Wird beim Laden des Plugins aufgerufen. Registriert alle
     * notwendigen Event-Hooks für die WhatsApp-Integration.
     *
     * Registrierte Hooks:
     * - threadentry.created: Agent-Antworten an WhatsApp senden
     * - ticket.closed: Schließungsbenachrichtigung senden
     * - model.updated: Status-Änderungen überwachen
     * - ticket.deleted: Mappings bereinigen bei Ticket-Löschung
     * - model.deleted: Fallback für Ticket-Löschung
     * - cron: WhatsApp-Daten gelöschter Tickets entfernen
     * - ticket.view.more, ajax.scp: Dialog "WhatsApp-Nummer zuordnen" im Ticket
     * - api: Webhook-Adresse /api/http.php/whatsapp-webhook anmelden
     *
     * @return void
     */
    function bootstrap()
    {
        // Config HIER cachen, bevor osTicket den internen Cache löscht!
        // osTicket führt nach bootstrap() "$p->config = null" aus (class.plugin.php Zeile 206)
        $this->_cachedConfig = $this->getConfig();

        // Nach einem Update fehlende Tabellen anlegen (enable() läuft nur beim Installieren)
        if ($this->_cachedConfig->get('schema_version') !== self::SCHEMA_VERSION) {
            $this->createTables();
            $this->_cachedConfig->set('schema_version', self::SCHEMA_VERSION);
        }

        // Hook: Wenn ein Agent auf ein Ticket antwortet
        Signal::connect('threadentry.created', [$this, 'onThreadEntryCreated']);

        // Hook: Wenn ein Ticket geschlossen wird
        Signal::connect('ticket.closed', [$this, 'onTicketClosed']);

        // Hook: Wenn sich der Ticket-Status ändert
        Signal::connect('model.updated', [$this, 'onModelUpdated']);

        // Hook: Wenn ein Ticket gelöscht wird
        Signal::connect('ticket.deleted', [$this, 'onTicketDeleted']);
        Signal::connect('model.deleted', [$this, 'onModelDeleted']);

        // Hook: Aufräumen zusammen mit dem osTicket-Cron
        Signal::connect('cron', function () {
            WhatsAppMapping::deleteOrphaned();
        });

        // Hooks: Dialog "WhatsApp-Nummer zuordnen"
        Signal::connect('ticket.view.more', [$this, 'onTicketMenu'], 'Ticket');
        Signal::connect('ajax.scp', function ($dispatcher) {
            require_once __DIR__ . '/class.WhatsAppPhoneLinkAjax.php';
            $dispatcher->append(url('^/whatsapp/phone-link/', patterns('WhatsAppPhoneLinkAjax',
                url_get('^(?P<id>\d+)$', 'show'),
                url_post('^(?P<id>\d+)$', 'save')
            )));
        });

        // Hook: Eigene Adresse in der osTicket-API
        $instance = $this->_cachedConfig->getInstance();
        Signal::connect('api', function ($dispatcher) use ($instance) {
            $dispatcher->append(url_post('^/whatsapp-webhook$', [$this, 'onWebhook'], [[
                'plugin_id' => $instance->getPluginId(),
                'instance_id' => $instance->getId(),
            ]]));
        });
    }

    /**
     * Nimmt Nachrichten des WhatsApp-Service über die osTicket-API entgegen
     *
     * @param array $plugin IDs von Plugin und Instanz
     * @return void
     */
    function onWebhook($plugin)
    {
        require_once __DIR__ . '/class.WhatsAppEndpoint.php';
        WhatsAppEndpoint::run($plugin);
    }

    /**
     * Ergänzt das Zahnrad-Menü von WhatsApp-Tickets
     *
     * @param Ticket $ticket Geöffnetes Ticket
     * @return void
     */
    function onTicketMenu($ticket)
    {
        require_once __DIR__ . '/class.WhatsAppPhoneLinkAjax.php';
        if (!WhatsAppMapping::findByTicketId($ticket->getId()) || !WhatsAppPhoneLinkAjax::allowed($ticket)) {
            return;
        }
        printf('<li><a class="ticket-action" href="#whatsapp/phone-link/%1$d" data-redirect="tickets.php?id=%1$d">'
            . '<i class="icon-phone"></i> WhatsApp-Nummer zuordnen</a></li>', $ticket->getId());
    }

    /**
     * Gibt die gecachte Plugin-Konfiguration zurück
     *
     * osTicket löscht den internen Config-Cache nach dem Bootstrap
     * (siehe class.plugin.php Zeile 206). Diese Methode gibt die
     * in bootstrap() gecachte Config zurück.
     *
     * @return PluginConfig Plugin-Konfiguration
     */
    private function getCachedConfig()
    {
        return $this->_cachedConfig ?: $this->getConfig();
    }

    /**
     * Verarbeitet neue Thread-Einträge (Agent-Antworten)
     *
     * Wird aufgerufen wenn ein Agent auf ein Ticket antwortet.
     * Prüft ob das Ticket via WhatsApp erstellt wurde und sendet
     * die Antwort an den Kunden.
     *
     * @param ThreadEntry $entry Der neue Thread-Eintrag
     * @param array $data Zusätzliche Daten (optional)
     * @return void
     */
    function onThreadEntryCreated($entry, $data = [])
    {
        $config = $this->getCachedConfig();
        if (!$config->get('notify_on_reply')) {
            return;
        }

        // Nur Agent-Antworten verarbeiten (Typ 'R' = Response)
        if ($entry->getType() !== 'R') {
            return;
        }

        // Ticket laden - verschiedene Methoden für osTicket-Kompatibilität
        $ticket = null;
        if (method_exists($entry, 'getTicket')) {
            $ticket = $entry->getTicket();
        } elseif (method_exists($entry, 'getThread')) {
            $thread = $entry->getThread();
            if ($thread && method_exists($thread, 'getObject')) {
                $ticket = $thread->getObject();
            }
        }

        if (!$ticket || !($ticket instanceof Ticket)) {
            return;
        }

        // Prüfen ob dieses Ticket via WhatsApp erstellt wurde
        $mapping = WhatsAppMapping::findByTicketId($ticket->getId());
        if (!$mapping) {
            return; // Kein WhatsApp-Ticket
        }

        // Antwort formatieren
        $body = $entry->getBody();
        if (is_object($body) && method_exists($body, 'getClean')) {
            $body = $body->getClean();
        }

        // HTML bereinigen und formatieren
        $message = $this->formatReplyMessage($body, $ticket, $entry);

        // Via WhatsApp senden
        $api = WhatsAppApi::fromConfig($config);
        $result = $api->sendMessage($mapping['phone'], $message);

        if ($result['success']) {
            // Ausgehende Nachricht protokollieren. Status 'agent' markiert die Antwort eines Mitarbeiters:
            // Die nächste Nachricht des Kunden gehört in dieses Ticket (siehe WhatsAppMapping::findPendingAgentReply).
            WhatsAppMapping::logMessage($mapping['id'], [
                'message_id' => $result['messageId'] ?? null,
                'direction' => 'out',
                'content' => $message,
                'status' => WhatsAppConstants::MSG_STATUS_AGENT_REPLY,
            ]);

            // Dieses Ticket zum aktiven machen (z. B. nach NEU oder Ticket-Wechsel des Kunden), damit die
            // Rückfrage/das Danke des Kunden hier landet und kein neues Ticket entsteht.
            $active = WhatsAppMapping::findOpenByPhone($mapping['phone']);
            if (!$active || (int) $active['ticket_id'] !== (int) $ticket->getId()) {
                WhatsAppMapping::switchActiveTicket($mapping['phone'], $ticket->getId(), $ticket->getNumber(), $mapping['contact_name'] ?? '');
            }
        } else {
            error_log('WhatsApp Plugin: Failed to send reply - ' . ($result['error'] ?? 'Unknown error'));
        }

        // Anhänge senden (Bilder, Dokumente, etc.)
        $this->sendAttachments($entry, $api, $mapping);
    }

    /**
     * Sendet Anhänge eines Thread-Eintrags via WhatsApp
     *
     * Iteriert über alle nicht-inline Anhänge und sendet sie
     * als separate Medien-Nachrichten.
     *
     * @param ThreadEntry $entry Der Thread-Eintrag mit Anhängen
     * @param WhatsAppApi $api API-Client Instanz
     * @param array $mapping WhatsApp-Mapping
     * @return void
     */
    private function sendAttachments($entry, $api, $mapping)
    {
        if (!method_exists($entry, 'getAttachments')) {
            return;
        }

        $attachments = $entry->getAttachments();
        if (!$attachments) {
            return;
        }

        foreach ($attachments as $attachment) {
            // Inline-Bilder überspringen (sind im HTML-Body eingebettet)
            if ($attachment->inline) {
                continue;
            }

            $file = $attachment->file;
            if (!$file) {
                continue;
            }

            try {
                $fileData = $file->getData();
                if (empty($fileData)) {
                    continue;
                }

                $fileName = method_exists($attachment, 'getFilename')
                    ? $attachment->getFilename()
                    : ($attachment->name ?: $file->getName());

                $result = $api->sendMedia(
                    $mapping['phone'],
                    $fileData,
                    $file->getMimeType(),
                    $fileName
                );

                if ($result['success']) {
                    WhatsAppMapping::logMessage($mapping['id'], [
                        'message_id' => $result['messageId'] ?? null,
                        'direction' => 'out',
                        'content' => '[Anhang: ' . $fileName . ']',
                        'status' => 'sent',
                    ]);
                } else {
                    error_log('WhatsApp Plugin: Failed to send attachment ' . $fileName . ' - ' . ($result['error'] ?? 'Unknown error'));
                }
            } catch (Exception $e) {
                error_log('WhatsApp Plugin: Exception sending attachment - ' . $e->getMessage());
            }
        }
    }

    /**
     * Verarbeitet Ticket-Schließungen
     *
     * Wird aufgerufen wenn ein Ticket geschlossen wird.
     * Sendet eine Benachrichtigung an den Kunden und aktualisiert
     * das Mapping.
     *
     * @param Ticket $ticket Das geschlossene Ticket
     * @return void
     */
    function onTicketClosed($ticket)
    {
        $config = $this->getCachedConfig();
        if (!$config->get('notify_on_close')) {
            return;
        }

        // Prüfen ob dieses Ticket via WhatsApp erstellt wurde
        $mapping = WhatsAppMapping::findByTicketId($ticket->getId());
        if (!$mapping) {
            return;
        }

        // Mapping-Status aktualisieren
        WhatsAppMapping::updateStatus($mapping['id'], 'closed');

        // Schließungsbenachrichtigung senden
        $template = $config->get('closed_ticket_message')
            ?: "Ihr Ticket #{ticket_number} wurde geschlossen.";
        $message = $this->replaceVariables($template, [
            'ticket_number' => $ticket->getNumber(),
            'ticket_subject' => $ticket->getSubject(),
        ]);

        $api = WhatsAppApi::fromConfig($config);
        $api->sendMessage($mapping['phone'], $message);
    }

    /**
     * Verarbeitet Model-Updates (Status-Änderungen)
     *
     * Überwacht Ticket-Status-Änderungen für zusätzliche Logik.
     *
     * @param object $model Das aktualisierte Model
     * @param array $data Änderungsdaten
     * @return void
     */
    function onModelUpdated($model, $data = [])
    {
        // Prüfen ob es ein Ticket ist und der Status geändert wurde
        if (!($model instanceof Ticket)) {
            return;
        }

        if (isset($data['status_id'])) {
            $status = TicketStatus::lookup($data['status_id']);
            // TicketStatus kennt kein isCloseable() – Zustand direkt prüfen
            if ($status && $status->getState() === 'closed') {
                // Ticket wurde geschlossen - wird von onTicketClosed behandelt
            }
        }
    }

    /**
     * Verarbeitet Ticket-Löschungen
     *
     * Wird aufgerufen wenn ein Ticket gelöscht wird.
     * Bereinigt das zugehörige WhatsApp-Mapping.
     *
     * @param Ticket $ticket Das gelöschte Ticket
     * @return void
     */
    function onTicketDeleted($ticket)
    {
        if (!($ticket instanceof Ticket)) {
            return;
        }

        $this->cleanupMappingForTicket($ticket->getId());
    }

    /**
     * Verarbeitet Model-Löschungen (Fallback für Ticket-Löschung)
     *
     * Fallback-Handler falls ticket.deleted nicht ausgelöst wird.
     *
     * @param object $model Das gelöschte Model
     * @return void
     */
    function onModelDeleted($model)
    {
        if ($model instanceof User) {
            WhatsAppPhoneLink::deleteByUserId($model->getId());
            return;
        }

        if (!($model instanceof Ticket)) {
            return;
        }

        $this->cleanupMappingForTicket($model->getId());
    }

    /**
     * Löscht die WhatsApp-Daten eines gelöschten Tickets
     *
     * osTicket entfernt beim Löschen den kompletten Verlauf, das Plugin zieht hier gleich.
     *
     * @param int $ticketId ID des gelöschten Tickets
     * @return void
     */
    private function cleanupMappingForTicket($ticketId)
    {
        if (!$ticketId) {
            return;
        }

        $mapping = WhatsAppMapping::findByTicketId($ticketId);
        if ($mapping) {
            $config = $this->getCachedConfig();

            // Benachrichtigung senden (gleiche Nachricht wie bei Ticket-Schließung)
            if ($config && $config->get('notify_on_close')) {
                $template = $config->get('closed_ticket_message')
                    ?: "Ihr Ticket #{ticket_number} wurde geschlossen.";
                $message = $this->replaceVariables($template, [
                    'ticket_number' => $mapping['ticket_number'],
                    'ticket_subject' => 'WhatsApp Anfrage',
                ]);

                $api = WhatsAppApi::fromConfig($config);
                $api->sendMessage($mapping['phone'], $message);
            }

            WhatsAppMapping::deleteByTicketId($ticketId);
        }
    }

    /**
     * Formatiert eine Agent-Antwort für WhatsApp
     *
     * Konvertiert HTML in Plain-Text und verwendet das konfigurierte Template.
     * Nutzt die zentrale WhatsAppUtils-Klasse für HTML-Konvertierung.
     *
     * @param string $body HTML-Body der Antwort
     * @param Ticket $ticket Das zugehörige Ticket
     * @param ThreadEntry $entry Der Thread-Eintrag
     * @return string Formatierte Nachricht für WhatsApp
     */
    private function formatReplyMessage($body, $ticket, $entry)
    {
        // HTML zu Text konvertieren (zentrale Utility-Funktion)
        $text = WhatsAppUtils::htmlToWhatsAppText($body);

        // Agent-Namen ermitteln
        $poster = $entry->getPoster();
        if (is_object($poster)) {
            $agentName = $poster->getName();
        } else {
            $agentName = $poster ?: 'Support';
        }

        // Template aus Config laden
        $config = $this->getCachedConfig();
        $template = $config->get('agent_reply_format')
            ?: "*Antwort zu Ticket #{ticket_number} - {ticket_subject}*\n\n{message}\n\n_{signature}_";

        // Variablen ersetzen (zentrale Utility-Funktion)
        return WhatsAppUtils::replaceVariables($template, $config, [
            'ticket_number' => $ticket->getNumber(),
            'ticket_subject' => $ticket->getSubject(),
            'message' => $text,
            'agent_name' => $agentName,
        ]);
    }

    /**
     * Ersetzt Variablen in einem Template-String
     *
     * Delegiert an die zentrale WhatsAppUtils-Klasse.
     *
     * @param string $template Template mit {variable} Platzhaltern
     * @param array $contextVars Kontext-spezifische Variablen
     * @return string Template mit ersetzten Variablen
     */
    private function replaceVariables($template, $contextVars = [])
    {
        return WhatsAppUtils::replaceVariables($template, $this->getCachedConfig(), $contextVars);
    }

    /**
     * Plugin-Installation
     *
     * osTicket ruft enable() beim Installieren im Admin-Panel auf.
     * Erstellt die notwendigen Datenbanktabellen.
     *
     * @return bool Erfolgsstatus
     */
    function enable()
    {
        // Datenbanktabellen erstellen
        $this->createTables();
        return parent::enable();
    }

    /**
     * Plugin-Deinstallation
     *
     * Wird bei der Deinstallation des Plugins aufgerufen.
     * Tabellen werden aus Sicherheitsgründen NICHT automatisch gelöscht.
     *
     * @param array $errors Fehler-Array (by reference)
     * @return bool Erfolgsstatus
     */
    function uninstall(&$errors)
    {
        // Tabellen optional entfernen (auskommentiert für Sicherheit)
        // $this->dropTables();
        return parent::uninstall($errors);
    }

    /**
     * Erstellt die Datenbanktabellen
     *
     * Erstellt die Tabellen whatsapp_mapping, whatsapp_messages und whatsapp_phone_link
     * falls diese noch nicht existieren.
     *
     * @return void
     */
    private function createTables()
    {
        $prefix = TABLE_PREFIX;

        // Mapping-Tabelle: Verknüpft Telefonnummern mit Tickets
        $sql = "CREATE TABLE IF NOT EXISTS `{$prefix}whatsapp_mapping` (
            `id` INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
            `phone` VARCHAR(20) NOT NULL,
            `phone_formatted` VARCHAR(25) NOT NULL,
            `contact_name` VARCHAR(255) DEFAULT NULL,
            `ticket_id` INT UNSIGNED NOT NULL,
            `ticket_number` VARCHAR(20) NOT NULL,
            `user_id` INT UNSIGNED DEFAULT NULL,
            `status` ENUM('open', 'closed', 'inactive', 'unlinked') DEFAULT 'open',
            `created` DATETIME NOT NULL,
            `updated` DATETIME NOT NULL,
            INDEX `idx_phone_status` (`phone`, `status`),
            INDEX `idx_ticket` (`ticket_id`)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;";

        db_query($sql);

        // Messages-Tabelle: Protokolliert alle Nachrichten
        $sql = "CREATE TABLE IF NOT EXISTS `{$prefix}whatsapp_messages` (
            `id` INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
            `mapping_id` INT UNSIGNED NOT NULL,
            `message_id` VARCHAR(100) DEFAULT NULL,
            `direction` ENUM('in', 'out') NOT NULL,
            `content` TEXT,
            `status` VARCHAR(20) DEFAULT 'sent',
            `created` DATETIME NOT NULL,
            INDEX `idx_mapping` (`mapping_id`)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;";

        db_query($sql);

        WhatsAppPhoneLink::createTable();
    }

    /**
     * Löscht die Datenbanktabellen
     *
     * ACHTUNG: Löscht alle WhatsApp-Daten unwiderruflich!
     * Nur für vollständige Deinstallation verwenden.
     *
     * @return void
     */
    private function dropTables()
    {
        $prefix = TABLE_PREFIX;
        db_query("DROP TABLE IF EXISTS `{$prefix}whatsapp_messages`");
        db_query("DROP TABLE IF EXISTS `{$prefix}whatsapp_mapping`");
        db_query("DROP TABLE IF EXISTS `{$prefix}whatsapp_phone_link`");
    }
}
