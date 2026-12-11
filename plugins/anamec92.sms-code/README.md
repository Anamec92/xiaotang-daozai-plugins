# 短信验证码

在岛仔状态页显示「手机连接」收到的短信验证码，并固定到收起岛的常驻位；复制后几秒自动撤下，5 分钟到期也会撤下。

## 功能

- 从 Windows 通知中心读取「手机连接」短信，提取验证码。
- 状态页大号显示验证码，可复制、手动输入、已使用。
- 收起岛常驻位显示「验证码 123456」，点胶囊复制。
- 空闲时保留不可见占位，新验证码约 5 秒出现；不会显示假码或占位文字。
- 复制后约 2～6 秒撤下；5 分钟到期自动撤下；过期状态页保留 10 分钟供回看。
- 所有数据在本机，本机 HTTP 只监听 127.0.0.1。

## 需要的环境

- 岛仔 0.6.75 或更新（支持 `status.page`、`island.pinned`、本机回环、`notice` 和 5 秒刷新）。
- Windows 10/11，Windows PowerShell 5.1（系统自带）。
- 手机连接（Phone Link）已配对，短信通知在 Windows 通知中心可见。
- 不需要管理员权限，不需要 Node.js 或 Python。

## 安装

1. 岛仔「设置 → 插件 → 已安装 → 开发者工具 → 安装本地插件…」，选择本目录的 `plugin.json`。
2. 在「已安装」启用「短信验证码」，再到「设置 → 页面管理 → 状态详情」打开这一页。
3. 按下面的“采集器”保存并运行采集器；确认 `http://127.0.0.1:17863/code` 返回 JSON。
4. 在「已安装 → 短信验证码 → 授权数据源」选择**本机 HTTP 地址**；清单已预填 `http://127.0.0.1:17863/code`，确认即可。
5. 打开插件设置里的「在岛上常驻显示」；到「设置 → 页面管理 → 岛上显示」把「短信验证码」排在前面。
6. 发送一条短信；收起岛约 5 秒后出现验证码。

## 采集器

### 保存和启动

