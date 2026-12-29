<?php
/**
 * WhatsApp Plugin Utilities
 *
 * Zentrale Utility-Klasse für das WhatsApp-Plugin.
 * Enthält gemeinsam genutzte Funktionen für Plugin, Webhook und API-Client.
 *
 * @package WhatsAppPlugin
 * @version 1.0.0
 */

require_once __DIR__ . '/class.WhatsAppConstants.php';

class WhatsAppUtils
{
    /**
     * Ersetzt Variablen in einem Template-String
     *
     * Alle Variablen sind in allen Templates verfügbar.
     * Nicht gesetzte Variablen werden durch leere Strings ersetzt.
     *
     * @param string $template Template mit {variable} Platzhaltern
     * @param PluginConfig $config Plugin-Konfigurationsobjekt
     * @param array $contextVars Kontext-spezifische Variablen
     * @return string Template mit ersetzten Variablen
     */
    public static function replaceVariables($template, $config, $contextVars = [])
    {
        // ALLE verfügbaren Variablen zusammenstellen
        $vars = [
            // Keywords und Signatur aus Config
            'close_keyword' => $config->get('close_keyword') ?: WhatsAppConstants::DEFAULT_CLOSE_KEYWORD,
            'switch_keyword' => $config->get('switch_keyword') ?: WhatsAppConstants::DEFAULT_SWITCH_KEYWORD,
            'new_keyword' => $config->get('new_keyword') ?: WhatsAppConstants::DEFAULT_NEW_KEYWORD,
            'list_keyword' => $config->get('list_keyword') ?: WhatsAppConstants::DEFAULT_LIST_KEYWORD,
            'support_email' => $config->get('support_email') ?: WhatsAppConstants::DEFAULT_SUPPORT_EMAIL,
            'signature' => $config->get('signature') ?: WhatsAppConstants::DEFAULT_SIGNATURE,

            // Kontext-spezifische Variablen (Defaults)
            'ticket_number' => '',
            'ticket_subject' => '',
            'name' => '',
            'message' => '',
            'agent_name' => '',
            'ticket_list' => '',
            'count' => '',
            'email_link' => '',
            'keyword' => '',
            'expected_format' => '',
        ];

        // Kontext-Variablen überschreiben die Defaults
        $vars = array_merge($vars, $contextVars);

        // Alle Variablen ersetzen
        foreach ($vars as $key => $value) {
            $template = str_replace('{' . $key . '}', $value, $template);
        }

        return $template;
    }

    /**
     * Konvertiert HTML zu WhatsApp-kompatiblem Text
     *
     * Wandelt HTML-Tags in entsprechende Textformatierungen um.
     * Berücksichtigt osTicket-spezifische HTML-Strukturen.
     *
     * @param string $html HTML-String
     * @return string Bereinigter Text für WhatsApp
     */
    public static function htmlToWhatsAppText($html)
    {
        // 1. Paragraph-Ende (</p>) durch doppelte Zeilenumbrüche ersetzen
        $text = preg_replace('/<\/p>\s*/i', "\n\n", $html);

        // 2. Paragraph-Anfang (<p>) entfernen
        $text = preg_replace('/<p[^>]*>/i', '', $text);

        // 3. <br>-Tags (alle Varianten) in Zeilenumbrüche umwandeln
        $text = preg_replace('/<br\s*\/?>/i', "\n", $text);

        // 4. <div>-Tags als Zeilenumbrüche behandeln
        $text = preg_replace('/<\/div>\s*/i', "\n", $text);
        $text = preg_replace('/<div[^>]*>/i', '', $text);

        // 5. Restliche HTML-Tags entfernen
        $text = strip_tags($text);

        // 6. HTML-Entities dekodieren
        $text = html_entity_decode($text, ENT_QUOTES, 'UTF-8');

        // 7. Non-breaking spaces durch normale Leerzeichen ersetzen
        $text = str_replace("\xc2\xa0", ' ', $text);

        // 8. Mehrfache Zeilenumbrüche reduzieren (max. 2)
        $text = preg_replace("/\n{3,}/", "\n\n", $text);

        // 9. Whitespace trimmen
        return trim($text);
    }

