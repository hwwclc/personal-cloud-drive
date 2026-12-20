' ============================================================
'  Personal Cloud Drive - desktop launcher wrapper
'  Hides the console window and delegates to desktop-launcher.js
'
'  The project path is derived from this script's own location,
'  so no machine-specific path is embedded in this file.
'
'  Node runtime lookup order:
'    1. scripts\firewall-nodes.txt  - runtimes with a Windows Firewall
'       inbound allow rule (these are what make LAN access work)
'    2. %NODE_FIREWALL_ALLOWED%    - explicit override
'    3. node.exe found on PATH
'
'  The runtime picked here only needs to RUN the launcher script;
'  the launcher itself chooses the runtime that actually serves
'  traffic, so LAN access works as expected.
' ============================================================
Option Explicit

Dim shell, fso, root, nodeExe, cmd, workDir, launcher, listFile, f, line
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

' 由脚本自身位置推导项目根目录，不在文件里写死任何本机路径。
' 本脚本位于 <root>\scripts\desktop-launcher.vbs，向上两级即项目根。
root = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))

launcher = root & "\scripts\desktop-launcher.js"
listFile = root & "\scripts\firewall-nodes.txt"

If Not fso.FileExists(launcher) Then
    MsgBox "Personal Cloud Drive launcher not found:" & vbCrLf & launcher, _
           vbCritical, "Personal Cloud Drive"
    WScript.Quit 1
End If

nodeExe = ""

' --- 1. Prefer a runtime with a firewall inbound allow rule ---
' TristateTrue (-1) = Unicode (UTF-16LE), required for paths that
' contain non-ASCII characters such as a Chinese user name.
If fso.FileExists(listFile) Then
    Set f = fso.OpenTextFile(listFile, 1, False, -1)
    Do Until f.AtEndOfStream
        line = Trim(f.ReadLine)
        If Len(line) > 0 Then
            If fso.FileExists(line) Then
                nodeExe = line
                Exit Do
            End If
        End If
    Loop
    f.Close
End If

' --- 2. Explicit override ---
If Len(nodeExe) = 0 Then
    Dim override
    override = shell.ExpandEnvironmentStrings("%NODE_FIREWALL_ALLOWED%")
    If Len(override) > 0 And fso.FileExists(override) Then
        nodeExe = override
    End If
End If

' --- 3. Fall back to node.exe on PATH ---
If Len(nodeExe) = 0 Then
    Dim p, lines, i, cand
    p = shell.ExpandEnvironmentStrings("%PATH%")
    p = Replace(p, ";", vbCrLf)
    lines = Split(p, vbCrLf)
    For i = 0 To UBound(lines)
        cand = Trim(lines(i))
        If Len(cand) > 0 Then
            If fso.FileExists(cand & "\node.exe") Then
                nodeExe = cand & "\node.exe"
                Exit For
            End If
        End If
    Next
End If

If Len(nodeExe) = 0 Then
    MsgBox "Node.js runtime not found." & vbCrLf & vbCrLf & _
           "Install Node.js 18+ or set the NODE_FIREWALL_ALLOWED " & _
           "environment variable to a node.exe path.", _
           vbCritical, "Personal Cloud Drive"
    WScript.Quit 1
End If

workDir = root

' Default to "start" when the shortcut passes no argument.
Dim action
If WScript.Arguments.Count > 0 Then
    action = WScript.Arguments(0)
Else
    action = "start"
End If

' 0 = hidden window, False = do not wait for the child
cmd = """" & nodeExe & """ """ & launcher & """ " & action

shell.CurrentDirectory = workDir
shell.Run cmd, 0, False

WScript.Quit 0
