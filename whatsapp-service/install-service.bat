@echo off
REM WhatsApp Service - NSSM Installation Script
REM Muss als Administrator ausgefuehrt werden

set SERVICE_NAME=WhatsAppOsTicket
set "SERVICE_DIR=%~dp0"
REM %~dp0 enthaelt einen trailing Backslash. Wenn der in "..." landet,
REM erzeugt das in CMD die Sequenz '\"', die NSSM/CMD als Escape sehen
REM und das schliessende Anfuehrungszeichen verschlucken - AppDirectory
REM bekam dadurch ein verirrtes " ans Ende und der Dienst startete mit
REM "Pfad nicht gefunden". Trailing Backslash konsistent abschneiden.
if "%SERVICE_DIR:~-1%"=="\" set "SERVICE_DIR=%SERVICE_DIR:~0,-1%"

REM Node-Executable als absoluten Pfad ermitteln. NSSM laeuft unter LocalSystem
REM mit moeglicherweise reduziertem PATH - ein blosses "node" wird dann nicht
REM gefunden und der Dienst startet stumm (stdout/stderr bleiben leer).
set "NODE_PATH="
for /f "delims=" %%i in ('where node 2^>nul') do (
    if not defined NODE_PATH set "NODE_PATH=%%i"
)
if not defined NODE_PATH (
    echo FEHLER: node.exe nicht im PATH gefunden!
    echo Bitte Node.js installieren oder Pfad zu node.exe hier manuell setzen:
    echo   set "NODE_PATH=C:\Program Files\nodejs\node.exe"
    pause
    exit /b 1
)

REM Junction/Symlink (z.B. von nvm-windows) aufloesen. NSSM kann unter
REM LocalSystem mit nvm4w-Junctions Probleme haben - lieber direkt auf die
REM tatsaechliche Node-Version zeigen.
for /f "usebackq delims=" %%r in (`powershell -NoProfile -Command "$i=(Get-Item '%NODE_PATH%' -Force);if($i.Target){Join-Path $i.Target 'node.exe' -Resolve -ErrorAction SilentlyContinue}else{'%NODE_PATH%'}" 2^>nul`) do (
    set "NODE_REAL=%%r"
)
if defined NODE_REAL if not "%NODE_REAL%"=="%NODE_PATH%" (
    echo Hinweis: Junction erkannt - aufgeloest auf: %NODE_REAL%
    set "NODE_PATH=%NODE_REAL%"
)
echo Node-Executable: %NODE_PATH%

REM Warnen bei nvm-windows-Pfaden - hier helfen ACLs auf SYSTEM oder ein
REM Standalone-Node-Installer.
echo %NODE_PATH% | findstr /i "nvm4w nvm-windows" >nul
if %ERRORLEVEL% equ 0 (
    echo.
    echo WARNUNG: Node aus nvm-Installation. Bei Service-Problemen ggf.:
    echo   icacls "%NODE_PATH:~0,3%nvm4w" /grant "SYSTEM:(OI)(CI)RX" /t
    echo oder ein Standalone-Node installieren ^(C:\Program Files\nodejs^).
    echo.
)

REM LOG_DIR aus .env lesen, falls dort gesetzt (gleiche Quelle wie die Node-App).
REM Sonst Default: SERVICE_DIR\logs
set "LOG_DIR="
if exist "%SERVICE_DIR%\.env" (
    for /f "usebackq tokens=1,* delims==" %%a in ("%SERVICE_DIR%\.env") do (
        if /i "%%a"=="LOG_DIR" set "LOG_DIR=%%b"
    )
)
if "%LOG_DIR%"=="" set "LOG_DIR=%SERVICE_DIR%\logs"
REM Gleiche Falle wie bei SERVICE_DIR - falls Operator in .env trailing
REM Backslash mitgegeben hat, abschneiden.
if "%LOG_DIR:~-1%"=="\" set "LOG_DIR=%LOG_DIR:~0,-1%"

echo ============================================
echo WhatsApp Service Installation
echo ============================================
echo.

