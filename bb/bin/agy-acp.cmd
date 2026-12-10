@echo off
rem Windows shim for bb's Antigravity ACP launcher; the logic is in agy-acp.mjs.
rem install.ps1 copies this to %USERPROFILE%\.local\bin, which is on PATH, so
rem bb's provider-acp setting can use the bare command "agy-acp" on every machine.
node "%USERPROFILE%\src\bb-setup\bb\bin\agy-acp.mjs" %*
exit /b %ERRORLEVEL%
