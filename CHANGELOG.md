# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.5.0] - 2026-12-30

Sicherheits-Update. Plugin und Service gemeinsam aktualisieren, siehe „Update auf 1.5.0“ in der README.

### Sicherheit
- **Rufnummer im Kundenprofil gilt nicht mehr als Nachweis:** Eine WhatsApp-Nummer wird erst mit einem Kundenprofil
  verbunden, wenn ein Mitarbeiter sie einmalig freigibt (Zahnrad-Menü im Ticket, *WhatsApp-Nummer zuordnen*). Vorher
  konnte jemand mit einer fremden Nummer im eigenen Profil deren WhatsApp-Tickets übernehmen.
- **Rufnummern werden nicht mehr umgedeutet:** Eine US-Nummer wie `1 571 …` wurde als deutsche Mobilnummer gelesen und
  bekam Zugriff auf deren Tickets.
- **Webhook Secret ist immer Pflicht**, auch bei der kopierten `api/whatsapp-webhook.php`.
- **API-Key ist Pflicht** für alle Endpunkte des Service außer `/health` und `/repair`. CORS ist entfernt.
- **Abhängigkeiten aktualisiert:** Baileys 7.3.1 schließt GHSA-qvv5-jq5g-4cgg (gefälschte Nachrichten mit beliebigem
  Absender), dazu Nodemailer 11 und alle weiteren Pakete mit bekannten Lücken.

### Added
- Whitelist und Blacklist für Dateiendungen von Anhängen, standardmäßig ist alles erlaubt.
- Service: Dateien empfangen und senden (`/send-media`), Alarm-Mails bei Verbindungsausfall, neu verbinden per
  Einmal-Link (`/repair`), IP-Allowlist, Logdateien mit Rotation, Zwischenspeicher für nicht zustellbare Nachrichten.

### Changed
- Wird ein Ticket gelöscht, werden auch dessen WhatsApp-Nachrichten und die Zuordnung gelöscht (bisher nur geschlossen).
  Reste zu früher gelöschten Tickets entfernt der osTicket-Cron.
- Node.js ab 20.19.

### Removed
- Endpunkt `/send-secure`, `/send` verlangt jetzt selbst den API-Key.

## [1.4.0] - 2026-12-29

### Added
- Installation als einzelne Datei `osticket-whatsapp.phar` (inkl. FAQ-Bot), gebaut mit `build-phar.php`.
- Webhook-Adresse `/api/http.php/whatsapp-webhook`, die das Plugin selbst anmeldet. Ein Webhook Secret ist dort Pflicht.
  Die kopierte Datei `api/whatsapp-webhook.php` funktioniert weiter.
- Eigene Werte des FAQ-Bots in `include/faqbot.config.local.php`, unabhängig von der Installationsart.

### Changed
- `api/whatsapp-webhook.php` erkennt, ob das Plugin als Ordner oder als `.phar` installiert ist, und verlangt ein
  aktiviertes Plugin (sonst 503).

### Fixed
- Die Datenbank-Tabellen werden jetzt bei der Installation im Admin-Panel tatsächlich angelegt (osTicket ab 1.17).
- Möglicher Abbruch von osTicket beim Start, wenn die Hilfethemen für die Plugin-Einstellungen geladen werden.

## [1.3.1] - 2026-12-21

### Geändert
- **Antwort auf Agent-Nachricht:** Nach einer per WhatsApp zugestellten Agent-Antwort landet die nächste Nachricht
  des Kunden in diesem Ticket – auch wenn er vorher `NEU` gesendet oder auf ein anderes Ticket gewechselt hatte.
  Wurde das Ticket mit der Antwort geschlossen, öffnet eine Rückfrage es wieder (wie bei einer E-Mail-Antwort,
  sofern Status/Abteilung/Thema das erlauben); ein reines „Danke“ wird nur protokolliert, das Ticket bleibt zu.
  Kommandos haben weiter Vorrang. Neue Einstellung „Antwort auf Agent-Nachricht (Tage)“, Standard 7, 0 = aus.
- **Signalwörter** werden ohne Satzzeichen und Emojis verglichen („Danke!“, „Vielen Dank 👍“) und mit Umlauten
  korrekt klein geschrieben.

## [1.3.0] - 2026-12-21

### Changed
- FAQ-Bot ist jetzt Teil des Plugins (`whatsapp/faqbot/`) und wird in den Plugin-Einstellungen ein- und ausgeschaltet
  (Abschnitt *FAQ-Bot*: aktiv, FAQ-Link, Synonyme, Ticket nach Fehltreffern). Eigene Texte/Schwellen in
  `faqbot/config.local.php`; Sitzungsschlüssel aus osTickets `SECRET_SALT`. Die frühere getrennte Installation
  `include/faq-bot/` wird für den Übergang noch gelesen (siehe faqbot/README.md).