- 把下方“采集器源代码”保存为 `collector.ps1`，建议放在 `%LOCALAPPDATA%\DaozaiSmsCode\collector.ps1`。
- **必须保存为 UTF-8 with BOM**，否则 Windows PowerShell 5.1 会读乱中文关键词，验证码识别会失效。
- 在 PowerShell 中运行：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\DaozaiSmsCode\collector.ps1"
```

- 窗口保持打开；按 Ctrl+C 停止。采集器会同时在 `127.0.0.1:17863` 提供 `GET /code`。

### 登录时自动启动（可选）

```powershell
$dir = Join-Path $env:LOCALAPPDATA 'DaozaiSmsCode'
$script = Join-Path $dir 'collector.ps1'
$startup = [Environment]::GetFolderPath('Startup')
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut((Join-Path $startup 'DaozaiSmsCode.lnk'))
$shortcut.TargetPath = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
$shortcut.Arguments = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $script + '"'
$shortcut.Save()
```

停止并删除启动项：

```powershell
Remove-Item (Join-Path ([Environment]::GetFolderPath('Startup')) 'DaozaiSmsCode.lnk') -Force -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" |
  Where-Object { $_.CommandLine -like '*collector.ps1*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
```

### 采集器做什么

- 每 2 秒读取 Windows 通知中心，只处理 AUMID 为 `Microsoft.YourPhone_8wekyb3d8bbwe!App` 的「手机连接」通知。
- 从标题和正文里提取 4～8 位数字或字母数字验证码；用关键词打分，排除订单号、金额、电话、尾号等。
- 写入 `%LOCALAPPDATA%\DaozaiSmsCode\code.json`，字段为 `version`、`updated_at`、`code`、`from`、`text`、`at`、`id`、`app`、`used`、`used_at`。
- 在 `127.0.0.1:17863` 提供 `GET /code`；插件只读取这个地址。
- 每 2 秒读取剪贴板；发现当前验证码被复制时写入 `used: true`，插件下一轮刷新自动撤下。
- 日志在 `%LOCALAPPDATA%\DaozaiSmsCode\collector.log`，只记录启动、保存、复制标记和错误，不记录验证码本身。

### 采集器源代码

<!-- collector-source -->
```powershell
# 岛仔「短信验证码」配套采集器
# 读取 Windows 通知中心里「手机连接」的短信通知，把最新验证码写到 code.json，
# 并在 127.0.0.1:17863 提供 GET /code 给岛仔插件读取。
# 由 install.ps1 设置为登录时自动启动。
#
# 用法（一般由登录启动项调用，不需要手动运行）：
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -File collector.ps1
# 调试：
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -File collector.ps1 -Once -LookbackMinutes 180
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -File collector.ps1 -TestText "【某银行】验证码 123456"
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -File collector.ps1 -TestClipboardText "123456"

param(
    [switch]$Once,
    [int]$LookbackMinutes = 10,
    [string]$TestText = "",
    [string]$TestClipboardText = "",
    [string]$Aumid = "Microsoft.YourPhone_8wekyb3d8bbwe!App",
    [int]$Port = 17863,
    [string]$DataDir = "$env:LOCALAPPDATA\DaozaiSmsCode"
)

$ErrorActionPreference = "Stop"
$OutputPath = Join-Path $DataDir "code.json"
$SeenPath = Join-Path $DataDir "seen.json"
$LogPath = Join-Path $DataDir "collector.log"

# 后台常驻时只允许一个实例；-Once 和 -TestText 不占用这个锁。
$script:Mutex = $null
if (-not $Once -and -not $TestText -and -not $TestClipboardText) {
    $script:Mutex = New-Object System.Threading.Mutex($false, "Local\DaozaiSmsCodeCollector")
    if (-not $script:Mutex.WaitOne(0)) { exit 0 }
}

function Write-Log([string]$Message) {
    try {
        $line = "{0:yyyy-MM-dd HH:mm:ss} {1}`r`n" -f (Get-Date), $Message
        [System.IO.File]::AppendAllText($LogPath, $line, (New-Object System.Text.UTF8Encoding($false)))
    } catch { }
}

function Write-Utf8([string]$Path, [string]$Text) {
    $encoding = New-Object System.Text.UTF8Encoding($false)
    $tmp = "$Path.tmp"
    [System.IO.File]::WriteAllText($tmp, $Text, $encoding)
    Move-Item -LiteralPath $tmp -Destination $Path -Force
}

function Convert-ToHalfWidth([string]$Text) {
    $builder = New-Object System.Text.StringBuilder
    foreach ($ch in $Text.ToCharArray()) {
        $code = [int]$ch
        if ($code -ge 0xFF10 -and $code -le 0xFF19) {
            [void]$builder.Append([char]($code - 0xFEE0))
        } elseif ($code -eq 0x3000) {
            [void]$builder.Append(' ')
        } else {
            [void]$builder.Append($ch)
        }
    }
    return $builder.ToString()
}

$StrongPattern = '验证码|校验码|动态密码|动态码|确认码|登录码|安全码|激活码|一次性密码|动态口令|\bverification\s*code\b|\bsecurity\s*code\b|\bauth(?:entication)?\s*code\b|\bone[-\s]?time\b|\bpasscode\b|\botp\b|認証コード|인증번호|\bcode\b'
$NegativePattern = '订单|单号|快递|运单|物流|包裹|发票|金额|合计|实付|应付|电话|手机号|手机号码|尾号|邮编|会议号|序号|编号|order|invoice|amount|phone|tracking|meeting|card ending'

function Get-CodeScore([string]$Text, [string]$Code, [int]$Start, [int]$End) {
    $from = [Math]::Max(0, $Start - 45)
    $before = $Text.Substring($from, $Start - $from)
    $afterLength = [Math]::Min(45, $Text.Length - $End)
    $after = $Text.Substring($End, $afterLength)
    $window = $before + " " + $after

    $score = 0
    if ([regex]::IsMatch($window, $StrongPattern, [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)) { $score += 80 }
    if ([regex]::IsMatch($window, $NegativePattern, [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)) { $score -= 70 }
    switch ($Code.Length) {
        6 { $score += 12 }
        8 { $score += 8 }
        4 { $score += 2 }
        default { $score += 4 }
    }
    if ($Code -match '^(19|20)\d{2}$') { $score -= 50 }
    if ($before -match 'https?://\S*$' -or $after -match '^\S*\.(com|cn|net|org|io)\b') { $score -= 40 }
    return $score
}

function Find-Code([string]$Text) {
    $source = Convert-ToHalfWidth $Text
    $best = ""
    $bestScore = 0

    foreach ($match in [regex]::Matches($source, '(?<!\d)\d{4,8}(?!\d)')) {
        $score = Get-CodeScore $source $match.Value $match.Index ($match.Index + $match.Length)
        if ($score -gt $bestScore) {
            $bestScore = $score
            $best = $match.Value
        }
    }
    foreach ($match in [regex]::Matches($source, '\d{3}[ -]\d{3,4}|\d{4}[ -]\d{4}')) {
        $digits = $match.Value -replace '[ -]', ''
        if ($digits -notmatch '^\d{6,8}$') { continue }
        $start = $match.Index
        $end = $start + $match.Length
        if ($start -gt 0 -and $source[$start - 1] -match '\d') { continue }
        if ($end -lt $source.Length -and $source[$end] -match '\d') { continue }
        $score = Get-CodeScore $source $digits $start $end
        if ($score -gt $bestScore) {
            $bestScore = $score
            $best = $digits
        }
    }
    if ($bestScore -ge 70) { return $best }
    return ""
}

function Find-Sender([string]$Title, [string]$Body) {
    if ($Body -match '【([^】]{1,24})】') { return $Matches[1] }
    $name = $Title.Trim()
    if ($name) { return $name }
    return "手机连接"
}

function Save-Latest([string]$Code, [string]$From, [string]$Body, [long]$At, [string]$Id, [string]$App) {
    $now = [DateTimeOffset]::Now.ToUnixTimeSeconds()
    $payload = [ordered]@{
        version    = 1
        updated_at = $now
        code       = $Code
        from       = $From
        text       = $Body
        at         = $At
        id         = $Id
        app        = $App
        used       = $false
    }
    Write-Utf8 $OutputPath ($payload | ConvertTo-Json -Compress -Depth 4)
    Write-Log "saved from=$From at=$At id=$Id"
}

function Save-EmptyIfMissing() {
    if (-not (Test-Path -LiteralPath $OutputPath)) {
        $payload = [ordered]@{
            version    = 1
            updated_at = [DateTimeOffset]::Now.ToUnixTimeSeconds()
            code       = $null
            from       = ""
            text       = ""
            at         = 0
            id         = ""
            app        = ""
            used       = $false
        }
        Write-Utf8 $OutputPath ($payload | ConvertTo-Json -Compress -Depth 4)
        Write-Log "created empty code.json"
    }
}

function Read-Seen {
    $list = New-Object System.Collections.Generic.List[string]
    if (Test-Path -LiteralPath $SeenPath) {
        try {
            $raw = Get-Content -LiteralPath $SeenPath -Raw -Encoding UTF8 | ConvertFrom-Json
            foreach ($item in @($raw)) { if ($item) { [void]$list.Add([string]$item) } }
        } catch { }
    }
    return ,$list
}

function Save-Seen($List) {
    $items = @($List)
    if ($items.Count -gt 300) { $items = $items[($items.Count - 300)..($items.Count - 1)] }
    Write-Utf8 $SeenPath (ConvertTo-Json -Compress -InputObject @($items))
}

function Poll-Clipboard([string]$TextOverride = "") {
    if (-not (Test-Path -LiteralPath $OutputPath)) { return }
    try {
        $payload = Get-Content -LiteralPath $OutputPath -Raw -Encoding UTF8 | ConvertFrom-Json
    } catch {
        return
    }
    if (-not $payload.code) { return }
    if ($payload.used -eq $true) { return }

    $text = $TextOverride
    if (-not $text) {
        try { $text = Get-Clipboard -Raw -ErrorAction Stop } catch { return }
    }
    if (-not $text) { return }
    if ($text.Length -gt 8192) { $text = $text.Substring(0, 8192) }

    $normalized = Convert-ToHalfWidth $text
    $normalized = ($normalized.ToUpperInvariant() -replace '[\s\-_]', '')
    $code = [string]$payload.code
    if ($normalized -eq $code) {
        $now = [DateTimeOffset]::Now.ToUnixTimeSeconds()
        $payload | Add-Member -NotePropertyName updated_at -NotePropertyValue $now -Force
        $payload | Add-Member -NotePropertyName used -NotePropertyValue $true -Force
        $payload | Add-Member -NotePropertyName used_at -NotePropertyValue $now -Force
        Write-Utf8 $OutputPath ($payload | ConvertTo-Json -Compress -Depth 4)
        Write-Log "clipboard copy detected; marked used"
    }
}

function Handle-HttpClient($Client) {
    try {
        $stream = $Client.GetStream()
        $stream.ReadTimeout = 1000
        $stream.WriteTimeout = 1000
        $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::ASCII, $false, 1024, $true)
        $requestLine = $reader.ReadLine()
        if (-not $requestLine) { return }
        while ($true) {
            $line = $reader.ReadLine()
            if ($null -eq $line -or $line -eq "") { break }
        }

        $body = "{}"
        if (Test-Path -LiteralPath $OutputPath) {
            try {
                $body = [System.IO.File]::ReadAllText($OutputPath, [System.Text.Encoding]::UTF8)
            } catch {
                $body = "{}"
            }
        }
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($body)
        $header = "HTTP/1.1 200 OK`r`nContent-Type: application/json; charset=utf-8`r`nContent-Length: $($bytes.Length)`r`nCache-Control: no-store`r`nConnection: close`r`n`r`n"
        $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($header)
        $stream.Write($headerBytes, 0, $headerBytes.Length)
        $stream.Write($bytes, 0, $bytes.Length)
        $stream.Flush()
    } catch {
    } finally {
        try { $Client.Close() } catch { }
    }
}

$script:Listener = $null
$script:AsTaskGeneric = $null

function Initialize-Listener {
    if ($null -ne $script:Listener) { return }
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $script:AsTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    })[0]
    [void][Windows.UI.Notifications.Management.UserNotificationListener, Windows.UI.Notifications, ContentType = WindowsRuntime]
    [void][Windows.UI.Notifications.NotificationVisual, Windows.UI.Notifications, ContentType = WindowsRuntime]
    $script:Listener = [Windows.UI.Notifications.Management.UserNotificationListener]::Current
}

