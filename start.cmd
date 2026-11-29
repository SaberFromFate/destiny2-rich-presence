@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Destiny 2 · Rich Presence
if not exist node_modules (
  echo Устанавливаю зависимости...
  call npm install
)
call npm start
if errorlevel 1 pause
