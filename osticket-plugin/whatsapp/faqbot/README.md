# WhatsApp-FAQ-Bot für osTicket

Beantwortet WhatsApp-Fragen mit der **wörtlich hinterlegten Antwort** aus der osTicket-Knowledge-Base.
Er arbeitet ohne KI und ohne externe Dienste, in reinem PHP ab 7.4 (benötigt `mbstring` und `pdo_mysql`).

## Dateien

| Datei | Zweck |
|---|---|
| `config.defaults.php` | Standardwerte (Texte, Schwellen, Synonyme) – nicht ändern, wird bei Updates ersetzt |
| `include/faqbot.config.local.php` | optional, eigene Werte (gleicher Aufbau, nur geänderte Schlüssel), liegt außerhalb des Plugins und bleibt bei Updates erhalten |
| `config.local.php` | wie oben, nur bei manueller Installation möglich |
| `KbSource.php` | FAQ aus der osTicket-DB (oder JSON) lesen, HTML → WhatsApp-Format, Cache |
| `FaqMatcher.php` | Suche (BM25, CISTEM-Stemmer, Tippfehler, Komposita, Trigramme) → Konfidenz 0..1 |
| `FaqBot.php` | Dialog: `handle($absender, $text)` → Antwort bzw. Übergabe mit Verlauf |
| `test-cli.php` | Fragen in der Konsole testen, Schwellenwerte einstellen |
| `sample-faq.json` | Beispiel-FAQ zum Testen ohne DB (`--json`) |

## Installation

Der Bot ist Teil des WhatsApp-Plugins, eine eigene Installation ist nicht nötig.

- **Automatisch:** `osticket-whatsapp.phar` nach `include/plugins/` legen, der Bot ist darin enthalten.
- **Manuell:** Den Ordner `whatsapp` nach `include/plugins/` kopieren, der Bot liegt darin unter `faqbot/`.

