' Sigma Plus launcher (WorkBuddy gateway hosted).
' Previous version backup: same folder, *.vbs.bak-before-gateway
' Gateway logic lives in FD\launch-with-gateway.mjs: start gateway -> start Sigma -> stop owned gateway on exit.
' Every start rebuilds the host bundle first, otherwise dist/main.cjs keeps running old code.
' NOTE: keep this file pure ASCII. WSH parses script files as ANSI, so non-ASCII text breaks it.
Option Explicit

Dim fso, sh, base, launcher, nodeExe, logPath, buildLog, buildScript, buildCode

Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")

base = fso.GetParentFolderName(WScript.ScriptFullName)
launcher = "C:\Users\Landis\Desktop\FD\launch-with-gateway.mjs"
nodeExe = "node"

If Not fso.FileExists(launcher) Then
  MsgBox "Gateway launcher not found:" & vbCrLf & launcher, 16, "Sigma Plus"
  WScript.Quit 1
End If

logPath = sh.ExpandEnvironmentStrings("%TEMP%") & "\sigma-plus-gateway-launch.log"
buildLog = sh.ExpandEnvironmentStrings("%TEMP%") & "\sigma-plus-build.log"
sh.CurrentDirectory = base

' The host main process is a bundle (dist/main.cjs), so it must be rebuilt on every start.
' Plugins under .sigma-plus/plugins load TypeScript at runtime and need no build.
' Hidden window (0) and wait (True); on failure keep the previous bundle and show the log path.
buildScript = base & "\apps\desktop\build.mjs"
If fso.FileExists(buildScript) Then
  buildCode = sh.Run("cmd /c cd /d """ & base & "\apps\desktop"" && " & nodeExe & " build.mjs > """ & buildLog & """ 2>&1", 0, True)
  If buildCode <> 0 Then
    MsgBox "Build failed (exit " & buildCode & ")." & vbCrLf & "Starting with the previous bundle." & vbCrLf & vbCrLf & "Log: " & buildLog, 48, "Sigma Plus"
  End If
End If

' Wrap in cmd so output goes to the log file; hidden window (0), no wait (False).
sh.Run "cmd /c " & nodeExe & " """ & launcher & """ > """ & logPath & """ 2>&1", 0, False