    /**
     * Prüft, ob eine Nummer aus dem Kundenprofil die gegebene WhatsApp-Nummer meint
     *
     * WhatsApp liefert Nummern immer mit Ländervorwahl, sie werden nicht umgedeutet.
     * Nur die frei geschriebene Profilnummer wird gelesen: "+49 …", "0049 …",
     * "0157 …" und "157 …" (deutsche Mobilnummer ohne führende 0).
     *
     * @param string $profile Nummer aus dem Kundenprofil
     * @param string $phone WhatsApp-Nummer
     * @return bool
     */
    public static function profilePhoneMatches($profile, $phone)
    {
        $profile = trim((string) $profile);
        $digits = preg_replace('/\D/', '', $profile);
        $phone = preg_replace('/\D/', '', (string) $phone);
        if (strlen($digits) < WhatsAppConstants::MIN_PHONE_LENGTH || $phone === '') {
            return false;
        }

        $cc = WhatsAppConstants::GERMAN_COUNTRY_CODE;
        $international = $profile[0] === '+';
        if (!$international && strpos($digits, '00') === 0) {
            $digits = substr($digits, 2);
            $international = true;
        }

        $readings = [$digits];
        if (!$international) {
            if ($digits[0] === '0') {
                $readings = [$cc . substr($digits, 1)];
            } elseif (preg_match('/^1[5-7]\d{8,9}$/', $digits)) {
                $readings[] = $cc . $digits;
            }
        }
        // "+49 (0) 157 …"
        if (strpos($digits, $cc . '0') === 0) {
            $readings[] = $cc . substr($digits, strlen($cc) + 1);
        }

        return in_array($phone, $readings, true);
    }

    /**
     * Mögliche Schreibweisen einer WhatsApp-Nummer in Kundenprofilen (nur Ziffern)
     *
     * Dient nur zur Vorauswahl per SQL, entscheidend ist profilePhoneMatches().
     *
     * @param string $phone WhatsApp-Nummer
     * @return array
     */
    private static function phoneMatchVariants($phone)
    {
        $digits = preg_replace('/\D/', '', (string) $phone);
        if ($digits === '') {
            return [];
        }

        $variants = [$digits, '00' . $digits];
        $cc = WhatsAppConstants::GERMAN_COUNTRY_CODE;
        if (strpos($digits, $cc) === 0 && strlen($digits) > strlen($cc)) {
            $national = substr($digits, strlen($cc));
            array_push($variants, $national, '0' . $national, $cc . '0' . $national, '00' . $cc . '0' . $national);
        }
        return $variants;
    }

    /**
     * Ist das die Adresse eines automatisch angelegten WhatsApp-Benutzers?
     *
     * @param string $email
     * @return bool
     */
    public static function isGeneratedEmail($email)
    {
        return (bool) preg_match('/^' . preg_quote(WhatsAppConstants::EMAIL_PREFIX, '/') . '\d+@'
            . preg_quote(WhatsAppConstants::EMAIL_DOMAIN, '/') . '$/iD', (string) $email);
    }

    /**
     * Darf diese Datei laut Plugin-Einstellungen ins Ticket?
     *
     * Beide Listen leer = alles erlaubt. Gesperrte Endungen haben Vorrang.
     *
     * @param string $filename Dateiname
     * @param PluginConfig $config Plugin-Konfiguration
     * @return bool
     */
    public static function isAttachmentAllowed($filename, $config)
    {
        $extension = strtolower(pathinfo(rtrim((string) $filename, " .\t\r\n\0"), PATHINFO_EXTENSION));
        $list = function ($key) use ($config) {
            $items = preg_split('/[\s,;]+/', strtolower((string) $config->get($key)), -1, PREG_SPLIT_NO_EMPTY);
            return array_filter(array_map(function ($item) {
                return ltrim($item, '*.');
            }, $items), 'strlen');
        };

        if (in_array($extension, $list('attachment_blacklist'), true)) {
            return false;
        }
        $allowed = $list('attachment_whitelist');
        return !$allowed || in_array($extension, $allowed, true);
    }

