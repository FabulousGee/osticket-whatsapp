<?php
/**
 * Sucht zu einer Frage die passenden FAQ-Einträge – ohne KI, in reinem PHP.
 *
 *  - BM25 über die Felder Frage (×3), Keywords (×2), Kategorie (×1) und Antwort (×1)
 *  - deutscher Stemmer (CISTEM), Stoppwörter, Synonyme
 *  - Tippfehler-Toleranz (Levenshtein) und Wortteile/Komposita ("Druckertreiber" ↔ "Drucker")
 *  - Konfidenz 0..1 = 70 % gewichtete Abdeckung der Suchwörter + 30 % Trigramm-Ähnlichkeit zur Frage
 */
class FaqMatcher
{
    private const FIELDS = ['question' => 3.0, 'keywords' => 2.0, 'category' => 1.0, 'answer' => 1.0];
    private const K1 = 1.2;
    private const B  = 0.6;

    private const STOPWORDS = [
        'a','ab','aber','alle','allem','allen','aller','alles','als','also','am','an','ander','andere','anderen','auch','auf','aus',
        'bei','beim','bin','bis','bist','bitte','da','dabei','dafür','damit','dann','das','dass','daß','de','dein','deine','dem','den',
        'denn','der','des','dich','die','dies','diese','diesem','diesen','dieser','dieses','dir','doch','dort','du','durch','ein',
        'eine','einem','einen','einer','eines','er','es','etwas','euch','euer','eure','für','gibt','hab','habe','haben','hallo','hat',
        'hatte','hi','hier','ich','ihr','ihre','im','in','ins','ist','ja','jetzt','kann','kein','keine','man','mal','mein','meine',
        'meinem','meinen','meiner','mich','mir','mit','muss','nach','nicht','noch','nun','nur','ob','oder','ohne','sehr','sein',
        'sich','sie','sind','so','soll','um','und','uns','unser','unsere','unter','vom','von','vor','war','was','weil','welche',
        'welcher','welches','wenn','wer','werde','werden','wie','wieso','wir','wird','wo','woher','wohin','zu','zum','zur','über',
        'eigentlich','gerne','gern','danke','frage','fragen','moin','servus','guten','tag','morgen','abend','geht','gehts','klappt',
    ];

    /** @var array */ private $entries;
    /** @var array */ private $synonyms;
    /** @var array<int,array<string,array<string,int>>> doc => field => term => tf */
    private $tf = [];
    /** @var array<int,float> */ private $docLen = [];
    /** @var float */ private $avgLen = 1.0;
    /** @var array<string,int> */ private $df = [];
    /** @var array<int,string> normalisierte Fragen für Trigramme */
    private $normQuestion = [];
    /** @var array<string,float> */ private $stemCache = [];

    public function __construct(array $entries, array $synonyms = [])
    {
        $this->entries = array_values($entries);
        $this->synonyms = [];
        foreach ($synonyms as $k => $v) {
            $this->synonyms[mb_strtolower($k, 'UTF-8')] = mb_strtolower($v, 'UTF-8');
        }
        $this->buildIndex();
    }

    public function count(): int
    {
        return count($this->entries);
    }

    /**
     * @return array<int,array{entry:array,confidence:float,score:float}> beste zuerst
     */
    public function search(string $query, int $limit = 5): array
    {
        $qTerms = array_values(array_unique($this->terms($query)));
        if (!$qTerms || !$this->entries) {
            return [];
        }
        $n = count($this->entries);
        $maxIdf = $this->idf(0);

        // Suchwörter auf Wörter des Index abbilden (exakt / Tippfehler / Wortteil)
        $expanded = [];
        foreach ($qTerms as $qt) {
            $expanded[$qt] = $this->expand($qt);
        }

        $results = [];
        for ($d = 0; $d < $n; $d++) {
            $score = 0.0;
            $covered = 0.0;
            $total = 0.0;
            foreach ($expanded as $qt => $cands) {
                $qIdf = $cands ? max(array_map(function ($c) { return $this->idf($this->df[$c[0]]); }, $cands)) : $maxIdf;
                $total += $qIdf;
                $bestCover = 0.0;
                $bestTerm = 0.0;
                foreach ($cands as [$term, $factor]) {
                    $wtf = 0.0;
                    $fieldCover = 0.0;
                    foreach (self::FIELDS as $f => $w) {
                        $t = $this->tf[$d][$f][$term] ?? 0;
                        if ($t) {
                            $wtf += $w * $t;
                            $fc = ($f === 'question' || $f === 'keywords') ? 1.0 : ($f === 'answer' ? 0.6 : 0.5);
                            $fieldCover = max($fieldCover, $fc);
                        }
                    }
                    if ($wtf > 0) {
                        $norm = self::K1 * (1 - self::B + self::B * $this->docLen[$d] / $this->avgLen);
                        $bestTerm = max($bestTerm, $factor * $this->idf($this->df[$term]) * $wtf * (self::K1 + 1) / ($wtf + $norm));
                        $bestCover = max($bestCover, $factor * $fieldCover);
                    }
                }
                $score += $bestTerm;
                $covered += $qIdf * $bestCover;
            }
            if ($score <= 0) {
                continue;
            }
            $coverage = $total > 0 ? $covered / $total : 0.0;
            $tri = self::trigramSimilarity($this->normalizeForTrigram($query), $this->normQuestion[$d]);
            $results[] = [
                'entry'      => $this->entries[$d],
                'score'      => round($score, 3),
                'confidence' => round(min(1.0, 0.7 * $coverage + 0.3 * $tri), 3),
            ];
        }

        usort($results, function ($a, $b) {
            return [$b['confidence'], $b['score']] <=> [$a['confidence'], $a['score']];
        });
        return array_slice($results, 0, $limit);
    }

