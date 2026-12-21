# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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

## [1.2.0] - 2026-12-21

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
- Bestehende Installationen: Migration für den Status `unlinked` am Ende von `install.sql` einmalig ausführen.

## [1.0.0] - 2025-02-05