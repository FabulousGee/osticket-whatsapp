<?php
/**
 * Lädt die FAQ-Einträge – aus der osTicket-Datenbank oder einer JSON-Datei –
 * und hält sie als JSON-Cache im data_dir vor.
 *
 * Ergebnis je Eintrag:
 *   ['id'=>int, 'question'=>string, 'answer'=>string (WhatsApp-formatiert),
 *    'keywords'=>string, 'category'=>string, 'category_id'=>int]
 */
class KbSource
{
    /** @var array */
    private $cfg;

    public function __construct(array $cfg)
    {
        $this->cfg = $cfg;
    }

    /** @return array<int,array> */
    public function load(bool $forceRefresh = false): array
    {
        $cacheFile = rtrim($this->cfg['data_dir'], '/\\') . '/kb-cache.json';
        $ttl = (int)($this->cfg['cache_ttl'] ?? 600);

        if (!$forceRefresh && is_file($cacheFile) && (time() - filemtime($cacheFile)) < $ttl) {
            $data = json_decode((string)file_get_contents($cacheFile), true);
            if (is_array($data)) {
                return $data;
            }
        }

        try {
            $entries = ($this->cfg['source'] ?? 'osticket') === 'json'
                ? $this->fromJson($this->cfg['json_file'])
                : $this->fromOsticket($this->cfg['osticket']);
        } catch (Throwable $e) {
            error_log('[faq-bot] FAQ konnten nicht geladen werden: ' . $e->getMessage());
            // Lieber einen veralteten Cache verwenden als gar nichts
            if (is_file($cacheFile)) {
                $data = json_decode((string)file_get_contents($cacheFile), true);
                if (is_array($data)) {
                    return $data;
                }
            }
            return [];
        }

        if (!is_dir(dirname($cacheFile))) {
            @mkdir(dirname($cacheFile), 0770, true);
        }
        file_put_contents($cacheFile, json_encode($entries, JSON_UNESCAPED_UNICODE), LOCK_EX);
        return $entries;
    }

    private function fromJson(string $file): array
    {
        $raw = json_decode((string)file_get_contents($file), true);
        if (!is_array($raw)) {
            throw new RuntimeException("JSON-Datei $file ist ungültig");
        }
        $out = [];
        foreach ($raw as $i => $r) {
            $out[] = [
                'id'          => (int)($r['id'] ?? $i + 1),
                'question'    => trim((string)$r['question']),
                'answer'      => self::htmlToWhatsApp((string)$r['answer']),
                'keywords'    => (string)($r['keywords'] ?? ''),
                'category'    => (string)($r['category'] ?? 'Allgemein'),
                'category_id' => (int)($r['category_id'] ?? crc32((string)($r['category'] ?? 'Allgemein')) % 100000),
            ];
        }
        return $out;
    }