function Get-ListenerNotifications {
    Initialize-Listener
    $status = [string]$script:Listener.GetAccessStatus()
    if ($status -ne "Allowed") {
        throw "Windows 通知访问状态为 $status，请在系统设置里允许通知访问。"
    }
    try {
        $operation = $script:Listener.GetNotificationsAsync([Windows.UI.Notifications.NotificationKinds]::Toast)
        $task = $script:AsTaskGeneric.MakeGenericMethod([System.Collections.Generic.IReadOnlyList[Windows.UI.Notifications.UserNotification]]).Invoke($null, @($operation))
        $task.Wait(-1) | Out-Null
        return $task.Result
    } catch {
        # 休眠唤醒后偶尔会失效，丢掉旧对象，下一次重新创建。
        $script:Listener = $null
        throw
    }
}

function Get-NotificationTexts($Notification) {
    $texts = New-Object System.Collections.Generic.List[string]
    try {
        $visual = $Notification.Notification.Visual
        if ($null -ne $visual) {
            foreach ($binding in $visual.Bindings) {
                foreach ($element in $binding.GetTextElements()) {
                    $text = [string]$element.Text
                    if ($text -and $text.Trim()) { [void]$texts.Add($text.Trim()) }
                }
            }
        }
    } catch { }
    return ,$texts
}

