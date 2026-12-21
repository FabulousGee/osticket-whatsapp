<?php
// Standardwerte des FAQ-Bots. NICHT hier ändern: eigene Werte in config.local.php
// (gleicher Aufbau, nur die geänderten Schlüssel; wird bei Updates nicht überschrieben).
// Ein/Aus, FAQ-Link, Synonyme und automatische Übergabe stellt man in den Plugin-Einstellungen ein.
return [
    // Ein/Aus: Plugin-Einstellung "FAQ-Bot aktiv"
    'enabled' => false,

    // --- Quelle der FAQ ---------------------------------------------------
    // 'osticket' = direkt aus der osTicket-Datenbank lesen
    // 'json'     = aus einer JSON-Datei (zum Testen, siehe sample-faq.json)
    'source' => 'osticket',

    'osticket' => [
        // Im WhatsApp-Webhook nutzt der Bot automatisch die DB-Verbindung von osTicket.
        // Die Zugangsdaten hier braucht nur test-cli.php (Aufruf außerhalb von osTicket).
        'dsn'          => 'mysql:host=127.0.0.1;dbname=ostickets;charset=utf8mb4',
        'user'         => '',
        'password'     => '',
        'table_prefix' => 'ost_',
        // Nur öffentliche FAQ verwenden (interne FAQ nie per WhatsApp herausgeben)
        'only_public'  => true,
        // osTicket Plus: FAQ/Kategorien mit Einschränkung auf Organisationen auslassen
        'exclude_restricted' => true,
        // Nur für test-cli mit eigenem Nur-Lese-Benutzer: View statt ost_config (siehe README), '' = ost_config
        'restrictions_table' => '',
    ],
    'json_file' => __DIR__ . '/sample-faq.json',

    // Wie lange die FAQ zwischengespeichert werden (Sekunden)
    'cache_ttl' => 600,

    // Optional: Link auf den FAQ-Artikel im osTicket-Kundenportal (%d = FAQ-ID), '' = kein Link
    'faq_url' => '',   // z. B. 'https://support.example.de/kb/faq.php?id=%d'

    // --- Arbeitsverzeichnis (Cache, Sitzungen, Protokoll) -----------------
    // Liegt der Bot unter htdocs/include/faq-bot, landen die Daten so AUSSERHALB von htdocs
    // (apps/support/faqbot-data). Das Verzeichnis muss für PHP beschreibbar sein.
    'data_dir' => null,  // null = <osTicket-Verzeichnis>/../faqbot-data (außerhalb von htdocs)

    // --- Trefferschwellen (0..1) ------------------------------------------
    'threshold_answer'  => 0.55,  // ab hier wird direkt geantwortet ...
    'threshold_gap'     => 0.12,  // ... wenn der 2. Treffer mindestens so weit dahinter liegt
    'threshold_suggest' => 0.30,  // ab hier werden Vorschläge angeboten
    'max_suggestions'   => 3,

    // Zufälliger Text: damit werden die Telefonnummern für die Sitzungsdateien gehasht
    'session_salt' => '',  // '' = aus osTickets SECRET_SALT abgeleitet

    // --- Gespräch & Übergabe an Mitarbeiter --------------------------------
    // Nach so vielen Stunden ohne Nachricht beginnt ein neues Gespräch (neuer Verlauf)
    'conversation_timeout_hours' => 24,
    // Höchstens so viele Nachrichten kommen in den Verlauf (ältere fallen weg)
    'transcript_max_messages' => 200,
    // Nach so vielen Fragen ohne Treffer in Folge automatisch ein Ticket anlegen (0 = nie)
    'auto_handover_after_misses' => 0,

    // Synonyme: links das Wort des Nutzers, rechts das Wort, wie es in den FAQ steht
    'synonyms' => [
        'kennwort' => 'passwort',
        'pw'       => 'passwort',
        'pwd'      => 'passwort',
        'einloggen'=> 'anmelden',
        'login'    => 'anmelden',
        'handy'    => 'smartphone',
        'mail'     => 'email',
        'e-mail'   => 'email',
    ],

    // --- Texte ------------------------------------------------------------
    'texts' => [
        // wird an JEDE Bot-Nachricht angehängt – der Ausstieg ist immer sichtbar
        'exit_hint' => "_Nicht das Richtige? Antworten Sie mit *0* – dann geht Ihre Anfrage samt Verlauf an einen Mitarbeiter._",
        'greeting'  => "Hallo! 👋 Ich bin der automatische FAQ-Assistent.\nStellen Sie Ihre Frage einfach in einem Satz.\n\n*themen* – alle Themen anzeigen\n*OFFEN* – Ihre offenen Tickets\n*ANZEIGEN #Nummer* – Inhalt eines Tickets lesen",
        'thanks'    => "Gern geschehen! Bei weiteren Fragen einfach schreiben.",
        'suggest'   => "Ich bin mir nicht ganz sicher. Meinten Sie eines davon?",
        'suggest_hint' => "Antworten Sie mit der Nummer.",
        'no_match'  => "Dazu habe ich leider keine passende Antwort gefunden. 🙁\nVersuchen Sie es mit anderen Worten oder schreiben Sie *themen* für eine Übersicht.",
        'topics'    => "Zu diesen Themen kann ich Auskunft geben:",
        'topic_questions' => "Fragen zum Thema *%s*:",
        'pick_hint' => "Antworten Sie mit der Nummer.",
        // Ausstieg ohne vorherige Frage: erst um eine Beschreibung bitten
        'ask_description' => "Gern verbinde ich Sie mit einem Mitarbeiter. Bitte beschreiben Sie Ihr Anliegen kurz in *einer* Nachricht – ich leite es dann direkt weiter.",
        // nach dem Anlegen des Tickets; {ticket_number} wird ersetzt
        'handover'  => "Ich habe Ihre Anfrage mit unserem bisherigen Gespräch an einen Mitarbeiter übergeben (Ticket *#{ticket_number}*). Sie erhalten die Antwort hier per WhatsApp.\n\nWeitere Nachrichten von Ihnen werden direkt zum Ticket hinzugefügt.",
        'handover_failed' => "Entschuldigung, beim Weiterleiten ist ein Fehler aufgetreten. Bitte versuchen Sie es in ein paar Minuten noch einmal oder schreiben Sie uns eine E-Mail.",
    ],
];