    /**
     * Baut eine SQL-Bedingung für einen exakten Telefonnummer-Vergleich
     *
     * Entfernt im Spaltenwert die üblichen Trennzeichen und vergleicht ihn
     * per `IN (...)` exakt gegen die Varianten der gesuchten Nummer.
     * Ersetzt das frühere `LIKE '%digits%'`, das per Sub-String fremde
     * Kunden treffen konnte.
     *
     * @param string $columnExpr Spalten-Ausdruck (z.B. 'c.phone') – KEIN User-Input
     * @param string $phone Gesuchte Telefonnummer
     * @return string SQL-Boolean-Ausdruck ('0' wenn keine Varianten existieren)
     */
    public static function phoneMatchSql($columnExpr, $phone)
    {
        $variants = self::phoneMatchVariants($phone);

        if (empty($variants)) {
            return '0'; // matcht nie
        }

        // Trennzeichen aus dem gespeicherten Wert entfernen (MySQL 5.7-kompatibel,
        // daher verschachteltes REPLACE statt REGEXP_REPLACE).
        $stripped = $columnExpr;
        foreach (['+', ' ', '-', '(', ')', '.', '/'] as $ch) {
            $stripped = "REPLACE({$stripped}, '" . $ch . "', '')";
        }

        $inList = implode(', ', array_map('db_input', $variants));

        return "{$stripped} IN ({$inList})";
    }

    /**
     * Validiert eine Telefonnummer
     *
     * @param string $phone Telefonnummer
     * @return bool True wenn gültig
     */
    public static function isValidPhone($phone)
    {
        $cleaned = preg_replace('/\D/', '', $phone);
        $length = strlen($cleaned);

        return $length >= WhatsAppConstants::MIN_PHONE_LENGTH
            && $length <= WhatsAppConstants::MAX_PHONE_LENGTH;
    }

    /**
     * Sanitized einen Namen für die Verwendung in osTicket
     *
     * Entfernt ungültige Zeichen und begrenzt die Länge.
     *
     * @param string $name Eingabename
     * @param int $maxLength Maximale Länge (default: 64)
     * @return string Bereinigter Name
     */
    public static function sanitizeName($name, $maxLength = 64)
    {
        // Whitespace normalisieren
        $name = preg_replace('/\s+/', ' ', trim($name));

        // Nur alphanumerische Zeichen, Leerzeichen und einfache Sonderzeichen
        $name = preg_replace('/[^\p{L}\p{N}\s\-_.@]/u', '', $name);

        // Länge begrenzen
        if (strlen($name) > $maxLength) {
            $name = substr($name, 0, $maxLength);
        }

        // Fallback wenn leer
        return $name ?: 'WhatsApp User';
    }

    /**
     * Erstellt einen Email-Link für Datei-Uploads
     *
     * @param string $supportEmail Support-Email-Adresse
     * @param string $ticketNumber Ticketnummer
     * @return string mailto-Link
     */
    public static function createEmailLink($supportEmail, $ticketNumber)
    {
        $subject = urlencode("Zu Ticket #{$ticketNumber}");
        return "mailto:{$supportEmail}?subject={$subject}";
    }

    /**
     * Führt eine sichere Datenbankabfrage aus
     *
     * @param string $sql SQL-Statement
     * @param string $errorMessage Fehlermeldung für Log
     * @return resource|false Datenbankresult oder false bei Fehler
     * @throws Exception Bei Datenbankfehler
     */
    public static function executeQuery($sql, $errorMessage = 'Database query failed')
    {
        $result = db_query($sql);

        if (!$result) {
            error_log("WhatsApp Plugin: {$errorMessage} - SQL: " . substr($sql, 0, 500));
            throw new Exception($errorMessage);
        }

        return $result;
    }

    /**
     * Konvertiert ein Array von IDs in einen sicheren SQL-String
     *
     * @param array $ids Array von IDs
     * @return string Komma-separierter String von Integers
     */
    public static function idsToSqlList(array $ids)
    {
        // Sicherstellen dass alle Werte Integers sind (SQL Injection Prevention)
        return implode(',', array_map('intval', $ids));
    }
}
