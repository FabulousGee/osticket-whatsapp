<?php
require_once __DIR__ . '/KbSource.php';
require_once __DIR__ . '/FaqMatcher.php';

/**
 * Dialoglogik des FAQ-Assistenten.
 *
 *   $bot = new FaqBot(FaqBot::loadConfig());   // Standardwerte + config.local.php
 *   $r = $bot->handle($absender, $text);
 *
 *   $r['reply']      string|null  Text, der an den Nutzer geschickt wird (null = nichts senden)
 *   $r['handover']   bool         true = Nutzer will einen Mitarbeiter → Ticket anlegen
 *   $r['transcript'] string|null  kompletter Gesprächsverlauf (nur bei handover)
 *   $r['subject']    string|null  Betreffvorschlag (erste Frage des Nutzers, nur bei handover)
 *
 * Bei handover hat der Bot die Sitzung bereits zurückgesetzt. Der Aufrufer legt das Ticket an
 * und schickt danach $r['reply'] (darin wird {ticket_number} ersetzt).
 *
 * Ausstieg ("Exit") jederzeit möglich:
 *  - "0", "mitarbeiter", "support", "ticket erstellen" …
 *  - Unmut über die Antwort: "hilft nicht", "passt nicht", "falsch", "verstehst mich nicht" …
 *  - "nein" direkt nach einer Antwort oder nach Vorschlägen
 * Jede Bot-Nachricht endet mit dem Hinweis auf *0*.
 */
class FaqBot
{
    /**
     * Konfiguration laden, jede Stufe überschreibt die vorige:
     * config.defaults.php < $base < config.local.php (falls vorhanden) < include/faqbot.config.local.php
     * (falls vorhanden, für die Installation als .phar) < $overrides (Plugin-Einstellungen).
     */
    public static function loadConfig(array $overrides = [], array $base = []): array
    {
        $cfg = array_replace_recursive(require __DIR__ . '/config.defaults.php', $base);
        $files = [__DIR__ . '/config.local.php'];
        if (defined('INCLUDE_DIR')) {
            $files[] = INCLUDE_DIR . 'faqbot.config.local.php';
        }
        foreach ($files as $file) {
            if (is_file($file)) {
                $local = require $file;
                if (is_array($local)) { $cfg = array_replace_recursive($cfg, $local); }
            }
        }
        return array_replace_recursive($cfg, $overrides);
    }

    /** @var array */ private $cfg;
    /** @var FaqMatcher|null */ private $matcher;
    /** @var array|null */ private $entries;

    public function __construct(array $cfg)
    {
        $this->cfg = $cfg;
        $dir = $this->dataDir() . '/sessions';
        if (!is_dir($dir)) {
            @mkdir($dir, 0770, true);
        }
    }