function Poll-Once {
    $list = Get-ListenerNotifications
    $seen = Read-Seen
    $now = [DateTimeOffset]::Now.ToUnixTimeSeconds()
    $earliest = $now - ([Math]::Max(1, $LookbackMinutes) * 60)
    $candidates = New-Object System.Collections.Generic.List[object]
    $changed = $false

    foreach ($notification in $list) {
        $appId = ""
        try { $appId = [string]$notification.AppInfo.AppUserModelId } catch { }
        if ($Aumid -and $appId -notlike $Aumid) { continue }

        $created = 0
        try { $created = [long]$notification.CreationTime.ToUnixTimeSeconds() } catch { }
        $key = "{0}|{1}" -f $notification.Id, $created
        if ($seen.Contains($key)) { continue }
        [void]$seen.Add($key)
        $changed = $true

        if ($created -lt $earliest) { continue }

        $texts = Get-NotificationTexts $notification
        if ($texts.Count -eq 0) { continue }
        $title = $texts[0]
        $body = (($texts | Select-Object -Skip 1) -join "`n").Trim()
        if (-not $body) { $body = $title }
        $code = Find-Code ("$title`n$body")
        if (-not $code) { continue }
        $candidates.Add([pscustomobject]@{
            Code = $code
            From = Find-Sender $title $body
            Body = $body
            At   = $created
            Id   = [string]$notification.Id
            App  = $appId
        })
    }

    if ($candidates.Count -gt 0) {
        $latest = $candidates | Sort-Object At | Select-Object -Last 1
        Save-Latest $latest.Code $latest.From $latest.Body $latest.At $latest.Id $latest.App
    }

    if ($changed) { Save-Seen $seen }
}

# ---------- 主流程 ----------

New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
Save-EmptyIfMissing

if ($TestText) {
    $code = Find-Code $TestText
    "code=$code"
    exit 0
}