REM Pruefe ob NSSM verfuegbar ist
where nssm >nul 2>nul
if %ERRORLEVEL% neq 0 (
    echo FEHLER: nssm nicht gefunden!
    echo Bitte nssm installieren und zum PATH hinzufuegen.
    echo Download: https://nssm.cc/download
    pause
    exit /b 1
)

REM Pruefe ob als Admin ausgefuehrt
net session >nul 2>&1
if %ERRORLEVEL% neq 0 (
    echo FEHLER: Bitte als Administrator ausfuehren!
    pause
    exit /b 1
)

REM Log-Verzeichnis erstellen
if not exist "%LOG_DIR%" mkdir "%LOG_DIR%"

echo Service Name: %SERVICE_NAME%
echo Verzeichnis: %SERVICE_DIR%
echo Log-Verzeichnis: %LOG_DIR%
echo.

REM Entferne existierenden Service falls vorhanden
nssm stop %SERVICE_NAME% >nul 2>&1
nssm remove %SERVICE_NAME% confirm >nul 2>&1

REM Installiere Service - absoluter Pfad zum Index-File, NICHT relativ.
REM (AppDirectory wird zwar gesetzt, aber bei mancher NSSM-Version ist die
REM Reihenfolge ungluecklich - lieber gleich absolut.)
echo Installiere Service...
nssm install %SERVICE_NAME% "%NODE_PATH%" "%SERVICE_DIR%\src\index.js"

REM Konfiguriere Service
nssm set %SERVICE_NAME% AppDirectory "%SERVICE_DIR%"
REM Stdout/Stderr ueber NSSM nur als Fallback - die App schreibt selbst
REM persistent in logs/whatsapp-service-YYYY-MM-DD.log und logs/connection-events.log
REM Wichtig: KEIN AppRotateOnline, sonst verliert man bei Service-Restart
REM die NSSM-Logs (umbenannt zu *.<timestamp>.log) und das Tageslog wird
REM dadurch nicht ersetzt - aber die zwei NSSM-Logs sollen klar verfolgbar bleiben.
nssm set %SERVICE_NAME% AppStdout "%LOG_DIR%\service-stdout.log"
nssm set %SERVICE_NAME% AppStderr "%LOG_DIR%\service-stderr.log"
REM Disposition 4 = OPEN_ALWAYS = append (nicht truncate)
nssm set %SERVICE_NAME% AppStdoutCreationDisposition 4
nssm set %SERVICE_NAME% AppStderrCreationDisposition 4
REM Groessen-basierte Rotation aktiv, ABER nicht bei Restart - so bleiben
REM die Logs nach einem Service-Crash unveraendert lesbar.
nssm set %SERVICE_NAME% AppRotateFiles 1
nssm set %SERVICE_NAME% AppRotateOnline 0
nssm set %SERVICE_NAME% AppRotateSeconds 0
REM 2 MB - gleiche Groessenordnung wie die App-eigene Rotation (LOG_MAX_FILE_MB),
REM damit das Log-Verzeichnis insgesamt kalkulierbar bleibt.
nssm set %SERVICE_NAME% AppRotateBytes 2097152
nssm set %SERVICE_NAME% Description "WhatsApp Integration Service for osTicket"
nssm set %SERVICE_NAME% Start SERVICE_AUTO_START
nssm set %SERVICE_NAME% AppExit Default Restart
nssm set %SERVICE_NAME% AppRestartDelay 5000

echo.
echo ============================================
echo Service installiert!
echo ============================================
echo.
echo Befehle:
echo   nssm start %SERVICE_NAME%    - Service starten
echo   nssm stop %SERVICE_NAME%     - Service stoppen
echo   nssm restart %SERVICE_NAME%  - Service neustarten
echo   nssm status %SERVICE_NAME%   - Status anzeigen
echo   nssm edit %SERVICE_NAME%     - Konfiguration bearbeiten
echo.
echo Logs: %LOG_DIR%
echo.

set /p START_NOW="Service jetzt starten? (j/n): "
if /i "%START_NOW%"=="j" (
    nssm start %SERVICE_NAME%
    echo Service gestartet!
    nssm status %SERVICE_NAME%
)

echo.
pause
