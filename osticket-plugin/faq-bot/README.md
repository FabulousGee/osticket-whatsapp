# WhatsApp-FAQ-Bot für osTicket

Beantwortet WhatsApp-Fragen mit der **wörtlich hinterlegten Antwort** aus der osTicket-Knowledge-Base.
Er arbeitet ohne KI und ohne externe Dienste, in reinem PHP ab 7.4 (benötigt `mbstring` und `pdo_mysql`).

## Dateien

| Datei | Zweck |
|---|---|
| `config.example.php` | Vorlage → nach `config.php` kopieren und anpassen |
| `KbSource.php` | FAQ aus der osTicket-DB (oder JSON) lesen, HTML → WhatsApp-Format, Cache |
| `FaqMatcher.php` | Suche (BM25, CISTEM-Stemmer, Tippfehler, Komposita, Trigramme) → Konfidenz 0..1 |
| `FaqBot.php` | Dialog: `handle($absender, $text)` → Antwort bzw. Übergabe mit Verlauf |
| `test-cli.php` | Fragen in der Konsole testen, Schwellenwerte einstellen |
| `sample-faq.json` | Beispiel-FAQ zum Testen ohne DB (`--json`) |

## Installation (osTicket Plus mit WhatsApp-Plugin)

1. Ordner `faq-bot` nach `htdocs/include/faq-bot/` kopieren (ohne `data/`).
2. `config.example.php` → `config.php` kopieren, `session_salt` setzen, Texte nach Wunsch anpassen.
3. Ordner `apps/support/faqbot-data/` anlegen (außerhalb von htdocs) und für den PHP-Prozess beschreibbar machen.
4. Das WhatsApp-Plugin ab Version 1.2.0 (`osticket-plugin/whatsapp/`) erkennt den Bot unter `include/faq-bot/` automatisch.
5. Ausschalten: in `config.php` `'enabled' => false`. Der Webhook legt dann wie bisher sofort Tickets an.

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
