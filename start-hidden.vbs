' Запуск присутствия без окна (только движок, без интерфейса).
' Для автозапуска положите ярлык на этот файл в shell:startup.
Option Explicit
Dim shell, fso, folder
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
folder = fso.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = folder
shell.Run "node """ & folder & "\src\index.js""", 0, False
