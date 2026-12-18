<#
.SYNOPSIS
Antigravity Windows 零依赖原生 CDP 汉化注入器（基于系统自带 PowerShell 5.1 + .NET ClientWebSocket）。
#>
param(
  [int]$Port = 19222,
  [int]$WaitSeconds = 30,
  [switch]$LaunchIfNeeded,
  [switch]$GuiAlert
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$rootDir = if (Test-Path (Join-Path $scriptDir 'overlay.js')) { $scriptDir } else { Split-Path -Parent $scriptDir }

function Find-AntigravityExe {
  $candidates = @(
    (Join-Path $env:LOCALAPPDATA 'Programs\Antigravity\Antigravity.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\antigravity\Antigravity.exe'),
    (Join-Path $env:ProgramFiles 'Antigravity\Antigravity.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'Antigravity\Antigravity.exe')
  )
  foreach ($p in $candidates) {
    if ($p -and (Test-Path $p)) { return $p }
  }
  $regPaths = @(
    'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
  )
  foreach ($rp in $regPaths) {
    try {
      $item = Get-ItemProperty $rp -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like '*Antigravity*' } | Select-Object -First 1
      if ($item -and $item.InstallLocation) {
        $exe = Join-Path $item.InstallLocation 'Antigravity.exe'
        if (Test-Path $exe) { return $exe }
      }
      if ($item -and $item.DisplayIcon) {
        $iconPath = ($item.DisplayIcon -split ',')[0].Trim('"')
        if ($iconPath -and (Test-Path $iconPath)) { return $iconPath }
      }
    } catch {}
  }
  return $null
}

function Test-CdpReady([int]$p) {
  try {
    $null = Invoke-RestMethod -Uri "http://127.0.0.1:$p/json/version" -TimeoutSec 2
    return $true
  } catch {
    return $false
  }
}

if ($LaunchIfNeeded) {
  if (Test-CdpReady $Port) {
    Write-Host "[Antigravity 中文启动器] 检测到调试端口 $Port 已就绪，正在挂载中文界面..."
    if ($exePath = Find-AntigravityExe) {
      # 激活已运行窗口，防止重复开多个后台监视器
    }
    $existingPidFile = Join-Path $env:TEMP 'antigravity-zh-cdp.pid'
    if (Test-Path $existingPidFile) {
      $oldPid = Get-Content $existingPidFile -ErrorAction SilentlyContinue
      if ($oldPid -and (Get-Process -Id ([int]$oldPid) -ErrorAction SilentlyContinue)) {
        exit 0
      }
    }
  } else {
    $running = Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue
    if ($running) {
      if ($GuiAlert) {
        Add-Type -AssemblyName System.Windows.Forms
        $ans = [System.Windows.Forms.MessageBox]::Show(
          "检测到 Antigravity 当前正在以原生英文模式运行。`r`n`r`n是否由启动器安全关闭原版窗口并重启为中文版？`r`n（点击「否」可保留当前窗口，稍后手动退出后再试）",
          'Antigravity 中文版',
          [System.Windows.Forms.MessageBoxButtons]::YesNo,
          [System.Windows.Forms.MessageBoxIcon]::Information
        )
        if ($ans -ne [System.Windows.Forms.DialogResult]::Yes) {
          exit 0
        }
        $running | ForEach-Object { $null = $_.CloseMainWindow() }
        $waited = 0
        while ((Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue) -and ($waited -lt 12)) {
          Start-Sleep -Milliseconds 500
          $waited += 1
        }
        if (Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue) {
          [System.Windows.Forms.MessageBox]::Show(
            'Antigravity 暂未完全退出，请手动从右下角系统托盘完全退出后再重新双击「Antigravity 中文版」。',
            'Antigravity 中文版',
            [System.Windows.Forms.MessageBoxButtons]::OK,
            [System.Windows.Forms.MessageBoxIcon]::Warning
          ) | Out-Null
          exit 1
        }
      } else {
        Write-Host '============================================================'
        Write-Host '检测到 Antigravity 当前正在运行（原生英文模式）。'
        Write-Host '请先完全退出 Antigravity（关闭窗口并右键系统托盘图标退出），'
        Write-Host '然后再重新双击本启动器，即可自动进入中文界面。'
        Write-Host '============================================================'
        exit 1
      }
    }

    $exePath = Find-AntigravityExe
    if (-not $exePath) {
      if ($GuiAlert) {
        Add-Type -AssemblyName System.Windows.Forms
        [System.Windows.Forms.MessageBox]::Show('未自动找到 Antigravity.exe，请确认已安装官方 Antigravity Desktop 客户端。', 'Antigravity 中文版') | Out-Null
      } else {
        Write-Host '未自动找到 Antigravity.exe，请确认已安装官方 Antigravity Desktop 客户端。'
      }
      exit 1
    }
    Write-Host "[Antigravity 中文启动器] 正在以原生应用启动 Antigravity（端口: $Port）..."
    Start-Process -FilePath $exePath -ArgumentList "--remote-debugging-port=$Port"
  }
  Set-Content -Path (Join-Path $env:TEMP 'antigravity-zh-cdp.pid') -Value $PID -Encoding ASCII
}

$overlaySrc = [System.IO.File]::ReadAllText((Join-Path $rootDir 'overlay.js'), [System.Text.Encoding]::UTF8)
$dictJson   = [System.IO.File]::ReadAllText((Join-Path $rootDir 'dict.json'), [System.Text.Encoding]::UTF8)

$payload = @"
(function(){
  if (!window.electronNative || !window.nativeStorage) {
    return { status: 'skipped-non-hub' };
  }
  var __mod = { exports: {} };
  (function(module, exports){
$overlaySrc
  })(__mod, __mod.exports);
  if (__mod.exports && typeof __mod.exports.installInBrowser === 'function') {
    return __mod.exports.installInBrowser($dictJson);
  }
  return { status: 'missing-installer' };
})();
"@

$preflightExpr = 'Boolean(typeof window !== "undefined" && window.electronNative && window.nativeStorage)'

function Test-IsHubTarget($t, [int]$cdpPort) {
  if (-not $t -or -not $t.webSocketDebuggerUrl) { return $false }
  if ($t.type -ne 'page' -and $t.type -ne 'webview') { return $false }
  try {
    $u = [Uri]$t.url
    if ($u.Scheme -ne 'http') { return $false }
    if ($u.Host -ne '127.0.0.1' -and $u.Host -ne 'localhost') { return $false }
    if ($u.IsDefaultPort -or $u.UserInfo) { return $false }

    $wu = [Uri]$t.webSocketDebuggerUrl
    if ($wu.Scheme -ne 'ws') { return $false }
    if ($wu.Host -ne '127.0.0.1' -and $wu.Host -ne 'localhost') { return $false }
    if ($wu.Port -ne $cdpPort) { return $false }
    if (-not $wu.AbsolutePath.StartsWith('/devtools/')) { return $false }
    return $true
  } catch {
    return $false
  }
}

function Send-WsJson([System.Net.WebSockets.ClientWebSocket]$ws, [hashtable]$obj) {
  $json = $obj | ConvertTo-Json -Compress -Depth 6
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
  $seg = New-Object System.ArraySegment[byte]($bytes, 0, $bytes.Length)
  $ws.SendAsync($seg, [System.Net.WebSockets.WebSocketMessageType]::Text, $true, [System.Threading.CancellationToken]::None).GetAwaiter().GetResult()
}

function Receive-WsJson([System.Net.WebSockets.ClientWebSocket]$ws) {
  $ms = New-Object System.IO.MemoryStream
  $buf = New-Object byte[] 65536
  do {
    $seg = New-Object System.ArraySegment[byte]($buf, 0, $buf.Length)
    $res = $ws.ReceiveAsync($seg, [System.Threading.CancellationToken]::None).GetAwaiter().GetResult()
    if ($res.MessageType -eq [System.Net.WebSockets.WebSocketMessageType]::Close) { return $null }
    if ($res.Count -gt 0) { $ms.Write($buf, 0, $res.Count) }
  } while (-not $res.EndOfMessage)
  $text = [System.Text.Encoding]::UTF8.GetString($ms.ToArray())
  return ($text | ConvertFrom-Json)
}

function Invoke-CdpCall($ctx, [string]$method, [hashtable]$params) {
  $ctx.Id += 1
  $reqId = $ctx.Id
  Send-WsJson $ctx.Ws @{ id = $reqId; method = $method; params = $params }
  while ($true) {
    $msg = Receive-WsJson $ctx.Ws
    if ($null -eq $msg) { return $null }
    if ($msg.PSObject.Properties['id'] -and [int]$msg.id -eq $reqId) { return $msg }
  }
}

Write-Host "[cdp-zh/win] 等待 Antigravity CDP 端口 127.0.0.1:$Port ..."
$deadline = (Get-Date).AddSeconds($WaitSeconds)
$everConnected = $false
$consecutiveFailures = 0
$attached = @{}
$ignored = @{}

try {
  while ($true) {
    $targets = $null
    try {
      $targets = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/json/list" -TimeoutSec 2
      $everConnected = $true
      $consecutiveFailures = 0
    } catch {
      if (-not $everConnected) {
        if ((Get-Date) -gt $deadline) {
          Write-Host "[cdp-zh/win] 超时：未检测到 127.0.0.1:$Port 上的 Antigravity CDP 接口。"
          exit 1
        }
      } else {
        $consecutiveFailures += 1
        if ($consecutiveFailures -ge 3 -and $attached.Count -eq 0) {
          Write-Host "[cdp-zh/win] 检测到 Antigravity 已关闭，注入器自动退出。"
          exit 0
        }
      }
    }

    if ($targets) {
      foreach ($t in @($targets)) {
        if (-not (Test-IsHubTarget $t $Port)) { continue }
        $tid = [string]$t.id
        if ($attached.ContainsKey($tid) -or $ignored.ContainsKey($tid)) { continue }

        $ws = New-Object System.Net.WebSockets.ClientWebSocket
        try {
          $ws.ConnectAsync([Uri]$t.webSocketDebuggerUrl, [System.Threading.CancellationToken]::None).GetAwaiter().GetResult()
          $ctx = @{ Ws = $ws; Id = 0; Url = $t.url }

          $chk = Invoke-CdpCall $ctx 'Runtime.evaluate' @{ expression = $preflightExpr; returnByValue = $true }
          $isHub = ($chk -and $chk.result -and $chk.result.result -and $chk.result.result.value -eq $true)
          if (-not $isHub) {
            $ignored[$tid] = $true
            $ws.Dispose()
            continue
          }

          $null = Invoke-CdpCall $ctx 'Page.enable' @{}
          $null = Invoke-CdpCall $ctx 'Runtime.enable' @{}
          $res = Invoke-CdpCall $ctx 'Runtime.evaluate' @{ expression = $payload; returnByValue = $true }
          $status = if ($res -and $res.result -and $res.result.result -and $res.result.result.value -and $res.result.result.value.status) { $res.result.result.value.status } else { 'ok' }
          Write-Host "[cdp-zh/win] 已挂载 Hub 页面 ($($t.url)): $status"
          $attached[$tid] = $ctx
        } catch {
          $ws.Dispose()
          Write-Host "[cdp-zh/win] 挂载失败 ($($t.url)): $($_.Exception.Message)"
        }
      }

      # 检查已挂载页面的刷新或关闭状态
      foreach ($tid in @($attached.Keys)) {
        $ctx = $attached[$tid]
        if ($ctx.Ws.State -ne [System.Net.WebSockets.WebSocketState]::Open) {
          $ctx.Ws.Dispose()
          $attached.Remove($tid)
          continue
        }
        try {
          if (-not $ctx.PendingRecv) {
            $ctx.RecvBuf = New-Object byte[] 65536
            $seg = New-Object System.ArraySegment[byte]($ctx.RecvBuf, 0, $ctx.RecvBuf.Length)
            $ctx.PendingRecv = $ctx.Ws.ReceiveAsync($seg, [System.Threading.CancellationToken]::None)
          }
          if ($ctx.PendingRecv.IsCompleted) {
            $r = $ctx.PendingRecv.GetAwaiter().GetResult()
            $ctx.PendingRecv = $null
            if ($r.MessageType -eq [System.Net.WebSockets.WebSocketMessageType]::Close) {
              $ctx.Ws.Dispose()
              $attached.Remove($tid)
            } elseif ($r.Count -gt 0 -or $r.EndOfMessage) {
              $ms = New-Object System.IO.MemoryStream
              if ($r.Count -gt 0) { $ms.Write($ctx.RecvBuf, 0, $r.Count) }
              while (-not $r.EndOfMessage) {
                $seg2 = New-Object System.ArraySegment[byte]($ctx.RecvBuf, 0, $ctx.RecvBuf.Length)
                $r = $ctx.Ws.ReceiveAsync($seg2, [System.Threading.CancellationToken]::None).GetAwaiter().GetResult()
                if ($r.MessageType -eq [System.Net.WebSockets.WebSocketMessageType]::Close) { break }
                if ($r.Count -gt 0) { $ms.Write($ctx.RecvBuf, 0, $r.Count) }
              }
              if ($ms.Length -gt 0) {
                $rawMsg = [System.Text.Encoding]::UTF8.GetString($ms.ToArray())
                $ev = $rawMsg | ConvertFrom-Json
                if ($ev.method -eq 'Page.frameNavigated' -or $ev.method -eq 'Runtime.executionContextCreated') {
                  $chk = Invoke-CdpCall $ctx 'Runtime.evaluate' @{ expression = $preflightExpr; returnByValue = $true }
                  if ($chk -and $chk.result -and $chk.result.result -and $chk.result.result.value -eq $true) {
                    $null = Invoke-CdpCall $ctx 'Runtime.evaluate' @{ expression = $payload; returnByValue = $true }
                  }
                }
              }
            }
          }
        } catch {
          $ctx.Ws.Dispose()
          $attached.Remove($tid)
        }
      }
    }

    Start-Sleep -Milliseconds 900
  }
} finally {
  foreach ($ctx in $attached.Values) {
    try { $ctx.Ws.Dispose() } catch {}
  }
}