    public function handle(string $sender, string $text): array
    {
        $text = trim($text);
        if ($text === '' || $sender === '') {
            return self::result(null);
        }
        $t = $this->texts();
        $cmd = mb_strtolower(trim($text, " \t\n\r\0\x0B.!?*"), 'UTF-8');
        $session = $this->loadSession($sender);
        $this->log($session, 'in', $text);

        // --- Nutzer wurde gebeten, sein Anliegen zu beschreiben → jetzt übergeben
        if (!empty($session['awaiting_description'])) {
            return $this->handover($sender, $session, 'Anliegen nach Aufforderung beschrieben');
        }

        // --- Ausstieg: Mitarbeiter / Ticket gewünscht
        if ($reason = $this->exitReason($cmd, $session)) {
            if (!$this->hasRealQuestion($session)) {
                // Es gibt noch nichts, womit ein Mitarbeiter arbeiten könnte → erst nachfragen
                $session['awaiting_description'] = true;
                return $this->reply($sender, $session, $t['ask_description'], 'ask', false);
            }
            return $this->handover($sender, $session, $reason);
        }

        $entries = $this->entries();
        if (!$entries) {
            return $this->handover($sender, $session, 'FAQ nicht verfügbar');
        }

        // --- Auswahl per Nummer (Vorschläge oder Themenliste)
        if (preg_match('/^\d{1,2}$/', $cmd) && !empty($session['choices'])
            && ($session['choices_until'] ?? 0) > time()) {
            $i = (int)$cmd - 1;
            if (isset($session['choices'][$i])) {
                [$type, $id] = $session['choices'][$i];
                if ($type === 'cat') {
                    return $this->replyCategory($sender, $session, (int)$id);
                }
                if ($e = $this->findEntry((int)$id)) {
                    $session['choices'] = [];
                    return $this->reply($sender, $session, $this->formatAnswer($e), 'answer');
                }
            }
            return $this->reply($sender, $session, $t['pick_hint'], 'ask');
        }

        // --- Themenübersicht
        if (in_array($cmd, ['themen', 'thema', 'hilfe', 'menü', 'menu', 'übersicht', 'faq', 'help'], true)) {
            return $this->replyTopics($sender, $session);
        }

        // --- Begrüßung / Dank (nur kurze Nachrichten, sonst ist es eine echte Frage)
        $wordCount = count(preg_split('/\s+/u', $cmd));
        if ($wordCount <= 4 && preg_match('/^(hallo|hi|hey|moin|servus|guten (morgen|tag|abend)|grüß gott|gruss gott|grüß dich|start)\b/u', $cmd)) {
            return $this->reply($sender, $session, $t['greeting'], 'greeting');
        }
        if ($wordCount <= 5 && preg_match('/^(danke|vielen dank|dankeschön|danke schön|super,? danke|ok,? danke|merci|thx|top|perfekt|alles klar)\b/u', $cmd)) {
            return $this->reply($sender, $session, $t['thanks'], 'thanks');
        }

        // --- Suche
        $session['questions'] = ($session['questions'] ?? 0) + 1;
        if (empty($session['first_question'])) {
            $session['first_question'] = mb_substr($text, 0, 120, 'UTF-8');
        }
        $hits = $this->matcher()->search($text, 5);
        $top = $hits[0] ?? null;
        $second = $hits[1] ?? null;

        if ($top && $top['confidence'] >= $this->cfg['threshold_answer']
            && (!$second || $top['confidence'] - $second['confidence'] >= $this->cfg['threshold_gap'])) {
            $session['choices'] = [];
            return $this->reply($sender, $session, $this->formatAnswer($top['entry']), 'answer');
        }

        $suggest = array_values(array_filter($hits, function ($h) {
            return $h['confidence'] >= $this->cfg['threshold_suggest'];
        }));
        $suggest = array_slice($suggest, 0, (int)($this->cfg['max_suggestions'] ?? 3));
        if ($suggest) {
            $lines = [$t['suggest'], ''];
            $session['choices'] = [];
            foreach ($suggest as $i => $h) {
                $lines[] = '*' . ($i + 1) . '* – ' . $h['entry']['question'];
                $session['choices'][] = ['faq', $h['entry']['id']];
            }
            $lines[] = '';
            $lines[] = $t['suggest_hint'];
            $session['choices_until'] = time() + 3600;
            return $this->reply($sender, $session, implode("\n", $lines), 'suggest');
        }

        $this->logUnanswered($text);
        $session['choices'] = [];
        $session['misses'] = ($session['misses'] ?? 0) + 1;
        $auto = (int)($this->cfg['auto_handover_after_misses'] ?? 0);
        if ($auto > 0 && $session['misses'] >= $auto) {
            return $this->handover($sender, $session, "$auto× keine passende Antwort gefunden");
        }
        return $this->reply($sender, $session, $t['no_match'], 'no_match');
    }

    // ------------------------------------------------------------- Ausstieg