- HTML → WhatsApp-Formatierung beim Anzeigen von Tickets unabhängig vom FAQ-Bot.

### Fixed
- osTicket 1.18: `TicketStatus::isCloseable()` existiert nicht – Statusprüfung über `getState()`.
- Geprüft gegen osTicket 1.18.5 (genutzte Schnittstellen, PHP 8.2+ ohne dynamische Eigenschaften, PHP 8.5).

## [1.2.1] - 2026-12-21

Abgleich mit dem produktiven Stand (bis dahin nur auf dem Server weiterentwickelt).

### Added
- **FAQ-Bot** (damals `osticket-plugin/faq-bot/`): beantwortet WhatsApp-Fragen mit der wörtlich hinterlegten Antwort aus der
  osTicket-Knowledge-Base (ohne KI, reines PHP; BM25, deutscher Stemmer, Tippfehler-Toleranz). Erst wenn der Bot
  nicht helfen kann (*0*, „hilft nicht“, Datei gesendet …), wird ein Ticket mit dem kompletten Verlauf angelegt.
  Optional: ohne `include/faq-bot/` arbeitet der Webhook wie bisher.
- Steuerwort **ANZEIGEN [#Nr]**: Status und die letzten 5 Nachrichten eines Tickets (ohne interne Notizen).
- Steuerwort **NEU** löst die Zuordnung zum offenen Ticket (Status `unlinked`), ohne es zu schließen.
- Medien (Bild, Dokument, Audio, Video, Kontakt) werden als Anhang ans Ticket angefügt.
- Einstellungen `append_timestamp` / `timestamp_format`: Zeitstempel unter ausgehenden Nachrichten (Anti-Spam).

### Fixed
- Zeitstempel in osTickets Standard-Zeitzone statt UTC (osTicket setzt PHP fest auf UTC).
- Nachricht `0` wurde als leer verworfen (`empty("0")`), der Bot bekam sie nie.
- Steuerwörter nur noch als ganzes Wort in kurzen Nachrichten (max. 3 Wörter).

### Upgrade
- Bestehende Installationen vor 1.2.1: Migration für den Status `unlinked` am Ende von `install.sql` einmalig ausführen.

## [1.2.0]
- **Code-Qualitaet:** Umfassendes Refactoring fuer bessere Wartbarkeit
- **Signatur-Feld:** Neue konfigurierbare Signatur (`{signature}` Variable)
- **Zentrale Utilities:** Neue `WhatsAppUtils` Klasse fuer gemeinsam genutzte Funktionen
- **Konstanten:** Neue `WhatsAppConstants` Klasse (PHP) und `constants.js` (Node.js)
- **Security Fixes:**
  - SQL Injection Prevention in User-ID-Listen
  - API Key jetzt obligatorisch fuer `/send-secure` (blockiert wenn nicht konfiguriert)
- **Webhook Retry:** Automatische Wiederholungsversuche bei Webhook-Fehlern (bis zu 3x)
- **Validation Middleware:** Zentrale Input-Validierung fuer alle API-Endpoints
- **Vereinfachte Config:** Sektionen "Kunden-Befehle", "Medien-Einstellungen" und "Erweiterte Templates" zusammengefasst
- **Code-Duplikation entfernt:** `replaceVariables()` und `htmlToWhatsAppText()` jetzt zentral

## [1.1.0]
- **Signalwoerter:** Konfigurierbares Signal-Woerter-System (ersetzt hardcodierte Liste)
- **Signalwoerter schliessen nicht:** "Danke", "Erledigt" etc. schliessen das Ticket nicht mehr, sondern werden ignoriert
- **Steuerwort-Validierung:** Ungueltige Formate (z.B. `WECHSEL 'ABC-123`) werden erkannt und gemeldet
- **Nachricht-Bestaetigung:** Optionale Bestaetigung wenn Kunde Nachricht zu bestehendem Ticket sendet
- **Alle Variablen verfuegbar:** Alle Template-Variablen in allen Templates verwendbar
- **Konfigurierbares Agent-Format:** Agent-Antwort-Format jetzt konfigurierbar
- **Neue Templates:** Steuerwort-Fehler, Ticket nicht gefunden, bereits geschlossen, Schliessen fehlgeschlagen
- **Entfernt:** Redundante "Plugin aktiviert" Checkbox (osTicket verwaltet dies selbst)

## [1.0.0] - 2025-02-05