<?php
/**
 * Konsolentest für den FAQ-Bot.
 *
 *   php test-cli.php "Wie setze ich mein Passwort zurück?"   eine Frage: Trefferliste + Bot-Antwort
 *   php test-cli.php                                          Dialog (wie WhatsApp), Ende mit "exit"
 *   php test-cli.php --json  ...                              mit sample-faq.json statt osTicket-DB
 *   php test-cli.php --refresh ...                            FAQ-Cache neu laden
 *   php test-cli.php --dump                                   alle geladenen FAQ anzeigen
 */
require __DIR__ . '/FaqBot.php';

if (PHP_SAPI !== 'cli') {
    exit("Nur für die Konsole.\n");
}

$args = array_slice($argv, 1);
$cfg = FaqBot::loadConfig();
if (empty($cfg['session_salt'])) { $cfg['session_salt'] = 'test-cli'; }
if (empty($cfg['data_dir'])) { $cfg['data_dir'] = __DIR__ . '/data'; }
$cfg['data_dir'] = __DIR__ . '/data/test';   // Testdaten immer lokal und getrennt halten
$cfg['enabled'] = true;

if (in_array('--json', $args, true)) {
    $cfg['source'] = 'json';
}
if (in_array('--refresh', $args, true) || in_array('--json', $args, true)) {
    @unlink($cfg['data_dir'] . '/kb-cache.json');
}
$dump = in_array('--dump', $args, true);
$args = array_values(array_filter($args, function ($a) { return strpos($a, '--') !== 0; }));

$bot = new FaqBot($cfg);
$matcher = $bot->matcher();
fwrite(STDERR, sprintf("Quelle: %s – %d FAQ geladen (Konfig: %s)\n\n", $cfg['source'], $matcher->count(), (is_file(__DIR__ . '/config.local.php') ? 'config.defaults.php + config.local.php' : 'config.defaults.php')));

if ($dump) {
    foreach ((new KbSource($cfg))->load() as $e) {
        printf("#%d [%s] %s\n%s\n\n", $e['id'], $e['category'], $e['question'], $e['answer']);
    }
    exit;
}

$show = function (string $q) use ($bot, $matcher, $cfg) {
    foreach ($matcher->search($q, 5) as $i => $h) {
        $mark = $h['confidence'] >= $cfg['threshold_answer'] ? '✔' : ($h['confidence'] >= $cfg['threshold_suggest'] ? '?' : ' ');
        printf("  %s %d. Konfidenz %.2f  BM25 %5.2f  #%d %s\n", $mark, $i + 1, $h['confidence'], $h['score'], $h['entry']['id'], $h['entry']['question']);
    }
    $r = $bot->handle('cli-test', $q);
    echo "\n--- Bot ---\n" . ($r['reply'] === null ? '(keine Antwort)' : str_replace('{ticket_number}', '123456', $r['reply'])) . "\n-----------\n\n";
    if ($r['handover']) {
        echo "=== ÜBERGABE → Ticket würde angelegt ===\nBetreff: WhatsApp: {$r['subject']}\n\n{$r['transcript']}\n========================================\n\n";
        $bot->handoverDone('cli-test');
    }
};

if ($args) {
    $show(implode(' ', $args));
    exit;
}

echo "Dialogmodus – Fragen eingeben, 'exit' beendet.\n\n";
while (true) {
    echo '> ';
    $line = fgets(STDIN);
    if ($line === false || trim($line) === 'exit') {
        break;
    }
    if (trim($line) !== '') {
        $show(trim($line));
    }
}