    /** Liefert einen Grund (string), wenn der Nutzer aussteigen will, sonst null. */
    private function exitReason(string $cmd, array $session): ?string
    {
        $exact = ['0', 'mitarbeiter', 'mitarbeiterin', 'support', 'mensch', 'agent', 'berater'];
        if (in_array($cmd, $exact, true)) {
            return "Ausstieg mit „{$cmd}“";
        }
        if (count(preg_split('/\s+/u', $cmd)) > 15) {
            return null; // lange Nachricht = eher eine neue Frage
        }
        $patterns = [
            '/\b(hilft|half|hat|bringt)( mir| das| es| leider)* (nicht|nichts|nix|kein)/u',
            '/\bnicht (weiter)?geholfen\b/u',
            '/\b(passt|stimmt|trifft) (leider )?(nicht|nix)\b/u',
            '/\b(falsch|unpassend|quatsch|unsinn|sinnlos)\b/u',
            '/\b(meinte|wollte|suche|frage) (ich )?(doch )?(nicht|was anderes|etwas anderes)\b/u',
            '/\bnicht (das|was) ich\b/u',
            '/\b(verstehst|verstehen|versteht) (mich|mir|sie|du|es) (leider )?nicht\b/u',
            '/\bnicht verstanden\b/u',
            '/\b(mit|an) (einem|einen|nem|ne|einer|einen echten|einem echten) ?(echten |richtigen )?(menschen|mitarbeiter(in)?|person|support|techniker)\b/u',
            '/^(bitte )?(einen? |eine )?(echten |richtigen )?(mitarbeiter(in)?|menschen|techniker|support)( bitte| sprechen)?$/u',
            '/\b(ticket|anfrage) (erstellen|anlegen|aufmachen|eröffnen|öffnen)\b/u',
            '/\b(rückruf|ruft? mich an|anrufen)\b/u',
            '/\b(geht|klappt|funktioniert) (immer )?noch (immer )?nicht\b/u',
            '/\b(problem|fehler) (besteht|ist) (immer )?noch\b/u',
        ];
        foreach ($patterns as $p) {
            if (preg_match($p, $cmd)) {
                return "Nutzer unzufrieden: „" . mb_substr($cmd, 0, 80, 'UTF-8') . "“";
            }
        }
        // "nein" direkt nach einer Antwort / Vorschlägen
        if (in_array($session['last_out'] ?? '', ['answer', 'suggest', 'no_match'], true)
            && preg_match('/^(nein|nö|noe|ne|nee|nope|leider nein|leider nicht|nein danke)$/u', $cmd)) {
            return 'Antwort des Assistenten abgelehnt („' . $cmd . '“)';
        }
        return null;
    }

    private function hasRealQuestion(array $session): bool
    {
        return $this->firstRealMessage($session) !== null;
    }

    /** Erste Kundennachricht mit Inhalt (keine Begrüßung, Nummer oder Ausstiegswort). */
    private function firstRealMessage(array $session): ?string
    {
        foreach ($session['transcript'] ?? [] as $m) {
            if ($m[1] === 'in' && !$this->exitReason(mb_strtolower(trim($m[2], " \t\n\r\0\x0B.!?*"), 'UTF-8'), [])
                && !preg_match('/^(hallo|hi|hey|moin|servus|guten (morgen|tag|abend)|danke|themen|hilfe|\d{1,2})\W*$/iu', trim($m[2]))) {
                return $m[2];
            }
        }
        return null;
    }

    private function handover(string $sender, array $session, string $reason): array
    {
        $transcript = $this->buildTranscript($session, $reason);
        $first = $session['first_question'] ?? '';
        if ($first === '') {
            $first = mb_substr((string)$this->firstRealMessage($session), 0, 120, 'UTF-8');
        }
        // Sitzung bleibt bis handoverDone() erhalten – schlägt das Anlegen des Tickets fehl,
        // geht der Verlauf nicht verloren.
        $session['awaiting_description'] = false;
        $session['last_out'] = 'handover';
        $this->saveSession($sender, $session);
        return [
            'reply'        => $this->texts()['handover'],
            'failed_reply' => $this->texts()['handover_failed'],
            'handover'   => true,
            'transcript' => $transcript,
            'subject'    => $first !== '' ? $first : null,
            'reason'     => $reason,
        ];
    }

    /**
     * Sofort übergeben, z. B. wenn der Nutzer eine Datei schickt.
     * $text wird als letzte Kundennachricht in den Verlauf aufgenommen.
     */
    public function forceHandover(string $sender, string $text, string $reason): array
    {
        $session = $this->loadSession($sender);
        $this->log($session, 'in', $text);
        return $this->handover($sender, $session, $reason);
    }

