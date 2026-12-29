<?php
/**
 * Baut dist/osticket-whatsapp.phar (Plugin inkl. FAQ-Bot).
 *
 * Aufruf: php -d phar.readonly=0 build-phar.php
 */
$source = __DIR__ . '/osticket-plugin/whatsapp';
$target = __DIR__ . '/dist/osticket-whatsapp.phar';

// Lokale Konfiguration und Laufzeitdaten dürfen nie ins Paket.
$exclude = '#^faqbot/(config\.local\.php|data/)#';

if (!is_dir(dirname($target))) {
    mkdir(dirname($target));
}
if (file_exists($target)) {
    unlink($target);
}

$phar = new Phar($target);
$phar->startBuffering();
$files = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($source, FilesystemIterator::SKIP_DOTS));
foreach ($files as $file) {
    $name = str_replace('\\', '/', substr($file->getPathname(), strlen($source) + 1));
    if (preg_match('/\.(php|json|sql)$/', $name) && !preg_match($exclude, $name)) {
        $phar->addFile($file->getPathname(), $name);
        echo "  $name\n";
    }
}
$phar->setStub('<?php __HALT_COMPILER();');
$phar->setSignatureAlgorithm(Phar::SHA256);
$phar->stopBuffering();

echo basename($target), ': ', count($phar), " Dateien\n";