    /**
     * Liest nur FAQ, die auch ein anonymer Besucher im Kundenportal sehen darf:
     *  - FAQ veröffentlicht (ispublished 1 = öffentlich, 2 = hervorgehoben)
     *  - Kategorie und alle übergeordneten Kategorien öffentlich (ispublic > 0)
     *  - keine osTicket-Plus-KB-Einschränkung auf Organisationen (Artikel oder Kategorie/Elternkategorie)
     */
    private function fromOsticket(array $c): array
    {
        // Läuft der Bot innerhalb von osTicket (WhatsApp-Webhook), wird dessen DB-Verbindung genutzt.
        // Sonst (z. B. test-cli.php) eine eigene PDO-Verbindung mit den Zugangsdaten aus der Konfiguration.
        if (function_exists('db_query') && defined('TABLE_PREFIX')) {
            $p = TABLE_PREFIX;
            $query = function (string $sql): array {
                if (!($res = db_query($sql))) {
                    throw new RuntimeException('osTicket-DB-Abfrage fehlgeschlagen: ' . $sql);
                }
                $rows = [];
                while ($r = db_fetch_array($res)) {
                    $rows[] = $r;
                }
                return $rows;
            };
        } else {
            $pdo = new PDO($c['dsn'], $c['user'], $c['password'], [
                PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
                PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            ]);
            $p = $c['table_prefix'] ?? 'ost_';
            $query = function (string $sql) use ($pdo): array {
                return $pdo->query($sql)->fetchAll();
            };
        }
        $p = preg_replace('/[^a-zA-Z0-9_]/', '', $p);
        $onlyPublic = $c['only_public'] ?? true;

        // Kategorien (für Eltern-Prüfung)
        $cats = [];
        foreach ($query("SELECT category_id, category_pid, ispublic, name FROM {$p}faq_category") as $r) {
            $cats[(int)$r['category_id']] = $r;
        }

        // osTicket-Plus: KB-Einschränkungen (ost_config, namespace "kbRestrictions", key "<x>.<a|c>.<id>")
        $restricted = ['a' => [], 'c' => []];
        if ($c['exclude_restricted'] ?? true) {
            try {
                $rt = (function_exists('db_query') ? '' : preg_replace('/[^a-zA-Z0-9_]/', '', $c['restrictions_table'] ?? '')) ?: $p . 'config';
                $st = $query("SELECT `key`, `value` FROM `$rt` WHERE namespace = 'kbRestrictions'");
                foreach ($st as $r) {
                    $k = explode('.', $r['key']);
                    $v = json_decode((string)$r['value'], true);
                    if (isset($k[1], $k[2]) && isset($restricted[$k[1]]) && !empty($v['restrictToOrgs'])) {
                        $restricted[$k[1]][(int)$k[2]] = true;
                    }
                }
            } catch (Throwable $e) {
                // Keine Leserechte auf ost_config? Dann lieber gar nichts herausgeben.
                throw new RuntimeException('KB-Einschränkungen nicht lesbar (Leserecht auf ' . $rt . ' fehlt?): ' . $e->getMessage());
            }
        }

        $catAllowed = function (int $cid) use ($cats, $restricted, $onlyPublic): bool {
            for ($i = 0; $cid && $i < 100; $i++) {
                if (!isset($cats[$cid])) {
                    return false;
                }
                if ($onlyPublic && (int)$cats[$cid]['ispublic'] <= 0) {
                    return false;
                }
                if (isset($restricted['c'][$cid])) {
                    return false;
                }
                $cid = (int)$cats[$cid]['category_pid'];
            }
            return true;
        };

        $sql = "SELECT faq_id, category_id, question, answer, keywords FROM {$p}faq"
             . ($onlyPublic ? ' WHERE ispublished > 0' : '');
        $out = [];
        foreach ($query($sql) as $r) {
            $id = (int)$r['faq_id'];
            $cid = (int)$r['category_id'];
            if (isset($restricted['a'][$id]) || !$catAllowed($cid)) {
                continue;
            }
            $out[] = [
                'id'          => $id,
                'question'    => trim(html_entity_decode(strip_tags((string)$r['question']), ENT_QUOTES | ENT_HTML5, 'UTF-8')),
                'answer'      => self::htmlToWhatsApp((string)$r['answer']),
                'keywords'    => (string)$r['keywords'],
                'category'    => (string)($cats[$cid]['name'] ?? 'Allgemein'),
                'category_id' => $cid,
            ];
        }
        return $out;
    }

    /** osTicket-HTML in WhatsApp-Text (*fett*, _kursiv_, Listen, Links) umwandeln. */
    public static function htmlToWhatsApp(string $html): string
    {
        $s = str_replace(["\r\n", "\r"], "\n", $html);
        $s = preg_replace('/\s*\n\s*/', ' ', $s);                       // HTML-Umbrüche sind bedeutungslos
        $s = preg_replace('#<(script|style)\b.*?</\1>#is', '', $s);
        $s = preg_replace('#<img\b[^>]*>#i', '', $s);
        $s = preg_replace_callback('#<a\b[^>]*href=["\']([^"\']+)["\'][^>]*>(.*?)</a>#is', function ($m) {
            $text = trim(strip_tags($m[2]));
            $url = html_entity_decode($m[1], ENT_QUOTES | ENT_HTML5, 'UTF-8');
            if (stripos($url, 'mailto:') === 0) {
                $url = substr($url, 7);
            }
            return ($text === '' || $text === $url) ? $url : "$text ($url)";
        }, $s);
        $s = preg_replace('#<(b|strong)\b[^>]*>\s*(.*?)\s*</\1>#is', '*$2*', $s);
        $s = preg_replace('#<(i|em)\b[^>]*>\s*(.*?)\s*</\1>#is', '_$2_', $s);
        $s = preg_replace('#<(s|strike|del)\b[^>]*>\s*(.*?)\s*</\1>#is', '~$2~', $s);
        $s = preg_replace_callback('#<ol\b[^>]*>(.*?)</ol>#is', function ($m) {
            $n = 0;
            return preg_replace_callback('#<li\b[^>]*>#i', function () use (&$n) {
                return "\n" . (++$n) . '. ';
            }, $m[1]) . '</ol>';
        }, $s);
        $s = preg_replace('#<li\b[^>]*>#i', "\n• ", $s);
        $s = preg_replace('#<br\s*/?>#i', "\n", $s);
        $s = preg_replace('#</(p|div|h[1-6]|ul|ol|table|tr|blockquote)>#i', "\n\n", $s);
        $s = preg_replace('#</t[dh]>#i', '  ', $s);
        $s = strip_tags($s);
        $s = html_entity_decode($s, ENT_QUOTES | ENT_HTML5, 'UTF-8');
        $s = str_replace("\xC2\xA0", ' ', $s);                         // &nbsp;
        $s = preg_replace('/[ \t]+/', ' ', $s);
        $s = preg_replace('/ *\n */', "\n", $s);
        $s = preg_replace('/\n{3,}/', "\n\n", $s);
        return trim($s);
    }
}