Alle Schritte stehen in der [Hauptanleitung](../../../README.md#installation). Danach den Bot einrichten:

1. In osTicket unter *Admin → Verwalten → Plugins → WhatsApp → Instanz* im Abschnitt **FAQ-Bot** den Haken
   **FAQ-Bot aktiv** setzen. Dort auch: Link zum FAQ-Artikel, Synonyme, Ticket nach Fehltreffern.
2. Arbeitsverzeichnis: `<osTicket>/../faqbot-data` (also außerhalb von htdocs), wird automatisch angelegt –
   der PHP-Prozess muss dort schreiben dürfen.
3. Texte oder Schwellenwerte anpassen: `include/faqbot.config.local.php` im osTicket-Verzeichnis anlegen, z. B.
   `<?php return ['threshold_answer' => 0.6, 'texts' => ['thanks' => 'Gern!']];`
4. Ausschalten: Haken entfernen. Der Webhook legt dann wie bisher sofort Tickets an.

Der Schlüssel für die Sitzungsdateien wird aus osTickets `SECRET_SALT` abgeleitet (oder `session_salt` in `include/faqbot.config.local.php`).

**Umstieg von der früheren getrennten Installation (`include/faq-bot/`):** Solange der Haken *FAQ-Bot aktiv* noch nie
gespeichert wurde, gilt der Schalter `enabled` aus `include/faq-bot/config.php`; deren übrige Werte werden ebenfalls noch
gelesen (unterhalb von `config.local.php`). Nach dem Setzen des Hakens eigene Werte (insbesondere `session_salt`, damit
laufende Bot-Gespräche erhalten bleiben) nach `include/faqbot.config.local.php` übernehmen und `include/faq-bot/` löschen.

Im Webhook nutzt der Bot die DB-Verbindung von osTicket, ein eigener DB-Benutzer ist nicht nötig.
Freigegeben wird nur, was ein anonymer Besucher im Kundenportal sehen darf. Das sind veröffentlichte FAQ in öffentlichen
Kategorien, einschließlich aller übergeordneten Kategorien, und ohne die osTicket-Plus-Einschränkung auf Organisationen.

### Ablauf im Webhook

| Situation | Verhalten |
|---|---|
| Nachricht, **kein** offenes Ticket | Der FAQ-Bot antwortet, es wird kein Ticket angelegt |
| Nutzer steigt aus | Ticket mit **komplettem Gesprächsverlauf**, Betreff = erste Frage; der Nutzer erhält die Ticketnummer |
| Bild/Datei, kein offenes Ticket | sofort Ticket mit Verlauf und Anhang |
| offenes Ticket vorhanden | wie bisher: die Nachricht kommt ins Ticket, der Bot ist still |
| Steuerwörter (SCHLIESSEN, NEU, OFFEN, Ticket-Wechsel #Nr, **ANZEIGEN [#Nr]**) | werden **vor** dem Bot direkt ausgeführt, auch mit „?“, „bitte“ oder in Kleinschreibung |
| Fehler im Bot | Rückfall: wie bisher sofort ein Ticket |

### Ticket-Kommandos (Webhook)

- **ANZEIGEN** zeigt das aktive Ticket. Gibt es keins, das einzige offene Ticket; bei mehreren die Liste.
- **ANZEIGEN #Nr** zeigt ein bestimmtes Ticket (nur eigene Tickets, auch geschlossene).
- Gezeigt werden Status und die letzten 5 Nachrichten von Kunde und Support. **Interne Notizen und ausgeblendete Einträge nie.**
  Die Anzahl lässt sich mit `show_max_entries`, das Wort mit `show_keyword` in der Plugin-Konfiguration ändern.
- Weitere Infos hinzufügen: `Ticket-Wechsel #Nr`, danach geht jede Nachricht in dieses Ticket.
- Korrigiert: Nachrichten wie „Neue App startet nicht“ oder „offene Rechnung …“ wurden bisher als falsch geschriebenes
  Kommando abgewiesen. Ein Steuerwort zählt jetzt nur als ganzes Wort und nur in kurzen Nachrichten (bis 3 Wörter).

### Ausstieg („Exit“) – jede Bot-Nachricht endet mit dem Hinweis auf *0*

- `0`, `mitarbeiter`, `support`, `mensch`
- Unzufriedenheit: „hilft nicht“, „passt nicht“, „falsch“, „verstehst mich nicht“, „meinte ich nicht“, „geht immer noch nicht“,
  „mit einem Mitarbeiter sprechen“, „Ticket erstellen“, „Rückruf“ …
- „nein“ direkt nach einer Antwort oder nach Vorschlägen
- Optional: `auto_handover_after_misses` = automatische Übergabe nach n Fragen ohne Treffer in Folge
- Ausstieg ohne vorherige Frage, z. B. sofort `0`: Der Bot bittet erst um eine kurze Beschreibung und übergibt dann.

## Test mit eigenem DB-Benutzer (optional, nur für test-cli)

```sql
CREATE VIEW ost_faqbot_kbrestrictions AS
  SELECT namespace, `key`, `value` FROM ost_config WHERE namespace = 'kbRestrictions';
CREATE USER 'faqbot_readonly'@'localhost' IDENTIFIED BY '…';
GRANT SELECT ON ostickets.ost_faq                   TO 'faqbot_readonly'@'localhost';
GRANT SELECT ON ostickets.ost_faq_category          TO 'faqbot_readonly'@'localhost';
GRANT SELECT ON ostickets.ost_faqbot_kbrestrictions TO 'faqbot_readonly'@'localhost';
```
Dann in `config.php` `'restrictions_table' => 'ost_faqbot_kbrestrictions'` setzen.

## Testen

```
php test-cli.php --json "passwort vergessen"   # mit Beispiel-FAQ
php test-cli.php --refresh "passwort vergessen"   # mit echter DB, Cache neu laden
php test-cli.php --dump                        # alle FAQ so anzeigen, wie WhatsApp sie bekäme
php test-cli.php                               # Dialogmodus
```
✔ = Treffer über `threshold_answer`, ? = Vorschlag (über `threshold_suggest`).
Nicht beantwortete Fragen stehen ohne Telefonnummer in `data/unanswered.log`.
Daraus ergibt sich, welche FAQ oder Synonyme fehlen.
