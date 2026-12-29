# osTicket WhatsApp Integration

Bidirektionale WhatsApp-Integration fuer osTicket. Ermoeglicht es Kunden, Tickets via WhatsApp zu erstellen und Antworten direkt auf WhatsApp zu erhalten. Ein optionaler **FAQ-Bot** beantwortet haeufige Fragen vorab aus der osTicket-Wissensdatenbank.

**Aktuelle Version: 1.4.0** – angepasst an osTicket 1.18.5 und PHP 8.5 (Schnittstellen gegen den Quelltext von 1.18.5 geprueft) (Aenderungen: [CHANGELOG.md](CHANGELOG.md))

## Inhaltsverzeichnis

- [Features](#features)
- [Architektur](#architektur)
- [Voraussetzungen](#voraussetzungen)
- [Installation](#installation)
- [Konfiguration](#konfiguration)
- [Kunden-Befehle](#kunden-befehle)
- [Nummern freigeben](#nummern-freigeben)
- [FAQ-Bot](#faq-bot)
- [Nachrichten-Templates](#nachrichten-templates)
- [API Endpunkte](#api-endpunkte)
- [Datenbank](#datenbank)
- [Wartung](#wartung)
- [Troubleshooting](#troubleshooting)
- [Sicherheit](#sicherheit)
- [Changelog](#changelog)

---

## Features

### Eingehende Kommunikation (WhatsApp → osTicket)
- Automatische Ticket-Erstellung bei neuen WhatsApp-Nachrichten
- Zuordnung weiterer Nachrichten zum bestehenden Ticket
- Kunden koennen Tickets per Keyword schliessen
- Kunden koennen zwischen mehreren Tickets wechseln
- Kunden koennen ihre offenen Tickets auflisten
- Kunden koennen die Verknuepfung aufheben ohne zu schliessen
- Signalwoerter (Danke, Ok, etc.) erstellen keine neuen Tickets
- Ungueltige Steuerwort-Formate werden erkannt und gemeldet
- Medien (Bild, Dokument, Audio, Video, Kontakt) werden als Anhang ans Ticket angefuegt
- Kunden koennen Status und letzte Nachrichten eines Tickets abrufen (`ANZEIGEN`)
- Nach einer Agent-Antwort landet die naechste Kundennachricht in diesem Ticket (Rueckfrage oeffnet ein geschlossenes Ticket wieder, "Danke" nicht)
- Optionaler FAQ-Bot: beantwortet Fragen ohne offenes Ticket aus der Wissensdatenbank, uebergibt bei Bedarf mit Verlauf an einen Mitarbeiter
- Zuordnung zu bestehenden Kunden via Telefonnummer, nach einmaliger Freigabe durch einen Mitarbeiter
- Dateitypen von Anhaengen per Whitelist und Blacklist einstellbar

### Ausgehende Kommunikation (osTicket → WhatsApp)
- Agent-Antworten werden automatisch per WhatsApp gesendet
- Benachrichtigung bei Ticket-Schliessung
- Bestaetigung bei Ticket-Erstellung
- Bestaetigung bei Nachricht zu bestehendem Ticket
- Optionaler Zeitstempel unter ausgehenden Nachrichten (Anti-Spam), in osTickets Zeitzone

### Verwaltung
- Telefon-zu-Ticket Mapping mit History
- Nachrichtenprotokoll fuer Audit-Zwecke
- WhatsApp-Daten eines Tickets werden zusammen mit dem Ticket geloescht
- Alle Texte und Einstellungen ueber das Admin-Panel konfigurierbar
- Kostenlos (basiert auf Baileys, keine API-Gebuehren)

---

## Architektur

```
+------------------+                    +-------------------+
|  WhatsApp User   | <-- WebSocket --> |  WhatsApp Service |
|  (Smartphone)    |                    |  (Node.js)        |
+------------------+                    +---------+---------+
                                                  |
                                           REST API / Webhooks
                                                  |
                                        +---------v---------+
                                        |  osTicket         |
                                        |  + WhatsApp Plugin|
                                        |  (PHP)            |
                                        +-------------------+
```

Die Integration besteht aus zwei Komponenten:

1. **WhatsApp Service** (Node.js): Verwaltet die WhatsApp-Verbindung via Baileys
2. **osTicket Plugin** (PHP): Verarbeitet Nachrichten und verwaltet Tickets

### Komponenten des Plugins

| Datei | Beschreibung |
|-------|--------------|
| `plugin.php` | Plugin-Manifest und Metadaten |
| `class.WhatsAppPlugin.php` | Hauptklasse mit Event-Hooks |
| `class.WhatsAppEndpoint.php` | Prueft Webhook-Anfragen (Secret, JSON) und reicht sie weiter |
| `class.WhatsAppWebhook.php` | Webhook-Handler fuer eingehende Nachrichten |
| `class.WhatsAppApi.php` | API-Client fuer den WhatsApp-Service |
| `class.WhatsAppMapping.php` | Datenbank-Abstraktionsschicht |
| `class.WhatsAppPhoneLink.php` | Freigabe "WhatsApp-Nummer gehoert zu Kunde" |
| `class.WhatsAppPhoneLinkAjax.php` | Dialog zur Freigabe im Ticket |
| `class.WhatsAppUtils.php` | Zentrale Utility-Funktionen |
| `class.WhatsAppConstants.php` | Konstanten und Enums |
| `config.php` | Plugin-Konfigurationsformular |
| `whatsapp-webhook.php` | Webhook-Einstiegspunkt der manuellen Installation (wird nach `api/` kopiert) |
| `install.sql` | Tabellen und Migrationen |
| `faqbot/FaqBot.php` | FAQ-Bot: Dialoglogik, Uebergabe an Mitarbeiter |
| `faqbot/FaqMatcher.php` | Suche (BM25, deutscher Stemmer, Tippfehler-Toleranz) |
| `faqbot/KbSource.php` | FAQ aus der osTicket-Datenbank, HTML → WhatsApp-Format |
| `faqbot/config.defaults.php` | Standardwerte des Bots (Texte, Schwellen, Synonyme) |
| `faqbot/test-cli.php` | Bot in der Konsole testen |

### Komponenten des Services

| Datei | Beschreibung |
|-------|--------------|
| `src/index.js` | Einstiegspunkt |
| `src/api.js` | REST API Endpoints |
| `src/whatsapp.js` | Baileys WhatsApp Client |
| `src/webhook.js` | Webhook-Sender zu osTicket (mit Retry-Logik) |
| `src/config/constants.js` | Zentrale Konstanten |
| `src/middleware/validation.js` | Input-Validierung, API-Key und IP-Allowlist |
| `src/auth-state.js` | Sicheres Speichern der WhatsApp-Session |
| `src/repair.js`, `src/repair-token.js` | Neu verbinden per Einmal-Link |
| `src/alerter.js` | Alarm-Mails bei Verbindungsausfall |
| `src/logger.js`, `src/qr-snapshot.js` | Logdateien und QR-Code als Bild |

---

## Voraussetzungen

### Server

| Komponente | Mindestversion | Empfohlen |
|------------|---------------|-----------|
| Node.js | 20.19 | 22.x LTS |
| PHP | 7.4 | 8.1+ |
| osTicket | 1.17 (Plugin-Instanzen) | 1.18.5 |
| MySQL/MariaDB | 5.7 / 10.3 | 8.0 / 10.6 |

### WhatsApp

- Ein Smartphone mit WhatsApp installiert
- Eine Telefonnummer, die fuer den Service verwendet wird
- **Wichtig**: Diese Nummer wird exklusiv fuer den Service genutzt

---

## Installation

### Schritt 1: Repository klonen

```bash
git clone https://github.com/FabulousGee/osticket-whatsapp.git
cd osticket-whatsapp
```

### Schritt 2: WhatsApp Service installieren

```bash
cd whatsapp-service

# Dependencies installieren
npm install

# Konfiguration erstellen
cp .env.example .env
```

Bearbeite die `.env` Datei:

```env
# Port fuer die REST API
PORT=3000

# Host (127.0.0.1 = nur lokal erreichbar)
HOST=127.0.0.1

# Webhook URL - deine osTicket Installation (haengt von Schritt 3 ab)
# Automatisch (.phar):
WEBHOOK_URL=https://support.deine-domain.de/api/http.php/whatsapp-webhook
# Manuell (Ordner):
# WEBHOOK_URL=https://support.deine-domain.de/api/whatsapp-webhook.php

# Webhook Secret (Pflicht, muss mit Plugin-Einstellung uebereinstimmen)
WEBHOOK_SECRET=dein-geheimer-schluessel

# API-Key (Pflicht, muss mit Plugin-Einstellung uebereinstimmen)
API_KEY=dein-anderer-geheimer-schluessel

# Log Level (trace, debug, info, warn, error)
LOG_LEVEL=info
```

Zufaellige Werte fuer Secret und API-Key erzeugen:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Weitere Moeglichkeiten (Alarm-Mails, neu verbinden per Link, Logs) stehen kommentiert in `.env.example`.

### Schritt 3: osTicket Plugin installieren

osTicket hat keinen Datei-Upload fuer Plugins. Die Dateien muessen deshalb einmal auf den Server. Der FAQ-Bot ist in
beiden Varianten enthalten. Bitte nur **eine** Variante verwenden, nie beide gleichzeitig.

#### Automatisch (.phar)

1. `osticket-whatsapp.phar` aus den [Releases](https://github.com/FabulousGee/osticket-whatsapp/releases) laden und in `include/plugins/` ablegen.
2. In der `.env` des Service `WEBHOOK_URL=https://support.deine-domain.de/api/http.php/whatsapp-webhook` setzen. Diese Adresse meldet das Plugin selbst an, es muss keine weitere Datei kopiert werden.

Der Webserver muss Adressen hinter `api/http.php` an PHP weitergeben (PATH_INFO), wie es die osTicket-API ohnehin verlangt.

#### Manuell (Ordner)

```bash
# Plugin-Ordner kopieren (enthaelt auch den FAQ-Bot unter faqbot/)
cp -r osticket-plugin/whatsapp /pfad/zu/osticket/include/plugins/

# Webhook-Endpunkt kopieren
cp osticket-plugin/whatsapp/whatsapp-webhook.php /pfad/zu/osticket/api/whatsapp-webhook.php
```

In der `.env` des Service bleibt `WEBHOOK_URL=https://support.deine-domain.de/api/whatsapp-webhook.php`.

### Schritt 4: Plugin in osTicket aktivieren

1. Melde dich im osTicket Admin-Panel an
2. Gehe zu **Admin Panel > Manage > Plugins**
3. Klicke auf **Add New Plugin**
4. Waehle **WhatsApp Integration** aus der Liste
5. Klicke auf **Install**
6. Oeffne das Plugin, fuege eine **Instanz** hinzu und aktiviere sie
7. Aktiviere in der Plugin-Liste das Plugin selbst

**Hinweis:** Die Datenbank-Tabellen werden automatisch beim Plugin-Install erstellt.

### Schritt 5: Plugin konfigurieren

1. Gehe zu **Admin Panel > Manage > Plugins**
2. Klicke auf **WhatsApp Integration** und oeffne die Instanz
3. Trage **Webhook Secret** und **API Key** aus der `.env` ein. Ohne Secret lehnt osTicket alle Nachrichten ab, ohne API-Key der Service
4. Konfiguriere die uebrigen Einstellungen (siehe Abschnitt "Konfiguration")
5. Optional: im Abschnitt **FAQ-Bot** den Haken **FAQ-Bot aktiv** setzen (siehe [FAQ-Bot](#faq-bot))

### Schritt 6: WhatsApp Service starten

```bash
cd whatsapp-service

# Direkt starten (fuer Tests)
npm start

# Oder mit PM2 (empfohlen fuer Produktion)
npm install -g pm2
pm2 start ecosystem.config.js
pm2 save
pm2 startup
```

### Schritt 7: WhatsApp verbinden

1. Starte den Service: `npm start`
2. Ein QR-Code wird im Terminal angezeigt
3. Oeffne WhatsApp auf deinem Smartphone
4. Gehe zu **Einstellungen > Verknuepfte Geraete > Geraet hinzufuegen**
5. Scanne den QR-Code

Nach erfolgreichem Scan zeigt der Service:
```
WhatsApp connected successfully
```

---

## Konfiguration

### Basis-Einstellungen

| Einstellung | Beschreibung | Standard |
|-------------|--------------|----------|
| **Service URL** | URL des WhatsApp Node.js Service | `http://127.0.0.1:3000` |
| **API Key** | Pflicht, gleicher Wert wie `API_KEY` in der `.env` | - |
| **Webhook Secret** | Pflicht, gleicher Wert wie `WEBHOOK_SECRET` in der `.env` | - |
| **Standard Help Topic** | Help Topic fuer neue WhatsApp-Tickets | System-Default |
| **Standard Abteilung** | Abteilung fuer neue WhatsApp-Tickets | System-Default |
| **Support Email** | Email-Adresse fuer Datei-Uploads | `support@example.com` |
| **Automatische Bestaetigung** | Bestaetigung bei Ticket-Erstellung senden | Aktiviert |

### Anhaenge

| Einstellung | Beschreibung | Standard |
|-------------|--------------|----------|
| **Whitelist** | Ist etwas eingetragen, werden nur diese Dateiendungen uebernommen | leer (alles erlaubt) |
| **Blacklist** | Diese Dateiendungen werden nie uebernommen, auch wenn sie in der Whitelist stehen | leer |

Endungen mit Komma, Leerzeichen oder Zeilenumbruch trennen, z. B. `pdf, jpg, png`. Wird eine Datei abgelehnt, kommt der Text trotzdem ins Ticket und der Kunde bekommt einen Hinweis.

### Kunden-Befehle Konfiguration

| Einstellung | Beschreibung | Standard |
|-------------|--------------|----------|
| **Schliessen-Stichwort** | Keyword zum Schliessen von Tickets | `SCHLIESSEN` |
| **Signalwoerter** | Woerter die ignoriert werden (kein neues Ticket) | Danke, Ok, Erledigt, ... |
| **Ticket-Wechsel Stichwort** | Keyword zum Wechseln des aktiven Tickets | `Ticket-Wechsel` |
| **Ticket-Liste Stichwort** | Keyword zum Auflisten offener Tickets | `OFFEN` |
| **Neues-Ticket Stichwort** | Keyword zum Aufheben der Verknuepfung | `NEU` |

### Benachrichtigungen

| Einstellung | Beschreibung | Standard |
|-------------|--------------|----------|
| **Bei Agent-Antwort benachrichtigen** | Agent-Antworten an WhatsApp senden | Aktiviert |
| **Bei Ticket-Schliessung benachrichtigen** | Kunde bei Schliessung informieren | Aktiviert |
| **Antwort auf Agent-Nachricht (Tage)** | So lange nach einer Agent-Antwort landet die naechste Kundennachricht in diesem Ticket (auch wenn es inzwischen geschlossen ist; "Danke" oeffnet es nicht). 0 = aus | `7` |
| **Bei Nachricht-Hinzufuegung benachrichtigen** | Bestaetigung bei Nachricht zu Ticket | Aktiviert |
| **Signatur** | Signatur am Ende von Agent-Antworten | `Ihr Support-Team` |
| **Zeitstempel an Nachrichten anhaengen** | Datum/Uhrzeit (kursiv) unter jeder ausgehenden Nachricht | Aktiviert |
| **Zeitstempel-Format** | PHP `date()`-Format | `d.m.Y H:i` |

### FAQ-Bot-Einstellungen

| Einstellung | Beschreibung | Standard |
|-------------|--------------|----------|
| **FAQ-Bot aktiv** | Bot beantwortet Nachrichten ohne offenes Ticket zuerst | Aus |
| **Link zum FAQ-Artikel** | Link unter jeder Antwort, `%d` = FAQ-ID | – |
| **Ticket nach Fehltreffern** | Nach so vielen Fragen ohne Treffer automatisch ein Ticket (0 = nie) | `0` |
| **Synonyme** | Je Zeile `Wort des Nutzers = Wort in den FAQ`, ergaenzt die Standardliste | – |

Texte und Trefferschwellen: `include/faqbot.config.local.php` im osTicket-Verzeichnis (gleicher Aufbau wie `faqbot/config.defaults.php`, nur die geaenderten Schluessel). Die Datei gilt fuer beide Installationsarten und bleibt bei Updates erhalten. Bei der manuellen Installation wird auch `faqbot/config.local.php` im Plugin-Ordner weiter gelesen.

---

## Kunden-Befehle

Kunden koennen folgende Befehle per WhatsApp senden:

### Ticket schliessen
```
SCHLIESSEN
```
Schliesst das aktuelle Ticket. Nur das Haupt-Keyword schliesst tatsaechlich.

### Offene Tickets auflisten
```
OFFEN
```
Zeigt alle offenen Tickets des Kunden an.

### Ticket wechseln
```
Ticket-Wechsel #123456
```
Wechselt zum Ticket mit der angegebenen Nummer (nur eigene Tickets).

### Neues Ticket starten
```
NEU
```
Hebt die aktuelle Ticket-Verknuepfung auf, ohne das Ticket zu schliessen. Die naechste Nachricht erstellt ein neues Ticket.

### Signalwoerter

Signalwoerter wie `Danke`, `Ok`, `Erledigt`, etc. erstellen **kein neues Ticket** wenn kein Ticket offen ist. Dies verhindert, dass z.B. ein "Danke" nach Ticket-Schliessung versehentlich ein neues Ticket oeffnet.

Die Liste der Signalwoerter ist in der Plugin-Konfiguration anpassbar.

### Ungueltige Steuerwort-Formate

Wenn ein Steuerwort am Anfang einer Nachricht erkannt wird, aber das Format ungueltig ist (z.B. `WECHSEL 'ABC-123` statt `Ticket-Wechsel #ABC-123`), wird eine Fehlermeldung gesendet und **kein neues Ticket erstellt**.

### Ticket anzeigen
```
ANZEIGEN
ANZEIGEN #123456
```
Zeigt Status und die letzten 5 Nachrichten des Tickets (ohne interne Notizen).

### Medien-Nachrichten

Bilder, Dokumente, Audio, Video und Kontakte werden als Anhang an das Ticket angefuegt. Erlaubte Dateitypen: siehe [Anhaenge](#anhaenge).

---

## Nummern freigeben

Eine Telefonnummer im Kundenprofil beweist nicht, wem sie gehoert, denn Kunden koennen sie selbst eintragen. Deshalb verbindet das Plugin eine WhatsApp-Nummer erst nach Freigabe mit einem Kundenprofil:

1. Schreibt jemand per WhatsApp und die Nummer steht in einem Kundenprofil, entsteht das Ticket zunaechst unter einem eigenen WhatsApp-Benutzer. Im Ticket erscheint die interne Notiz **WhatsApp-Nummer pruefen**.
2. Ein Mitarbeiter mit dem Recht, Tickets zu bearbeiten, oeffnet im Ticket das Zahnrad-Menue und dort **WhatsApp-Nummer zuordnen**.
3. Nach **Freigeben** gehoert das Ticket dem Kunden. Neue Tickets dieser Nummer landen direkt bei ihm, und er kann seine Tickets per WhatsApp lesen und beantworten.

Die Freigabe ist je Nummer nur einmal noetig. Sie gilt nicht mehr, wenn im Profil eine andere Nummer eingetragen wird, und laesst sich im selben Dialog aufheben. Ohne Freigabe funktioniert WhatsApp weiter, nur ohne Verbindung zum Kundenprofil.

---

## FAQ-Bot

Optional (Plugin-Einstellung **FAQ-Bot aktiv**). Schreibt ein Kunde **ohne offenes Ticket**, sucht der Bot zuerst in den
**oeffentlichen** FAQ der osTicket-Wissensdatenbank und sendet die hinterlegte Antwort woertlich – ohne KI, ohne externe
Dienste, in reinem PHP. Interne FAQ und (osTicket.com.de PLUS) auf Organisationen eingeschraenkte FAQ gibt er nie heraus.

| Situation | Verhalten |
|-----------|-----------|
| Sicherer Treffer | Antwort direkt, mit Hinweis „*0* fuer einen Mitarbeiter“ |
| Unsicherer Treffer | bis zu 3 Vorschlaege mit Nummern |
| Kein Treffer | Hinweis auf `themen` oder `0`; Frage wird ohne Telefonnummer protokolliert |
| `themen` | Kategorien, danach Fragen der Kategorie zur Auswahl |
| `0`, „hilft nicht“, Datei gesendet | Ticket mit dem kompletten Gespraechsverlauf, Bestaetigung mit Ticketnummer |

Steuerwoerter (`OFFEN`, `ANZEIGEN`, …) haben Vorrang vor dem Bot. Bei offenem Ticket gehen Nachrichten wie bisher direkt ans Ticket.

- Arbeitsverzeichnis (Cache, Sitzungen, Protokoll): `<osTicket>/../faqbot-data`, also ausserhalb des Web-Verzeichnisses; PHP braucht dort Schreibrechte.
- Schluessel fuer die Sitzungsdateien: aus osTickets `SECRET_SALT` abgeleitet.
- Testen ohne WhatsApp: `php faqbot/test-cli.php --json "Wie aendere ich mein Passwort?"` (mit `faqbot/sample-faq.json`).

Details, Umstieg von der frueheren getrennten Installation (`include/faq-bot/`): [faqbot/README.md](osticket-plugin/whatsapp/faqbot/README.md)

---

## Nachrichten-Templates

### Verfuegbare Variablen

**Alle Variablen sind in allen Templates verfuegbar.** Nicht verwendete Variablen werden automatisch durch leere Strings ersetzt.

| Variable | Beschreibung |
|----------|-------------|
| `{ticket_number}` | Ticketnummer (z.B. "ABC-12345") |
| `{ticket_subject}` | Ticket-Betreff |
| `{name}` | Name des Kunden |
| `{message}` | Nachrichteninhalt (bei Agent-Antworten) |
| `{agent_name}` | Name des antwortenden Agents |
| `{ticket_list}` | Formatierte Liste der offenen Tickets |
| `{count}` | Anzahl der offenen Tickets |
| `{email_link}` | Mailto-Link fuer Datei-Uploads |
| `{support_email}` | Support Email-Adresse |
| `{close_keyword}` | Konfiguriertes Schliessen-Keyword |
| `{switch_keyword}` | Konfiguriertes Wechsel-Keyword |
| `{new_keyword}` | Konfiguriertes Neues-Ticket-Keyword |
| `{list_keyword}` | Konfiguriertes Liste-Keyword |
| `{signature}` | Konfigurierte Signatur (z.B. "Ihr Support-Team") |
| `{keyword}` | Das erkannte (fehlerhafte) Steuerwort |
| `{expected_format}` | Erwartetes Format fuer Steuerwort |

### Konfigurierbare Templates

| Template | Verwendung |
|----------|------------|
| **Bestaetigungsnachricht** | Bei Ticket-Erstellung |
| **Ticket-geschlossen Nachricht** | Bei Ticket-Schliessung |
| **Nachricht-hinzugefuegt Bestaetigung** | Bei Nachricht zu bestehendem Ticket |
| **Agent-Antwort Format** | Format fuer Agent-Antworten |
| **Ticket-Wechsel Bestaetigung** | Nach erfolgreichem Wechsel |
| **Ticket-Wechsel Fehler** | Wenn Ticket nicht gefunden |
| **Ticket-Liste Nachricht** | Liste der offenen Tickets |
| **Keine Tickets Nachricht** | Wenn keine Tickets vorhanden |
| **Neues-Ticket Bestaetigung** | Bei Aufhebung der Verknuepfung |
| **Steuerwort-Fehler Nachricht** | Bei ungueltigem Steuerwort-Format |
| **Ticket nicht gefunden** | Wenn Ticket nicht existiert |
| **Ticket bereits geschlossen** | Wenn Ticket schon geschlossen |
| **Schliessen fehlgeschlagen** | Bei Fehler beim Schliessen |
| **Antwort bei Medien-Nachricht** | Wenn eine Datei nicht geladen werden konnte (z. B. Sticker) |
| **Antwort bei gesperrtem Dateityp** | Wenn Whitelist oder Blacklist die Datei ablehnt |

### Beispiel-Nachrichten

#### Bestaetigungsnachricht
```
Vielen Dank fuer Ihre Nachricht, Max!

Ihr Ticket wurde erstellt.
Ticket-Nummer: #ABC-123456

*Wichtig:* Sie koennen via WhatsApp immer nur ein Ticket gleichzeitig bearbeiten.
Alle Ihre Nachrichten werden diesem Ticket zugeordnet.

Um zu einem anderen Ticket zu wechseln, senden Sie:
Ticket-Wechsel #[Ihre-Ticketnummer]

Um Ihre offenen Tickets anzuzeigen, senden Sie:
OFFEN

Um dieses Ticket zu schliessen, senden Sie:
SCHLIESSEN

Wir melden uns schnellstmoeglich bei Ihnen.
```

#### Agent-Antwort
```
*Antwort zu Ticket #ABC-123456 - Drucker funktioniert nicht*

Vielen Dank fuer Ihre Anfrage. Haben Sie bereits versucht, den Drucker neu zu starten?

_Ihr Support-Team_
```

---

## API Endpunkte

### WhatsApp Service (Node.js)

| Methode | Endpunkt | Beschreibung |
|---------|----------|--------------|
| GET | `/status` | Verbindungsstatus |
| GET | `/qr` | QR-Code abrufen |
| GET | `/health` | Health-Check: 200 = verbunden, sonst 503 (ohne API-Key) |
| POST | `/send` | Nachricht senden |
| POST | `/send-media` | Datei senden (Base64) |
| POST | `/sendInteractive` | Buttons/Listen senden (Test) |
| GET | `/repair?token=...` | Neu verbinden per Einmal-Link aus der Alarm-Mail |

Alle Endpunkte ausser `/health` und `/repair` verlangen den Header `X-API-Key`.

### Nachricht senden

```bash
curl -X POST http://127.0.0.1:3000/send \
  -H "Content-Type: application/json" \
  -H "X-API-Key: DEIN_API_KEY" \
  -d '{"phone":"49123456789","message":"Hallo!"}'
```

### Webhook API (osTicket)

**Endpoint:**
```
POST /api/http.php/whatsapp-webhook     (vom Plugin angemeldet)
POST /api/whatsapp-webhook.php          (nur mit kopierter Datei, manuelle Installation)
```

**Authentifizierung:**
```
Header: X-Webhook-Secret: <webhook_secret>
```

**Events:**

| Event | Beschreibung |
|-------|--------------|
| `message.received` | Eingehende WhatsApp-Nachricht |
| `maintenance.cleanup` | WhatsApp-Daten geloeschter Tickets entfernen |

---

## Datenbank

Das Plugin erstellt automatisch drei Tabellen:

### `ost_whatsapp_mapping`

Verknuepft Telefonnummern mit Tickets.

| Spalte | Typ | Beschreibung |
|--------|-----|--------------|
| `id` | INT | Primaerschluessel |
| `phone` | VARCHAR(20) | Telefonnummer (nur Ziffern) |
| `phone_formatted` | VARCHAR(25) | Formatierte Nummer (+XX XXX...) |
| `contact_name` | VARCHAR(255) | Name des Kontakts |
| `ticket_id` | INT | osTicket Ticket-ID |
| `ticket_number` | VARCHAR(20) | osTicket Ticketnummer |
| `user_id` | INT | osTicket User-ID |
| `status` | ENUM | `open`, `closed`, `inactive`, `unlinked` |
| `created` | DATETIME | Erstellungszeitpunkt |
| `updated` | DATETIME | Letzte Aktualisierung |

### `ost_whatsapp_messages`

Protokolliert alle Nachrichten fuer Audit-Zwecke.

| Spalte | Typ | Beschreibung |
|--------|-----|--------------|
| `id` | INT | Primaerschluessel |
| `mapping_id` | INT | Fremdschluessel zu `whatsapp_mapping` |
| `message_id` | VARCHAR(100) | WhatsApp Message-ID |
| `direction` | ENUM | `in` (eingehend), `out` (ausgehend) |
| `content` | TEXT | Nachrichteninhalt |
| `status` | VARCHAR(20) | Status (`sent`, `received`, etc.) |
| `created` | DATETIME | Zeitstempel |

### `ost_whatsapp_phone_link`

Entscheidung eines Mitarbeiters, zu welchem Kunden eine Nummer gehoert (siehe [Nummern freigeben](#nummern-freigeben)).

| Spalte | Typ | Beschreibung |
|--------|-----|--------------|
| `phone` | VARCHAR(20) | WhatsApp-Nummer (nur Ziffern), Primaerschluessel |
| `user_id` | INT | osTicket User-ID, 0 = abgelehnt |
| `staff_id` | INT | Mitarbeiter, der entschieden hat |
| `created` | DATETIME | Zeitpunkt |

### Status-Werte fuer Mappings

| Status | Beschreibung |
|--------|--------------|
| `open` | Aktives Mapping, Nachrichten werden diesem Ticket zugeordnet |
| `closed` | Ticket wurde geschlossen, neues Ticket wird bei naechster Nachricht erstellt |
| `inactive` | Mapping pausiert (z.B. nach Ticket-Wechsel) |
| `unlinked` | Verknuepfung aufgehoben via NEU-Keyword (Ticket bleibt offen) |

---

## Wartung

### Geloeschte Tickets

Wird ein Ticket in osTicket geloescht, loescht das Plugin gleichzeitig dessen WhatsApp-Nachrichten und die Zuordnung. Als Auffangnetz entfernt der osTicket-Cron Reste zu Tickets, die es nicht mehr gibt. Von Hand geht das so:

```bash
curl -X POST https://your-domain.com/api/http.php/whatsapp-webhook \
  -H "Content-Type: application/json" \
  -H "X-Webhook-Secret: YOUR_SECRET" \
  -d '{"event": "maintenance.cleanup"}'
```

### Service aktualisieren

```bash
cd whatsapp-service
git pull
npm install
pm2 restart whatsapp-osticket
```

### Plugin aktualisieren

**Automatisch (.phar):** `osticket-whatsapp.phar` in `include/plugins/` ersetzen und PHP neu starten.

**Manuell (Ordner):**

```bash
# ueberschreibt nur mitgelieferte Dateien, eine eigene faqbot/config.local.php bleibt
cp -r osticket-plugin/whatsapp/* /pfad/zu/osticket/include/plugins/whatsapp/
cp osticket-plugin/whatsapp/whatsapp-webhook.php /pfad/zu/osticket/api/whatsapp-webhook.php
```

### Update auf 1.5.0

Plugin und Service gemeinsam aktualisieren, sonst werden Nachrichten abgelehnt:

1. Node.js pruefen: mindestens 20.19 (`node --version`).
2. In der `.env` des Service `API_KEY` und `WEBHOOK_SECRET` setzen und dieselben Werte in der Plugin-Konfiguration eintragen.
3. Service aktualisieren (`npm install`, neu starten) und das Plugin ersetzen. Die neue Tabelle legt das Plugin selbst an.
4. Bei manueller Installation auch `api/whatsapp-webhook.php` ersetzen.

Laufende WhatsApp-Tickets funktionieren unveraendert weiter. Kunden, die bisher automatisch ueber ihre Profilnummer erkannt wurden, brauchen einmalig eine [Freigabe](#nummern-freigeben).

### Von Ordner auf .phar umsteigen

Nicht noetig, der Ordner funktioniert weiter. Wer umsteigen will, sichert vorher die Datenbank und behaelt so die Einstellungen:

1. Eigene Bot-Werte aus `include/plugins/whatsapp/faqbot/config.local.php` nach `include/faqbot.config.local.php` verschieben.
2. `osticket-whatsapp.phar` nach `include/plugins/` kopieren und den Eintrag umstellen (Tabellen-Praefix anpassen):
   ```sql
   UPDATE ost_plugin SET install_path = 'plugins/osticket-whatsapp.phar', isphar = 1
   WHERE install_path = 'plugins/whatsapp';
   ```
3. Den Ordner `include/plugins/whatsapp` entfernen.
4. Webhook Secret setzen, `WEBHOOK_URL` auf `/api/http.php/whatsapp-webhook` aendern, Service neu starten und die alte `api/whatsapp-webhook.php` loeschen.

Beim Update von einer Version vor 1.2.1: die Migration am Ende von `install.sql` (Status `unlinked`) einmalig ausfuehren.

---

## Troubleshooting

### Logging

Das Plugin schreibt Logs in das PHP Error-Log:

```bash
tail -f /var/log/php-fpm/error.log | grep "WhatsApp Plugin"
```

### Haeufige Probleme

#### QR-Code wird nicht angezeigt
- Stelle sicher, dass `qrcode-terminal` installiert ist
- Pruefe die Terminal-Einstellungen (muss Unicode unterstuetzen)
- Der QR-Code liegt auch als Bild im Log-Ordner (`logs/qr-current.png`)
- Verwende `curl -H "X-API-Key: DEIN_API_KEY" http://127.0.0.1:3000/qr` fuer den QR-Code als Text

#### Verbindung bricht ab
- Pruefe die Internetverbindung
- Der Service versucht automatisch, sich wieder zu verbinden
- Bei dauerhaften Problemen: Loesche den `auth_info` Ordner und scanne erneut

#### Antworten kommen nicht bei WhatsApp an
- Im PHP-Log steht `HTTP 401`: API-Key in Plugin und `.env` stimmen nicht ueberein
- Im PHP-Log steht `HTTP 500 ... API_KEY not set`: `API_KEY` fehlt in der `.env`

#### Webhook wird nicht empfangen
- Pruefe die Webhook-URL in der `.env` (je nach Installationsart, siehe Schritt 3)
- Antwort 403: In der Plugin-Konfiguration fehlt das Webhook Secret
- Antwort 503: Plugin oder Instanz ist nicht aktiviert
- Stelle sicher, dass die URL von aussen erreichbar ist
- Pruefe das Webhook-Secret in beiden Konfigurationen
- Sieh in den osTicket/PHP Logs nach Fehlern

#### Tickets werden nicht erstellt
- Pruefe ob das Plugin aktiviert ist
- Pruefe die osTicket System-Logs
- Stelle sicher, dass ein gueltiges Help Topic konfiguriert ist

#### Ticket wird erstellt aber nicht angezeigt
- Ticket ist moeglicherweise in einer Abteilung auf die der Agent keinen Zugriff hat
- Plugin-Konfiguration pruefen (Standard Abteilung)
- Agent-Berechtigungen pruefen

---

## Sicherheit

### Empfehlungen

1. **Service nur lokal**: Setze `HOST=127.0.0.1` um den Service nur lokal erreichbar zu machen
2. **HTTPS verwenden**: osTicket sollte ueber HTTPS erreichbar sein
3. **Webhook-Secret**: Verwende ein starkes, zufaelliges Secret
4. **API-Key**: Verwende einen eigenen, zufaelligen Wert, nicht das Webhook-Secret
5. **Nummern freigeben**: Nur freigeben, wenn klar ist, dass die Nummer dem Kunden gehoert
6. **Firewall**: Blockiere Port 3000 von aussen

### Session-Sicherheit

Die WhatsApp-Session wird im `auth_info` Ordner gespeichert. Dieser Ordner enthaelt sensible Daten:

```bash
chmod 700 whatsapp-service/auth_info
```

---

## Bekannte Einschraenkungen

1. **Inoffizielle API**: Baileys ist eine inoffizielle WhatsApp-Implementierung
   - Kann bei WhatsApp-Updates brechen
   - Nicht fuer Massen-Messaging geeignet
   - WhatsApp koennte theoretisch die Nummer sperren

2. **Ein Account pro Service**: Nur eine WhatsApp-Nummer pro Installation

3. **Ein aktives Ticket pro Kunde**: Via WhatsApp kann nur ein Ticket gleichzeitig bearbeitet werden (Wechsel moeglich)

4. **Dateigroesse**: Medien ueber 10 MB werden nicht uebertragen, stattdessen Email-Link

Geplante Verbesserungen: siehe [TODO.md](TODO.md).

---

## Changelog

Siehe [CHANGELOG.md](CHANGELOG.md).

---

## Lizenz

MIT License - Copyright (c) 2025

---

## Credits

- [Baileys](https://github.com/WhiskeySockets/Baileys) - WhatsApp Web API fuer Node.js
- [osTicket](https://osticket.com/) - Open Source Support Ticket System
- [Express](https://expressjs.com/) - Node.js Web Framework

---

## Disclaimer

Dieses Projekt ist nicht mit WhatsApp Inc. oder Meta Platforms Inc. verbunden oder wird von diesen unterstuetzt. Die Nutzung erfolgt auf eigene Gefahr. Stelle sicher, dass du die WhatsApp-Nutzungsbedingungen einhaltst.