if ($TestClipboardText) {
    Poll-Clipboard -TextOverride $TestClipboardText
    "clipboard_test_done"
    exit 0
}

if ($Once) {
    Poll-Once
    exit 0
}

Write-Log "collector started, aumid=$Aumid"
$httpListener = $null
try {
    $httpListener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $Port)
    $httpListener.Start()
    Write-Log "http server on 127.0.0.1:$Port"
} catch {
    Write-Log "http server failed on port ${Port}: $($_.Exception.Message)"
}

$lastError = ""
$lastErrorAt = [DateTime]::MinValue
$lastScan = [DateTime]::MinValue
$ticks = 0
while ($true) {
    if ($null -ne $httpListener) {
        try {
            while ($httpListener.Pending()) {
                Handle-HttpClient ($httpListener.AcceptTcpClient())
            }
        } catch {
            Write-Log "http server error: $($_.Exception.Message)"
        }
    }

    $now = Get-Date
    if (($now - $lastScan).TotalMilliseconds -ge 2000) {
        try {
            Poll-Once
            Poll-Clipboard
            $lastError = ""
        } catch {
            $message = $_.Exception.Message
            if ($message -ne $lastError -or ((Get-Date) - $lastErrorAt).TotalSeconds -ge 60) {
                Write-Log "poll failed: $message"
                $lastError = $message
                $lastErrorAt = Get-Date
            }
        }
        $lastScan = $now
    }

    $ticks++
    if ($ticks % 1500 -eq 0) { [System.GC]::Collect() }
    Start-Sleep -Milliseconds 100
}

```

## 数据与权限

- 清单只申请 `permissions: {"source.read": "loopback"}`。
- 授权地址：`http://127.0.0.1:17863/code`，GET，2 秒读取预算，只监听本机回环。
- 插件读取字段：`code`、`from`、`at`、`id`、`used`；`text` 只留在本机文件里，不显示。
- 不声明 `network` 或 `attribution`；不使用账号、密钥或云端服务，不上传任何内容。
- 通知访问：Windows 设置 → 隐私和安全性 → 通知，允许应用访问通知。
- 剪贴板：只在本机比较当前验证码，不保存、不上传剪贴板内容。

## 设置

- **常驻位名称**：默认「验证码」，最多 12 字。
- **来源名称**：默认「手机连接」，用于空闲提示和没有发送方时的显示。
- **有效时长（分钟）**：默认 5，范围 1～30。

## 刷新和显示

- 状态页或常驻位可见时按 5 秒刷新（岛仔对 `status` + `timer` + `loopback` 允许 5 秒）。
- 空闲时返回一个 24 像素、无内容的常驻画布，让岛仔一直认为插件可见；岛上不会显示文字、占位或假验证码。有新验证码时变成「验证码 123456」，复制或到期后恢复不可见。
- 复制后采集器约 2 秒标记 `used`，插件下一轮刷新撤下，通常 2～6 秒。
- 5 分钟到期自动撤下；过期状态页保留 10 分钟供回看。
- 如果关闭「在岛上常驻显示」，空闲时没有常驻位，岛仔会按 60 秒兜底，第一条新验证码可能等较久。建议保持常驻开启。

## 试装与校验

- `D:\Daozai\daozai.exe --plugin-test plugin.json` → `anamec92.sms-code v1.0.3 校验通过`，退出码 0。
- `--plugin-pack` → 96,441 字节，包含 `plugin.json`、`main.js`、`cover.png`。
- 模拟「手机连接」通知：通知 → `code.json` 约 3.4 秒，→ 岛仔显示约 6.0 秒（空闲后的第一条）。
- 复制 → 常驻撤下约 2.5 秒。
- 5 分钟到期后常驻撤下；过期状态页仍显示。
- 未授权数据源时页面空白并提示未授权；采集器未运行时来源不可用；启动采集器后恢复。
- 采集器在 Windows PowerShell 5.1 下验证了验证码提取、剪贴板标记、HTTP 200 和端口监听。

## 隐私

- 验证码文件和日志只在本机 `%LOCALAPPDATA%\DaozaiSmsCode`。
- 本机 HTTP 只监听 `127.0.0.1`，插件不联网。
- 采集器不上传通知或剪贴板，不发送系统通知。
- 卸载插件可在「已安装」卸载；停止采集器见上面的命令。

## 许可

插件代码、采集器和封面均按 MIT License 授权；封面由作者生成，不使用第三方图片。见 [LICENSE](LICENSE)。
