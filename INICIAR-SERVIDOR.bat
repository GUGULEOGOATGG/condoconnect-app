@echo off
chcp 65001 >nul
rem CondoConnect: liga o banco e o site do XAMPP e abre um tunel do Cloudflare para o app.
rem Dois cliques neste arquivo. Deixe a janela aberta enquanto usar o app.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\servidor-windows.ps1" %*
pause