    /** Nach erfolgreich angelegtem Ticket aufrufen: Verlauf löschen, nächstes Gespräch beginnt neu. */
    public function handoverDone(string $sender): void
    {
        $this->saveSession($sender, []);
    }

    private function buildTranscript(array $session, string $reason): string
    {
        $lines = ['Gesprächsverlauf mit dem FAQ-Assistenten (WhatsApp)', 'Übergabegrund: ' . $reason, str_repeat('─', 30), ''];
        $lastDay = '';
        foreach ($session['transcript'] ?? [] as [$ts, $dir, $msg]) {
            $day = $this->localDate('d.m.Y', $ts);
            $when = $day === $lastDay ? $this->localDate('H:i', $ts) : $this->localDate('d.m.Y H:i', $ts);
            $lastDay = $day;
            $who = $dir === 'in' ? 'Kunde' : 'Assistent';
            $lines[] = "[$when] $who:";
            $lines[] = $msg;
            $lines[] = '';
        }
        return rtrim(implode("\n", $lines));
    }

    // ------------------------------------------------------------- Antworten

    private function reply(string $sender, array $session, string $text, string $type, bool $withExitHint = true): array
    {
        if ($type !== 'no_match') {
            $session['misses'] = 0;
        }
        $session['last_out'] = $type;
        $this->log($session, 'out', $text);   // ohne Ausstiegshinweis, der würde den Verlauf nur aufblähen
        if ($withExitHint) {
            $text .= "\n\n" . $this->texts()['exit_hint'];
        }
        $this->saveSession($sender, $session);
        return self::result($text);
    }

    private static function result(?string $reply): array
    {
        return ['reply' => $reply, 'handover' => false, 'transcript' => null, 'subject' => null,
                'reason' => null, 'failed_reply' => null];
    }

    private function formatAnswer(array $e): string
    {
        $answer = $e['answer'];
        $max = 3500;
        $url = !empty($this->cfg['faq_url']) ? sprintf($this->cfg['faq_url'], $e['id']) : '';
        if (mb_strlen($answer, 'UTF-8') > $max) {
            $answer = rtrim(mb_substr($answer, 0, $max, 'UTF-8')) . ' …';
        }
        $out = '*' . $e['question'] . "*\n\n" . $answer;
        if ($url !== '') {
            $out .= "\n\n🔗 " . $url;
        }
        return $out;
    }

    private function replyTopics(string $sender, array $session): array
    {
        $cats = [];
        foreach ($this->entries() as $e) {
            $cats[$e['category_id']] = $e['category'];
        }
        if (count($cats) === 1) {
            return $this->replyCategory($sender, $session, (int)key($cats));
        }
        asort($cats, SORT_NATURAL | SORT_FLAG_CASE);
        $lines = [$this->texts()['topics'], ''];
        $session['choices'] = [];
        $i = 1;
        foreach ($cats as $id => $name) {
            $lines[] = "*$i* – $name";
            $session['choices'][] = ['cat', $id];
            $i++;
        }
        $lines[] = '';
        $lines[] = $this->texts()['pick_hint'];
        $session['choices_until'] = time() + 3600;
        return $this->reply($sender, $session, implode("\n", $lines), 'topics');
    }

    private function replyCategory(string $sender, array $session, int $catId): array
    {
        $list = array_values(array_filter($this->entries(), function ($e) use ($catId) {
            return (int)$e['category_id'] === $catId;
        }));
        usort($list, function ($a, $b) { return strnatcasecmp($a['question'], $b['question']); });
        $list = array_slice($list, 0, 99);
        $name = $list[0]['category'] ?? '';
        $lines = [sprintf($this->texts()['topic_questions'], $name), ''];
        $session['choices'] = [];
        foreach ($list as $i => $e) {
            $lines[] = '*' . ($i + 1) . '* – ' . $e['question'];
            $session['choices'][] = ['faq', $e['id']];
        }
        $lines[] = '';
        $lines[] = $this->texts()['pick_hint'];
        $session['choices_until'] = time() + 3600;
        return $this->reply($sender, $session, implode("\n", $lines), 'topics');
    }

