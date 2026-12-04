# FinDeependence WorkPulse - Windows foreground window probe.
# Long-running: reads one command per line on stdin ("win" or "url"), answers one
# JSON line on stdout. Uses Win32 for the window/process and UI Automation for the
# browser address bar (Chrome, Edge, Brave, Firefox, Opera, Vivaldi). Read-only:
# it never sends input to any window.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class FdWin {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
}
"@

$browsers = @('chrome', 'msedge', 'brave', 'firefox', 'opera', 'vivaldi', 'chromium')
$urlCache = @{}
$descCache = @{}
$editCond = New-Object System.Windows.Automation.PropertyCondition(
  [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
  [System.Windows.Automation.ControlType]::Edit)

function Get-BrowserUrl([IntPtr]$h) {
  try {
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($h)
    $edit = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $editCond)
    if ($null -eq $edit) { return $null }
    $pattern = $null
    if ($edit.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) {
      return $pattern.Current.Value
    }
  } catch { }
  return $null
}

while ($true) {
  $cmd = [Console]::In.ReadLine()
  if ($null -eq $cmd -or $cmd -eq 'exit') { break }
  $out = @{ ok = $false }
  try {
    $h = [FdWin]::GetForegroundWindow()
    if ($h -eq [IntPtr]::Zero) { $out = @{ ok = $true; app = $null } }
    else {
      $len = [FdWin]::GetWindowTextLength($h)
      $sb = New-Object System.Text.StringBuilder ([Math]::Max(1, $len + 1))
      [void][FdWin]::GetWindowText($h, $sb, $sb.Capacity)
      $title = $sb.ToString()
      [uint32]$procId = 0
      [void][FdWin]::GetWindowThreadProcessId($h, [ref]$procId)
      $name = $null; $desc = $null
      try {
        $p = [System.Diagnostics.Process]::GetProcessById([int]$procId)
        $name = $p.ProcessName
        if ($descCache.ContainsKey($name)) { $desc = $descCache[$name] }
        else {
          try { $desc = $p.MainModule.FileVersionInfo.FileDescription } catch { $desc = $null }
          $descCache[$name] = $desc
        }
      } catch { $name = 'unknown' }
      $url = $null
      if ($cmd -eq 'url' -and $name -and ($browsers -contains $name.ToLower())) {
        $key = "$h|$title"
        if ($urlCache.ContainsKey($key)) { $url = $urlCache[$key] }
        else {
          $url = Get-BrowserUrl $h
          if ($urlCache.Count -gt 300) { $urlCache.Clear() }
          $urlCache[$key] = $url
        }
      }
      $out = @{ ok = $true; app = $name; desc = $desc; title = $title; url = $url; pid = $procId }
    }
  } catch {
    $out = @{ ok = $false; error = $_.Exception.Message }
  }
  [Console]::Out.WriteLine(($out | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
}
