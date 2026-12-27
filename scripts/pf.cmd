@echo off
rem pf postiz [commande] [options], depuis PowerShell ou cmd.
rem Projet dans WSL (\\wsl.localhost\...) : la commande s'execute dans WSL.
rem Projet sur un disque Windows : elle utilise le Node.js de Windows.
setlocal
set "HERE=%~dp0"
if "%HERE:~0,2%"=="\\" goto wsl
where node >nul 2>nul
if errorlevel 1 (
  echo Erreur : Node.js est introuvable. https://nodejs.org 1>&2
  exit /b 10
)
node "%HERE%pipeline.mjs" %*
exit /b %errorlevel%

:wsl
for /f "tokens=1,2,* delims=\" %%a in ("%HERE%") do (
  set "DISTRO=%%b"
  set "REST=%%c"
)
set "REST=%REST:\=/%"
wsl.exe -d "%DISTRO%" --cd / -- bash "/%REST%pf" %*
exit /b %errorlevel%
