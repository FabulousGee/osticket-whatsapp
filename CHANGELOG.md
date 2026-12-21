# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.2.0] - 2026-12-21

### Added
- **FAQ-Bot** (`osticket-plugin/faq-bot/`): beantwortet WhatsApp-Fragen mit der wörtlich hinterlegten Antwort aus der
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