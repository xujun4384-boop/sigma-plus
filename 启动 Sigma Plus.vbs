' Sigma Plus dev launcher.
' Builds the desktop bundles quietly, then starts Electron without any console window.
Option Explicit

Dim fso, sh, base, appDir, electron, logPath, rc

Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")

base = fso.GetParentFolderName(WScript.ScriptFullName)
appDir = base & "\apps\desktop"
electron = base & "\node_modules\electron\dist\electron.exe"

If Not fso.FileExists(electron) Then
  MsgBox "Electron not found." & vbCrLf & "Run npm install in: " & base, 16, "Sigma Plus"
  WScript.Quit 1
End If

sh.CurrentDirectory = appDir
logPath = sh.ExpandEnvironmentStrings("%TEMP%") & "\sigma-plus-build.log"

' Rebuild main/preload first. If it fails, still start with the previous build
' and point at the log instead of keeping the user waiting on a hidden window.
rc = sh.Run("cmd /c node build.mjs > """ & logPath & """ 2>&1", 0, True)
If rc <> 0 Then
  MsgBox "Build failed (exit " & rc & ")." & vbCrLf & "Starting with the previous build." & vbCrLf & vbCrLf & "Log: " & logPath, 48, "Sigma Plus"
End If

' electron.exe is a GUI binary, so starting it directly never opens a console.
sh.Run """" & electron & """ .", 1, False
