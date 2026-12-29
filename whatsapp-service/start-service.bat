@echo off
REM WhatsApp Service Wrapper Script
REM Fuer Verwendung mit NSSM oder direktem Start

cd /d "%~dp0"

REM Lade Umgebungsvariablen aus .env falls vorhanden
if exist .env (
    for /f "usebackq tokens=1,* delims==" %%a in (".env") do (
        set "%%a=%%b"
    )
)

REM Standard Log-Verzeichnis falls nicht gesetzt
if "%LOG_DIR%"=="" set "LOG_DIR=%~dp0logs"

REM Trailing Backslash entfernen (vermeidet \"-Escape-Falle in "...")
if "%LOG_DIR:~-1%"=="\" set "LOG_DIR=%LOG_DIR:~0,-1%"

REM Log-Verzeichnis erstellen falls nicht vorhanden
if not exist "%LOG_DIR%" mkdir "%LOG_DIR%"

REM Timestamp fuer Log-Datei
for /f "tokens=2 delims==" %%I in ('wmic os get localdatetime /value') do set datetime=%%I
set "DATE=%datetime:~0,4%-%datetime:~4,2%-%datetime:~6,2%"

REM Node.js starten - die App schreibt selbst persistent nach
REM   %LOG_DIR%\whatsapp-service-YYYY-MM-DD.log
REM   %LOG_DIR%\connection-events.log
REM Hier nur stdout/stderr nochmal als Wrapper-Log mitschneiden, getrennter
REM Dateiname damit es nicht mit dem App-Tageslog kollidiert.
node src/index.js >> "%LOG_DIR%\wrapper-%DATE%.log" 2>&1
