@echo off
cd /d "%~dp0"
title DiarioMaker - Servidor Local
echo =======================================================
echo    Iniciando DiarioMaker (Servidor Local + Navegador)
echo =======================================================
echo.

powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3000/api/health' -TimeoutSec 2; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }"
if %errorlevel%==0 (
  echo [OK] O servidor do DiarioMaker ja esta rodando na porta 3000!
  echo Abrindo o navegador em http://localhost:3000...
  start http://localhost:3000
  timeout /t 3 >nul
  exit /b 0
)

echo [1/2] Iniciando o servidor Node/Vite (aguardando ficar pronto antes de abrir o navegador)...
start "" /b powershell -NoProfile -Command "$deadline=(Get-Date).AddSeconds(60); while((Get-Date) -lt $deadline){ try { $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3000/api/health' -TimeoutSec 2; if ($r.StatusCode -eq 200) { Start-Process 'http://localhost:3000'; break } } catch {} Start-Sleep -Milliseconds 500 }"

echo [2/2] Mantendo servidor ativo em http://localhost:3000 (nao feche esta janela enquanto trabalha)...
echo.
call npm run dev
pause