    // ------------------------------------------------------------------ Index

    private function buildIndex(): void
    {
        $sum = 0.0;
        foreach ($this->entries as $d => $e) {
            $seen = [];
            $len = 0.0;
            foreach (self::FIELDS as $f => $w) {
                $terms = $this->terms((string)($e[$f] ?? ''));
                $this->tf[$d][$f] = array_count_values($terms);
                $len += $w * count($terms);
                foreach ($terms as $t) {
                    $seen[$t] = true;
                }
            }
            foreach (array_keys($seen) as $t) {
                $this->df[$t] = ($this->df[$t] ?? 0) + 1;
            }
            $this->docLen[$d] = $len;
            $sum += $len;
            $this->normQuestion[$d] = $this->normalizeForTrigram((string)$e['question']);
        }
        $this->avgLen = $this->entries ? max(1.0, $sum / count($this->entries)) : 1.0;
    }

    private function idf(int $df): float
    {
        $n = count($this->entries);
        return log(1 + ($n - $df + 0.5) / ($df + 0.5));
    }

    /** @return array<int,array{0:string,1:float}> */
    private function expand(string $qt): array
    {
        if (isset($this->df[$qt])) {
            return [[$qt, 1.0]];
        }
        $out = [];
        $ql = strlen($qt);
        foreach ($this->df as $term => $_) {
            $tl = strlen($term);
            // Tippfehler
            if ($ql >= 4 && abs($ql - $tl) <= 2) {
                $maxDist = $ql >= 8 ? 2 : 1;
                if (levenshtein($qt, $term) <= $maxDist) {
                    $out[] = [$term, 0.8];
                    continue;
                }
            }
            // Wortteile / Komposita (mind. 4 Zeichen, Teil macht ≥ 40 % des längeren Worts aus)
            if ($ql >= 4 && $tl >= 4) {
                $short = $ql < $tl ? $qt : $term;
                $long  = $ql < $tl ? $term : $qt;
                if (strpos($long, $short) !== false && strlen($short) / strlen($long) >= 0.4) {
                    $out[] = [$term, 0.6];
                }
            }
        }
        usort($out, function ($a, $b) { return $b[1] <=> $a[1]; });
        return array_slice($out, 0, 5);
    }

    // ---------------------------------------------------------- Textaufbereitung

    /** @return string[] gestemmte Suchbegriffe ohne Stoppwörter */
    private function terms(string $text): array
    {
        $words = preg_split('/[^\p{L}\p{N}]+/u', mb_strtolower($text, 'UTF-8'), -1, PREG_SPLIT_NO_EMPTY);
        $out = [];
        foreach ($words as $w) {
            if (isset($this->synonyms[$w])) {
                foreach (preg_split('/\s+/', $this->synonyms[$w]) as $s) {
                    $out[] = $this->stem($s);
                }
                continue;
            }
            if (in_array($w, self::STOPWORDS, true) || (mb_strlen($w, 'UTF-8') < 2 && !ctype_digit($w))) {
                continue;
            }
            $out[] = $this->stem($w);
        }
        return $out;
    }

    private function stem(string $w): string
    {
        if (!isset($this->stemCache[$w])) {
            $this->stemCache[$w] = self::cistem($w);
        }
        return $this->stemCache[$w];
    }

    private function normalizeForTrigram(string $text): string
    {
        $words = preg_split('/[^\p{L}\p{N}]+/u', mb_strtolower($text, 'UTF-8'), -1, PREG_SPLIT_NO_EMPTY);
        $words = array_filter($words, function ($w) { return !in_array($w, self::STOPWORDS, true); });
        return implode(' ', $words);
    }

    private static function trigramSimilarity(string $a, string $b): float
    {
        $ta = self::trigrams($a);
        $tb = self::trigrams($b);
        if (!$ta || !$tb) {
            return 0.0;
        }
        $common = count(array_intersect_key($ta, $tb));
        return 2 * $common / (count($ta) + count($tb));
    }

    private static function trigrams(string $s): array
    {
        $s = '  ' . $s . ' ';
        $chars = preg_split('//u', $s, -1, PREG_SPLIT_NO_EMPTY);
        $out = [];
        for ($i = 0, $n = count($chars) - 2; $i < $n; $i++) {
            $out[$chars[$i] . $chars[$i + 1] . $chars[$i + 2]] = true;
        }
        return $out;
    }

    /**
     * CISTEM-Stemmer (Weissweiler & Fraser 2017), Variante ohne Groß-/Kleinschreibung.
     * Umlaute werden aufgelöst: "Drucker", "Druckers", "drucken" → "druck".
     */
    public static function cistem(string $word): string
    {
        $word = mb_strtolower($word, 'UTF-8');
        $word = strtr($word, ['ü' => 'u', 'ö' => 'o', 'ä' => 'a', 'ß' => 'ss']);
        $word = preg_replace('/^ge(.{4,})/', '$1', $word);
        $word = strtr($word, ['sch' => '$', 'ei' => '%', 'ie' => '&']);
        $word = preg_replace('/(.)\1/', '$1*', $word);
        while (strlen($word) > 3) {
            if (strlen($word) > 5 && preg_match('/(e[mr]|nd)$/', $word)) {
                $word = substr($word, 0, -2);
                continue;
            }
            if (preg_match('/[tesn]$/', $word)) {
                $word = substr($word, 0, -1);
                continue;
            }
            break;
        }
        $word = preg_replace('/(.)\*/', '$1$1', $word);
        return strtr($word, ['$' => 'sch', '%' => 'ei', '&' => 'ie']);
    }
}