    // ------------------------------------------------------------- Hilfsfunktionen

    public function matcher(): FaqMatcher
    {
        if (!$this->matcher) {
            $this->matcher = new FaqMatcher($this->entries(), $this->cfg['synonyms'] ?? []);
        }
        return $this->matcher;
    }

    private function entries(): array
    {
        if ($this->entries === null) {
            $this->entries = (new KbSource($this->cfg))->load();
        }
        return $this->entries;
    }

    private function findEntry(int $id): ?array
    {
        foreach ($this->entries() as $e) {
            if ((int)$e['id'] === $id) {
                return $e;
            }
        }
        return null;
    }

    private function texts(): array
    {
        return $this->cfg['texts'];
    }

    private function dataDir(): string
    {
        return rtrim($this->cfg['data_dir'], '/\\');
    }

    /** Nachricht an den Verlauf der Sitzung anhängen. */
    private function log(array &$session, string $dir, string $text): void
    {
        $session['transcript'][] = [time(), $dir, $text];
        $max = (int)($this->cfg['transcript_max_messages'] ?? 200);
        if (count($session['transcript']) > $max) {
            $session['transcript'] = array_slice($session['transcript'], -$max);
        }
    }

    private function sessionFile(string $sender): string
    {
        // Telefonnummer nicht im Klartext als Dateiname
        $hash = hash('sha256', ($this->cfg['session_salt'] ?? '') . '|' . $sender);
        return $this->dataDir() . '/sessions/' . $hash . '.json';
    }

    private function loadSession(string $sender): array
    {
        $f = $this->sessionFile($sender);
        if (is_file($f)) {
            $s = json_decode((string)file_get_contents($f), true);
            // Nach längerer Pause beginnt ein neues Gespräch
            $timeout = 3600 * (float)($this->cfg['conversation_timeout_hours'] ?? 24);
            if (is_array($s) && ($s['updated'] ?? 0) > time() - $timeout) {
                return $s;
            }
        }
        return [];
    }

    private function saveSession(string $sender, array $s): void
    {
        $f = $this->sessionFile($sender);
        if (!$s) {
            @unlink($f);
            return;
        }
        $s['updated'] = time();
        file_put_contents($f, json_encode($s, JSON_UNESCAPED_UNICODE), LOCK_EX);
    }

    private function logUnanswered(string $text): void
    {
        $line = $this->localDate('Y-m-d H:i:s', time()) . "\t" . str_replace(["\r", "\n", "\t"], ' ', mb_substr($text, 0, 500, 'UTF-8')) . "\n";
        file_put_contents($this->dataDir() . '/unanswered.log', $line, FILE_APPEND | LOCK_EX);
    }

    /**
     * Datum/Uhrzeit in der Ortszeit formatieren (Sommer-/Winterzeit automatisch).
     * Nötig, weil osTicket die PHP-Zeitzone auf UTC stellt.
     * Zeitzone: config 'timezone', sonst osTicket-Standardzeitzone, sonst Europe/Berlin.
     */
    private function localDate(string $format, int $ts): string
    {
        global $cfg;
        $zone = $this->cfg['timezone'] ?? '';
        if ($zone === '' && isset($cfg) && is_object($cfg) && method_exists($cfg, 'getDefaultTimezone')) {
            $zone = (string)$cfg->getDefaultTimezone();
        }
        try {
            $tz = new DateTimeZone($zone !== '' ? $zone : 'Europe/Berlin');
        } catch (Exception $e) {
            $tz = new DateTimeZone('Europe/Berlin');
        }
        return (new DateTime('@' . $ts))->setTimezone($tz)->format($format);
    }

    /** Alte Sitzungsdateien löschen (z. B. täglich per Cron aufrufen). */
    public function cleanupSessions(int $maxAgeDays = 7): int
    {
        $n = 0;
        foreach (glob($this->dataDir() . '/sessions/*.json') ?: [] as $f) {
            if (filemtime($f) < time() - 86400 * $maxAgeDays && @unlink($f)) {
                $n++;
            }
        }
        return $n;
    }
}
