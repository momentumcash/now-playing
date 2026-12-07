@echo off
REM Windows: double-click to start Now Playing (opens in your browser).
pushd "%~dp0" || exit /b 1
where py >/dev/null 2>nul
if %errorlevel%==0 (py -3 server.py %*) else (python server.py %*)
popd
pause
