# 交付前的模拟器验收（必需路径）
#
# 为什么是脚本而不是一段说明：单元测试跑在 JVM 上，看不见真实界面能不能点、文件能不能落地、
# 分享面板会不会起来。这几件事只在设备上成立，而"我记得点过"不是证据。这个脚本把门禁固定成
# 一条命令：没跑过它，就不算验过。
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools\verify-android-device.ps1
#
# 它会：确保模拟器在跑（没有就启动并等开机）→ 装 APK → 逐屏断言 + 截图 → 导出一次配置文件并
# 确认文件真的写出来了 → 汇总 PASS/FAIL，有失败就以非零退出。
#
# 参数：
#   -Avd jk-android-test            模拟器名字（本机唯一那台，默认 jk-android-test）
#   -Apk dist\glow-debug.apk        要装的包（默认 dist\glow-debug.apk）
#   -OutDir build\device-verify     截图与报告输出目录（默认 build\device-verify）
#   -SkipBoot                       已经有模拟器在跑时跳过启动
#   -KeepEmulator                   结束后不关闭模拟器

[CmdletBinding()]
param(
    [string]$Avd = 'jk-android-test',
    [string]$Apk = 'dist\glow-debug.apk',
    [string]$OutDir = 'build\device-verify',
    [switch]$SkipBoot,
    [switch]$KeepEmulator
)

$ErrorActionPreference = 'Continue'

$repo = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$sdk = if ($env:ANDROID_SDK_ROOT) { $env:ANDROID_SDK_ROOT } elseif ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { 'D:\JKWorkSpace\android-test\sdk' }
$adb = Join-Path $sdk 'platform-tools\adb.exe'
$emulator = Join-Path $sdk 'emulator\emulator.exe'

$apkPath = if ([System.IO.Path]::IsPathRooted($Apk)) { $Apk } else { Join-Path $repo $Apk }
$outPath = if ([System.IO.Path]::IsPathRooted($OutDir)) { $OutDir } else { Join-Path $repo $OutDir }
New-Item -ItemType Directory -Force -Path $outPath | Out-Null

$results = [System.Collections.Generic.List[object]]::new()
$script:startedByUs = $false
$script:stubProc = $null
$script:stubReverse = $false
$script:stubPort = 0
$script:stubBase = ''

function Step($name, [scriptblock]$body) {
    Write-Host "== $name" -ForegroundColor Cyan
    try {
        & $body
        $results.Add([pscustomobject]@{ Name = $name; Ok = $true; Detail = '' })
    } catch {
        $results.Add([pscustomobject]@{ Name = $name; Ok = $false; Detail = $_.Exception.Message })
        Write-Host "   FAIL: $($_.Exception.Message)" -ForegroundColor Red
    }
}

function Adb { & $adb @args 2>&1 | Out-String }

function Wait-ForBoot([int]$Seconds = 240) {
    $deadline = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $deadline) {
        $booted = (Adb shell getprop sys.boot_completed).Trim()
        if ($booted -eq '1') { return }
        Start-Sleep -Seconds 3
    }
    throw "模拟器 ${Seconds} 秒内没有开机完成"
}

function Get-Ui {
    Adb shell uiautomator dump /sdcard/ui.xml | Out-Null
    $local = Join-Path $outPath 'ui.xml'
    Adb pull /sdcard/ui.xml $local | Out-Null
    if (-not (Test-Path $local)) { throw 'uiautomator 没有导出界面树' }
    # UTF-8 explicitly: PowerShell 5.1 reads a BOM-less file with the local code page and
    # turns every Chinese label into mojibake, which then fails to match or even to parse.
    return [xml](Get-Content -Raw -Encoding UTF8 $local)
}

function Find-Node($doc, [string]$text) {
    return $doc.SelectNodes('//node[@text]') | Where-Object { $_.text -eq $text } | Select-Object -First 1
}

function Find-Desc($doc, [string]$desc) {
    return $doc.SelectNodes('//node[@content-desc]') | Where-Object { $_.'content-desc' -eq $desc } | Select-Object -First 1
}

function Tap-Node($node) {
    if (-not $node) { throw '找不到要点的控件' }
    if ($node.bounds -notmatch '\[(\d+),(\d+)\]\[(\d+),(\d+)\]') { throw "控件没有可用坐标：$($node.bounds)" }
    $x = ([int]$Matches[1] + [int]$Matches[3]) / 2
    $y = ([int]$Matches[2] + [int]$Matches[4]) / 2
    Adb shell input tap $x $y | Out-Null
    Start-Sleep -Milliseconds 900
}

function Require-Texts($doc, [string]$label, [string[]]$texts) {
    $missing = @()
    foreach ($text in $texts) {
        if (-not (Find-Node $doc $text)) { $missing += $text }
    }
    if ($missing.Count -gt 0) { throw "$label 缺少：$($missing -join '、')" }
}

function Require-TextsScrolling([string]$label, [string[]]$texts, [int]$swipes = 4) {
    # uiautomator only reports nodes that are on screen, so a card below the fold reads as
    # "missing" until the list is scrolled to it. Bound the swipes: a string that really is
    # gone still fails, and quickly.
    $missing = @($texts)
    for ($i = 0; $i -le $swipes -and $missing.Count -gt 0; $i++) {
        $doc = Get-Ui
        $missing = @($missing | Where-Object { -not (Find-Node $doc $_) })
        if ($missing.Count -gt 0) {
            Adb shell input swipe 540 1900 540 800 300 | Out-Null
            Start-Sleep -Milliseconds 800
        }
    }
    if ($missing.Count -gt 0) { throw "$label 缺少：$($missing -join '、')" }
}

function Scroll-ToTop([int]$times = 3) {
    for ($i = 0; $i -lt $times; $i++) {
        Adb shell input swipe 540 700 540 1900 300 | Out-Null
        Start-Sleep -Milliseconds 500
    }
}

function Shot([string]$name) {
    # Binary over `>` gets mangled by PowerShell text redirection; let the device write the
    # file and pull it instead.
    Adb shell screencap -p /sdcard/shot.png | Out-Null
    Adb pull /sdcard/shot.png (Join-Path $outPath "$name.png") | Out-Null
}

function New-SolidPng([string]$path, [int]$width, [int]$height, [int]$r, [int]$g, [int]$b) {
    Add-Type -AssemblyName System.Drawing
    $bmp = New-Object System.Drawing.Bitmap($width, $height)
    $gfx = [System.Drawing.Graphics]::FromImage($bmp)
    $gfx.Clear([System.Drawing.Color]::FromArgb(255, $r, $g, $b))
    $gfx.Dispose()
    $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
}

function Get-BitmapPixels([string]$path) {
    Add-Type -AssemblyName System.Drawing
    $bmp = [System.Drawing.Bitmap]::FromFile($path)
    $rect = New-Object System.Drawing.Rectangle(0, 0, $bmp.Width, $bmp.Height)
    $data = $bmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $bytes = New-Object byte[] ($data.Stride * $data.Height)
    [System.Runtime.InteropServices.Marshal]::Copy($data.Scan0, $bytes, 0, $bytes.Length)
    $stride = $data.Stride
    $w = $bmp.Width
    $h = $bmp.Height
    $bmp.UnlockBits($data)
    $bmp.Dispose()
    return [pscustomobject]@{ Width = $w; Height = $h; Stride = $stride; Data = $bytes }
}

# 在真实截图里找一块纯色（瀑布流种子图的实色）的包围盒；采样步长 2 像素够用，也快。
function Get-ColorBounds($img, [int]$r, [int]$g, [int]$b, [int]$tol = 18, [int]$step = 2) {
    $bytes = $img.Data
    $minX = $img.Width
    $maxX = -1
    $minY = $img.Height
    $maxY = -1
    $count = 0
    for ($y = 0; $y -lt $img.Height; $y += $step) {
        $row = $y * $img.Stride
        for ($x = 0; $x -lt $img.Width; $x += $step) {
            $i = $row + $x * 4
            if ([Math]::Abs([int]$bytes[$i + 2] - $r) -le $tol -and
                [Math]::Abs([int]$bytes[$i + 1] - $g) -le $tol -and
                [Math]::Abs([int]$bytes[$i] - $b) -le $tol) {
                if ($x -lt $minX) { $minX = $x }
                if ($x -gt $maxX) { $maxX = $x }
                if ($y -lt $minY) { $minY = $y }
                if ($y -gt $maxY) { $maxY = $y }
                $count++
            }
        }
    }
    return [pscustomobject]@{
        MinX = $minX; MaxX = $maxX; MinY = $minY; MaxY = $maxY
        Width = ($maxX - $minX + $step); Height = ($maxY - $minY + $step); Count = $count
    }
}

function Get-StubState {
    return Invoke-RestMethod -Uri "$($script:stubBase)/__state" -TimeoutSec 5
}

# 假队列（tools/stub-queue.mjs）跑在宿主机的一个空闲高端口；设备用 adb reverse 把设备上的
# 127.0.0.1:9742（应用默认的 H3 队列地址）接到这个端口，这样不用改设置、不占用宿主机 9742
# （它可能已被真实服务或别的东西占着），也能在设备上制造「正在生成 / 排队」的真实运行态（第 14 步）。
function Start-StubQueue {
    $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
    $listener.Start()
    $port = ([System.Net.IPEndPoint]$listener.LocalEndpoint).Port
    $listener.Stop()
    $script:stubPort = $port
    $script:stubBase = "http://127.0.0.1:$port"
    $script:stubProc = Start-Process -FilePath 'node' -ArgumentList (Join-Path $repo 'tools\stub-queue.mjs'), "$port" -PassThru -WindowStyle Hidden
    $deadline = (Get-Date).AddSeconds(20)
    while ((Get-Date) -lt $deadline) {
        try { $state = Get-StubState; if ($state) { return } } catch { Start-Sleep -Milliseconds 300 }
    }
    throw "假队列 20 秒内没有起来（端口 $port）"
}

# ---------------------------------------------------------------------------

Step '模拟器就绪' {
    if (-not (Test-Path $adb)) { throw "找不到 adb：$adb" }
    $devices = (Adb devices) -split "`n" | Where-Object { $_ -match '^emulator-\d+\s+device' }
    if (-not $devices -and $SkipBoot) { throw '要求跳过启动，但没有已连接的模拟器' }
    if (-not $devices) {
        if (-not (Test-Path $emulator)) { throw "找不到模拟器程序：$emulator" }
        Write-Host "   启动 AVD $Avd"
        # 本机唯一的 AVD 状态在 D:\JKWorkSpace\android-test\avd（见 ~/.dsh/AGENTS.md 的模拟器约定）；
        # 不设这个环境变量，emulator 会去用户目录找，结果是一台都找不到。
        if (-not $env:ANDROID_AVD_HOME) { $env:ANDROID_AVD_HOME = 'D:\JKWorkSpace\android-test\avd' }
        Start-Process -FilePath $emulator -ArgumentList @(
            '-avd', $Avd, '-no-window', '-no-audio', '-no-boot-anim',
            '-no-snapshot-save', '-gpu', 'swiftshader_indirect'
        ) -WindowStyle Hidden | Out-Null
        $script:startedByUs = $true
        Adb wait-for-device | Out-Null
    }
    Wait-ForBoot
    $android = (Adb shell getprop ro.build.version.release).Trim()
    $size = (Adb shell wm size | Select-Object -First 1).Trim()
    Write-Host "   $android / $size"
}

Step '安装 APK' {
    if (-not (Test-Path $apkPath)) { throw "找不到安装包：$apkPath" }
    # -g：安装即授予运行时权限。不带它，首次进工作台会弹「允许访问照片」，整个界面被盖住，
    # 后面的断言全部读不到（这一轮就是踩在这上面）。
    $install = Adb install -r -t -g $apkPath
    if ($install -notmatch 'Success') { throw "安装失败：$($install.Trim())" }
    # 把这次验的到底是哪个包写进报告：版本名来自安装后的包信息，摘要来自 APK 文件本身，
    # 这样报告能和构建脚本打印的版本、产物对上，不会出现「验的是旧包」的疑问。
    $packageInfo = Adb shell dumpsys package dev.haljk.glow
    $versionLine = ($packageInfo -split "`n" | Where-Object { $_ -match 'versionName=' } | Select-Object -First 1)
    if ($versionLine -and $versionLine -match 'versionName=([^\s]+)') { $script:apkVersion = $Matches[1] } else { $script:apkVersion = '（读不到）' }
    $script:apkSha256 = (Get-FileHash -Algorithm SHA256 -Path $apkPath).Hash
    Write-Host "   版本 $($script:apkVersion) / SHA256 $($script:apkSha256.Substring(0, 16))…"
}

function Clear-PermissionDialogs {
    # 判据同样只看界面树：`dumpsys window` 的 mCurrentFocus 在这台设备上不可靠（常常先报 launcher），
    # 拿它判断「有没有弹窗」会漏掉真正挡在前面的那张权限弹窗。看到允许/拒绝按钮就处理掉：
    # 能点「允许」就允许（测试包没有真实数据），点不到就按返回关掉。
    for ($i = 0; $i -lt 4; $i++) {
        $ui = Get-Ui
        $allow = $null
        foreach ($label in @('允许', '在使用中允许', '仅在使用中允许', 'Allow')) {
            $allow = Find-Node $ui $label
            if ($allow) { break }
        }
        if ($allow) { Tap-Node $allow; Start-Sleep -Seconds 1; continue }
        $deny = $null
        foreach ($label in @('不允许', '以后再说', 'Deny')) {
            $deny = Find-Node $ui $label
            if ($deny) { break }
        }
        if ($deny) { Adb shell input keyevent 4 | Out-Null; Start-Sleep -Seconds 1; continue }
        return
    }
}

function Get-Home([int]$Seconds = 90) {
    # 判据同旧版：只看界面树里「首页四步」有没有画出来，不看焦点（这台设备是多项目共用的，
    # 别的测试包会抢焦点，`dumpsys window` 的 mCurrentFocus 经常滞后）。
    $deadline = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $deadline) {
        $ui = Get-Ui
        if ((Find-Node $ui '开始修图') -and (Find-Node $ui '阁楼')) { return $ui }
        Adb shell am start -n dev.haljk.glow/.MainActivity | Out-Null
        Start-Sleep -Seconds 2
        Clear-PermissionDialogs
    }
    throw '应用没有进入前台，或创作首页一直没有画出来'
}

function Scroll-ToText([string]$text, [int]$swipes = 5) {
    # 设置页比一屏长：目标可能在下面。每次 swipe 后再 dump，找到就返回节点（坐标仍有效）。
    for ($i = 0; $i -le $swipes; $i++) {
        $ui = Get-Ui
        $node = Find-Node $ui $text
        if ($node) { return $node }
        Adb shell input swipe 540 1700 540 700 300 | Out-Null
        Start-Sleep -Milliseconds 800
    }
    return $null
}

function Back-Key {
    Adb shell input keyevent 4 | Out-Null
    Start-Sleep -Milliseconds 900
}

Step '启动应用' {
    # 先把共用设备上会抢焦点的测试包停掉（只是 force-stop，不卸载、不改它的数据）。
    foreach ($other in @('com.adfucker.debug', 'android.zhibo8')) {
        Adb shell am force-stop $other | Out-Null
    }
    # 本次验的是新界面，从干净的应用数据开始：清掉上次运行留下的设置与作品，
    # 再补回通知权限（pm clear 会把 install -g 授的运行时权限一并清掉）。
    Adb shell pm clear dev.haljk.glow | Out-Null
    Adb shell pm grant dev.haljk.glow android.permission.POST_NOTIFICATIONS | Out-Null
    # 种子作品：三张纯色图，三种真实比例（竖 2:3、方 1:1、横 3:2）。第 13 步用它们在截图里
    # 量卡片的像素包围盒——等行高网格会把第三张排在最高那列下面，瀑布流会先接较短那列。
    $gallerySeed = Join-Path $outPath 'gallery-seed'
    New-Item -ItemType Directory -Force -Path $gallerySeed | Out-Null
    New-SolidPng (Join-Path $gallerySeed 'masonry-tall.png') 600 900 200 30 30
    New-SolidPng (Join-Path $gallerySeed 'masonry-square.png') 800 800 30 170 70
    New-SolidPng (Join-Path $gallerySeed 'masonry-wide.png') 900 600 30 80 210
    Adb shell run-as dev.haljk.glow mkdir -p files/gallery | Out-Null
    foreach ($seedName in @('masonry-tall.png', 'masonry-square.png', 'masonry-wide.png')) {
        Adb push (Join-Path $gallerySeed $seedName) "/data/local/tmp/$seedName" | Out-Null
        Adb shell run-as dev.haljk.glow cp "/data/local/tmp/$seedName" "files/gallery/$seedName" | Out-Null
    }
    Adb shell am force-stop dev.haljk.glow | Out-Null
    Adb shell am start -n dev.haljk.glow/.MainActivity | Out-Null
    Start-Sleep -Seconds 2
    Clear-PermissionDialogs
    $null = Get-Home
    Shot '01-home'
}

Step '首页只留核心四步' {
    $ui = Get-Ui
    Require-Texts $ui '首页四步' @('阁楼', '选一张照片', '点一下，从相册里挑一张', '想让这张图怎么变？', '开始修图', '创作', '作品', '任务')
    Require-Texts $ui '首页的空态' @('常用', '还没有常用词', '管理', '没有照片？写一句话出图', '先选一张照片，再写一句想让这张图怎么变')
    # 旧版常驻在首页的东西（场景切换、服务芯片、模板/输出/最近作品、旧管理入口）都不该再出现。
    foreach ($gone in @('拿一张图精修', '写一句话出图', '按模板填', '图像服务', 'H3', 'Qwen', '全部作品', '全部 ›')) {
        if (Find-Node $ui $gone) { throw "首页不该再出现旧版元素：$gone" }
    }
    Shot '01-home-four-steps'
}

Step '写一句话出图入口与模板页' {
    $ui = Get-Ui
    Tap-Node (Find-Node $ui '没有照片？写一句话出图')
    Start-Sleep -Seconds 1
    $text = Get-Ui
    Require-Texts $text '写一句话出图页' @('写一句话出图', '想画什么？', '用模板填', '加点风格', '看会发送什么', '画幅与清晰度：1:1 · 高清 · 1 张', '生成图片')
    Shot '02-text-page'
    Tap-Node (Find-Node $text '用模板填')
    Start-Sleep -Seconds 1
    $tpl = Get-Ui
    Require-Texts $tpl '模板页' @('按模板填', '主角', '外观', '场景', '风格', '文字', '看会发送什么', '生成图片')
    Shot '03-template-page'
    Back-Key
    Back-Key
    $null = Get-Home
}

Step '更多选项入口' {
    $ui = Get-Home
    Tap-Node (Find-Desc $ui '更多选项')
    Start-Sleep -Seconds 1
    $more = Get-Ui
    Require-Texts $more '更多选项页' @('更多选项', '输出设置 · 写一句话', '输出比例 · 精修', '图像服务与地址', '常用提示词', '把当前这句话存为常用', '看会发送什么', '按模板填', '加点风格')
    Shot '04-more-options'
    Back-Key
    $null = Get-Home
}

Step '常用提示词两份清单与两重过滤（模拟器实测）' {
    # 新版首页是「改图」页：常用词条只列当前清单里当前服务（H3）能发的条目（最多三条）；
    # 其余在「全部」打开的常用提示词页（两个页签）；编辑仍在管理浮层里。
    $seed = Join-Path $outPath 'favorites-seed.json'
    $json = @(
        '{'
        '  "version": 2,'
        '  "items": ['
        '    {"title":"改图H3版","mode":"image2image","texts":{"h3":{"text":"改图 H3 文案","mode":"image2image"}},"text":"改图 H3 文案","mode":"image2image"},'
        '    {"title":"改图两版","mode":"image2image","texts":{"h3":{"text":"两版里的 H3","mode":"image2image"},"qwen":{"text":"两版里的 Qwen","mode":"image2image"}},"text":"两版里的 H3","mode":"image2image"},'
        '    {"title":"文生图一条","mode":"text2image","texts":{"h3":{"text":"文生图那句","mode":"text2image"}},"text":"文生图那句","mode":"text2image"}'
        '  ]'
        '}'
    )
    [System.IO.File]::WriteAllText($seed, ($json -join "`n"), (New-Object System.Text.UTF8Encoding($false)))
    Adb push $seed /data/local/tmp/favorites-seed.json | Out-Null
    Adb shell run-as dev.haljk.glow cp /data/local/tmp/favorites-seed.json files/favorites.json | Out-Null
    Adb shell am force-stop dev.haljk.glow | Out-Null
    Adb shell am start -n dev.haljk.glow/.MainActivity | Out-Null
    Start-Sleep -Seconds 2
    Clear-PermissionDialogs
    $ui = Get-Home

    # 一、首页（改图）只列改图清单里当前服务能发的两条，文生图那条不出现。
    Require-Texts $ui '首页的常用词' @('常用', '改图H3版', '改图两版', '全部')
    if (Find-Node $ui '文生图一条') { throw '首页（改图）不该出现文生图清单里的条目' }
    Shot '05-home-favorites'

    # 二、全部 → 常用提示词页：两个页签各报各的条数，默认落在改图。
    Tap-Node (Find-Node $ui '全部')
    Start-Sleep -Seconds 1
    $picker = Get-Ui
    Require-Texts $picker '常用提示词页' @('常用提示词', '改图 2/10', '写一句话 1/10', '改图H3版', '改图两版')
    if (Find-Node $picker '文生图一条') { throw '改图页签下不该列出文生图清单的条目' }
    Shot '06-favorites-edit-tab'

    # 三、切到写一句话页签：只列文生图那条。
    Tap-Node (Find-Node $picker '写一句话 1/10')
    Start-Sleep -Seconds 1
    $textTab = Get-Ui
    Require-Texts $textTab '写一句话页签' @('文生图一条')
    if (Find-Node $textTab '改图H3版') { throw '写一句话页签下不该列出改图清单的条目' }
    Shot '07-favorites-text-tab'

    # 四、管理浮层：同一个管理页，两份清单页签各自报数，名单只列当前页签那一份。
    Tap-Node (Find-Node $textTab '管理')
    Start-Sleep -Seconds 2
    $sheet = Get-Ui
    Require-Texts $sheet '管理浮层的页签与写一句话清单' @('文生图 1/10', '改图 2/10', '文生图一条')
    if (Find-Node $sheet '改图H3版') { throw '管理浮层：写一句话页签下不该列出改图清单的条目' }
    Tap-Node (Find-Node $sheet '改图 2/10')
    Start-Sleep -Seconds 2
    $editSheet = Get-Ui
    Require-Texts $editSheet '管理浮层的改图清单' @('改图H3版', '改图两版')
    if (Find-Node $editSheet '文生图一条') { throw '管理浮层：改图页签下不该列出文生图清单的条目' }
    Shot '08-favorites-manager-edit-tab'
    Back-Key
    Back-Key
    $null = Get-Home
}
Step '设置页：服务地址与配置导出 / 导入' {
    $ui = Get-Home
    Tap-Node (Find-Desc $ui '更多选项')
    Start-Sleep -Seconds 1
    $more = Get-Ui
    Tap-Node (Find-Node $more '图像服务与地址')
    Start-Sleep -Seconds 1
    $settings = Get-Ui
    # 2.5 起「电脑地址」卡提到「图像服务」之后，页面比一屏长：上半段直接断言，
    # 下半段滚下去断言，再滚回顶部——下一步还要点服务胶囊。
    Require-Texts $settings '设置页' @('模型服务', '图像服务', 'H3', 'Qwen', 'Qwen 队列地址')
    Shot '02-settings'
    Require-TextsScrolling '设置页下半段' @('电脑地址', '配置导出 / 导入', '导出配置文件', '从文件导入', '扫码配对')
    Scroll-ToTop
    Start-Sleep -Seconds 1
}

Step '切到 Qwen 再切回 H3' {
    $settings = Get-Ui
    Tap-Node (Find-Node $settings 'Qwen')
    Start-Sleep -Seconds 1
    $qwen = Get-Ui
    Require-Texts $qwen '选中 Qwen 之后的设置页' @('一次只出 1 张，只走队列（Qwen 没有同步）。')
    Shot '02b-qwen'
    # 导出与后续断言都按 H3 做，切回去，保证这一跑是确定的。
    $qwen = Get-Ui
    Tap-Node (Find-Node $qwen 'H3')
    Start-Sleep -Seconds 1
}

Step '导出一份配置文件' {
    $node = Scroll-ToText '导出配置文件' 5
    if (-not $node) { throw '设置页里没找到「导出配置文件」（或页面太短、滚不动）' }
    Tap-Node $node
    Start-Sleep -Seconds 3
    # Capture the share sheet itself: "the file was written" and "the system offered a way
    # to send it" are two different claims, and only the second one is why this is a share.
    $focus = Adb shell dumpsys window | Select-String 'mCurrentFocus'
    if (-not ($focus -and ($focus.Line -match 'intentresolver|ChooserActivity'))) {
        throw '点了导出，但系统的分享面板没有起来'
    }
    Shot '03-share-sheet'
    $before = (Adb shell run-as dev.haljk.glow ls cache/config) -split "`n" | Where-Object { $_ -match 'glow-config-' }
    # 分享面板起来后返回，文件已经写进 cache/config 了
    Adb shell input keyevent KEYCODE_BACK | Out-Null
    Start-Sleep -Seconds 1
    $after = (Adb shell run-as dev.haljk.glow ls cache/config) -split "`n" | Where-Object { $_ -match 'glow-config-' }
    if (-not $after) { throw '导出后没有在 cache/config 里看到配置文件' }
    $latest = ($after | Sort-Object | Select-Object -Last 1).Trim()
    $body = Adb shell run-as dev.haljk.glow cat "cache/config/$latest"
    if ($body -notmatch '"format":\s*"glow-config"') { throw '导出的文件里没有 format' }
    if ($body -notmatch '"source":\s*"android"') { throw '导出的文件里没有 source' }
    if ($body -match '\\/') { throw '导出的文件里 / 仍被转义成 \/，人工核对方便不起来' }
    # 2.3.0 的两项图像服务设置必须真的写进文件：契约里是 8 项，少一项就等于换机后服务选择丢了。
    if ($body -notmatch '"imageProvider":\s*"h3"') { throw '导出的文件里没有 imageProvider（或不是 h3）' }
    if ($body -notmatch '"imageQwenBaseUrl"') { throw '导出的文件里没有 imageQwenBaseUrl' }
    # 常用提示词一条两版：导出必须带 texts，否则换台设备只剩一半文案。
    if ($body -notmatch '"texts"') { throw '导出的文件里没有 texts（常用提示词的两套文案没写出来）' }
    Set-Content -Path (Join-Path $outPath 'exported-config.json') -Value $body -Encoding utf8
    Shot '03b-after-export'
    Write-Host "   $latest"
}

Step '服务切到 Qwen：首页常用词只剩两版都有的' {
    # 重启回首页（页面状态不持久），再从 更多选项 → 图像服务与地址 保存 Qwen。
    Adb shell am force-stop dev.haljk.glow | Out-Null
    Adb shell am start -n dev.haljk.glow/.MainActivity | Out-Null
    Start-Sleep -Seconds 2
    $ui = Get-Home
    Tap-Node (Find-Desc $ui '更多选项')
    Start-Sleep -Seconds 1
    $more = Get-Ui
    Tap-Node (Find-Node $more '图像服务与地址')
    Start-Sleep -Seconds 1
    $settings = Get-Ui
    Tap-Node (Find-Node $settings 'Qwen')
    Start-Sleep -Seconds 1
    $save = Scroll-ToText '保存并生效' 5
    if (-not $save) { throw '设置页没找到「保存并生效」' }
    Tap-Node $save
    Start-Sleep -Seconds 2
    Back-Key
    Back-Key
    $homeUi = Get-Home
    Require-Texts $homeUi 'Qwen 下首页的常用词' @('改图两版', '全部')
    if (Find-Node $homeUi '改图H3版') { throw 'Qwen 下首页不该出现只有 H3 版的条目' }
    if (Find-Node $homeUi '文生图一条') { throw '首页（改图）不该出现文生图清单里的条目' }
    Shot '09-home-qwen-favorites'
}

Step '切回 H3 并进入作品页' {
    $ui = Get-Home
    Tap-Node (Find-Desc $ui '更多选项')
    Start-Sleep -Seconds 1
    $more = Get-Ui
    Tap-Node (Find-Node $more '图像服务与地址')
    Start-Sleep -Seconds 1
    $settings = Get-Ui
    Tap-Node (Find-Node $settings 'H3')
    Start-Sleep -Seconds 1
    $save = Scroll-ToText '保存并生效' 5
    if (-not $save) { throw '设置页没找到「保存并生效」' }
    Tap-Node $save
    Start-Sleep -Seconds 2
    Back-Key
    Back-Key
    $homeUi = Get-Home
    Require-Texts $homeUi '切回 H3 后的首页常用词' @('改图H3版', '改图两版')
    Tap-Node (Find-Node $homeUi '作品')
    Start-Sleep -Seconds 1
    $gallery = Get-Ui
    Require-Texts $gallery '作品页' @('作品')
    if (-not (Find-Node $gallery '创作')) { throw '作品页缺少底部导航「创作」' }
    Shot '10-gallery'
}

Step '作品页瀑布流按真实画面比例（像素核对）' {
    $gallery = Get-Ui
    Require-Texts $gallery '作品页（含三张种子作品）' @('作品', '全部 3', '已归档 0')
    Shot '11-gallery-masonry'
    $shot = Join-Path $outPath '11-gallery-masonry.png'
    $img = Get-BitmapPixels $shot
    # 种子图颜色（红=竖 2:3，绿=方 1:1，蓝=横 3:2）。
    $red = Get-ColorBounds $img 200 30 30
    $green = Get-ColorBounds $img 30 170 70
    $blue = Get-ColorBounds $img 30 80 210
    $geometry = @(
        "截图 $($img.Width)x$($img.Height)（采样步长 2px）"
        "高卡（红，种子 600x900）: x=$($red.MinX)..$($red.MaxX) y=$($red.MinY)..$($red.MaxY) 宽=$($red.Width) 高=$($red.Height) 像素=$($red.Count)"
        "方卡（绿，种子 800x800）: x=$($green.MinX)..$($green.MaxX) y=$($green.MinY)..$($green.MaxY) 宽=$($green.Width) 高=$($green.Height) 像素=$($green.Count)"
        "横卡（蓝，种子 900x600）: x=$($blue.MinX)..$($blue.MaxX) y=$($blue.MinY)..$($blue.MaxY) 宽=$($blue.Width) 高=$($blue.Height) 像素=$($blue.Count)"
    )
    [System.IO.File]::WriteAllLines((Join-Path $outPath 'masonry-geometry.txt'), $geometry, (New-Object System.Text.UTF8Encoding($false)))
    foreach ($pair in @(@('高卡（红）', $red), @('方卡（绿）', $green), @('横卡（蓝）', $blue))) {
        if ($pair[1].Count -lt 2000) { throw "$($pair[0]) 在作品页截图里找不到（像素 $($pair[1].Count)），作品卡可能没有按真实画面显示" }
    }
    if (-not ($red.Height -gt $green.Height -and $green.Height -gt $blue.Height)) {
        throw "三张卡片高度没有随画面比例不同：高卡 $($red.Height) / 方卡 $($green.Height) / 横卡 $($blue.Height)（一样高就是把图裁成了同尺寸）"
    }
    foreach ($card in @($red, $green, $blue)) {
        if ([Math]::Abs($card.Width - $green.Width) -gt 24) {
            throw "三张卡片宽度不一致：高卡 $($red.Width) / 方卡 $($green.Width) / 横卡 $($blue.Width)"
        }
    }
    $tallExpected = $green.Width * 900.0 / 600.0
    $wideExpected = $green.Width * 600.0 / 900.0
    if ([Math]::Abs($red.Height - $tallExpected) -gt $tallExpected * 0.12) {
        throw "高卡高度 $($red.Height) 与 2:3 预期 $([Math]::Round($tallExpected)) 不符"
    }
    if ([Math]::Abs($blue.Height - $wideExpected) -gt $wideExpected * 0.12) {
        throw "横卡高度 $($blue.Height) 与 3:2 预期 $([Math]::Round($wideExpected)) 不符"
    }
    $lefts = @($red.MinX, $green.MinX, $blue.MinX) | Sort-Object -Unique
    if ($lefts.Count -ne 2) { throw "三张卡片没有落成两列：左边界 $($lefts -join ', ')" }
    $cards = @(
        [pscustomobject]@{ Name = '高卡（红）'; MinY = $red.MinY; MaxY = $red.MaxY }
        [pscustomobject]@{ Name = '方卡（绿）'; MinY = $green.MinY; MaxY = $green.MaxY }
        [pscustomobject]@{ Name = '横卡（蓝）'; MinY = $blue.MinY; MaxY = $blue.MaxY }
    )
    $sorted = @($cards | Sort-Object MinY)
    if ([Math]::Abs($sorted[0].MinY - $sorted[1].MinY) -gt 8) { throw "前两张卡片没有并排起头：$($sorted[0].MinY) / $($sorted[1].MinY)" }
    $shortBottom = [Math]::Min($sorted[0].MaxY, $sorted[1].MaxY)
    $longBottom = [Math]::Max($sorted[0].MaxY, $sorted[1].MaxY)
    $third = $sorted[2]
    if (-not ($third.MinY -gt $shortBottom -and $third.MinY -lt $longBottom)) {
        throw "第三张（$($third.Name)）没有接在较短那列下面：top=$($third.MinY)，两列底部 $shortBottom / $longBottom（等行高网格会落在 $longBottom 之下）"
    }
    Write-Host "   高卡 $($red.Height)px / 方卡 $($green.Height)px / 横卡 $($blue.Height)px；第三张 top=$($third.MinY) 夹在 $shortBottom 与 $longBottom 之间"
}

Step '任务进行中仍可继续创作（假队列，前台切回后不锁页）' {
    Start-StubQueue
    Invoke-RestMethod -Uri "$($script:stubBase)/__config" -Method Post -ContentType 'application/json' -Body '{"queuedMs":4000,"runningMs":40000,"failMode":"ok"}' -TimeoutSec 5 | Out-Null
    Adb reverse --remove tcp:9742 | Out-Null
    Adb reverse tcp:9742 "tcp:$($script:stubPort)" | Out-Null
    $script:stubReverse = $true

    # 作品页 → 底部「创作」→ 首页 → 「写一句话出图」
    $ui = Get-Ui
    Tap-Node (Find-Node $ui '创作')
    $homeUi = Get-Home
    Tap-Node (Find-Node $homeUi '没有照片？写一句话出图')
    Start-Sleep -Seconds 2
    $text = Get-Ui
    if (-not (Find-Node $text '写一句话出图')) { throw '没有进入写一句话出图页' }
    $field = $text.SelectNodes('//node[@class="android.widget.EditText"]') | Select-Object -First 1
    if (-not $field) { throw '写一句话页找不到输入框' }
    Tap-Node $field
    Start-Sleep -Milliseconds 800
    Adb shell input text 'first' | Out-Null
    Start-Sleep -Milliseconds 500
    # 收起键盘（返回键只关输入法，不离开页面）；随后点按钮发起第一个任务
    Adb shell input keyevent 4 | Out-Null
    Start-Sleep -Milliseconds 700
    $ui = Get-Ui
    $send = Find-Node $ui '生成图片'
    if (-not $send) { throw '写一句话页找不到「生成图片」' }
    Tap-Node $send

    $deadline = (Get-Date).AddSeconds(25)
    $count = 0
    while ((Get-Date) -lt $deadline) {
        try { $state = Get-StubState; $count = @($state.jobs).Count; if ($count -ge 1) { break } } catch { }
        Start-Sleep -Milliseconds 500
    }
    if ($count -lt 1) { throw '假队列 25 秒内没收到第一个任务（可能没提交成功）' }

    # 后台 → 前台：先回桌面，再把应用拉回前台，复现用户反馈的场景
    Adb shell input keyevent 3 | Out-Null
    Start-Sleep -Seconds 2
    Adb shell am start -n dev.haljk.glow/.MainActivity | Out-Null
    Start-Sleep -Seconds 2
    $after = Get-Ui
    $runningNode = $after.SelectNodes('//node[@text]') | Where-Object { $_.text -like '正在生成*' } | Select-Object -First 1
    if (-not $runningNode) { throw '切回前台后没有看到「正在生成」进度提示' }
    $sendAfter = Find-Node $after '生成图片'
    if (-not $sendAfter) { throw '任务进行中「生成图片」按钮消失（仍像旧版一样被进度区顶掉了）' }
    $fieldAfter = $after.SelectNodes('//node[@class="android.widget.EditText"]') | Select-Object -First 1
    if (-not $fieldAfter) { throw '任务进行中找不到输入框' }
    if ($fieldAfter.enabled -eq 'false') { throw '任务进行中，输入框被禁用（页面仍被锁）' }
    if ($sendAfter.enabled -eq 'false') { throw '任务进行中，「生成图片」按钮被禁用（不能提交下一张）' }

    # 任务进行中继续改这句、再提交一次
    Tap-Node $fieldAfter
    Start-Sleep -Milliseconds 800
    Adb shell input text 'next' | Out-Null
    Start-Sleep -Milliseconds 500
    Adb shell input keyevent 4 | Out-Null
    Start-Sleep -Milliseconds 700
    $edited = Get-Ui
    $fieldEdited = $edited.SelectNodes('//node[@class="android.widget.EditText"]') | Select-Object -First 1
    if (-not $fieldEdited -or ($fieldEdited.text -notlike '*firstnext*')) {
        throw "任务进行中无法继续编辑输入框（当前文本：$($fieldEdited.text)）"
    }
    $sendAgain = Find-Node $edited '生成图片'
    if (-not $sendAgain) { throw '改完下一张后找不到「生成图片」' }
    if ($sendAgain.enabled -eq 'false') { throw '改完下一张后「生成图片」仍被禁用' }
    Tap-Node $sendAgain

    $deadline = (Get-Date).AddSeconds(25)
    $count = 0
    while ((Get-Date) -lt $deadline) {
        try { $state = Get-StubState; $count = @($state.jobs).Count; if ($count -ge 2) { break } } catch { }
        Start-Sleep -Milliseconds 500
    }
    if ($count -lt 2) { throw "任务进行中提交第二个任务失败：假队列只收到 $count 个任务" }
    Start-Sleep -Seconds 1
    $two = Get-Ui
    $extra = $two.SelectNodes('//node[@text]') | Where-Object { $_.text -like '另有*个任务*' } | Select-Object -First 1
    if (-not $extra) { throw '有两个任务在跑/排队时没有显示「另有 N 个任务在排队或生成」' }
    Shot '12-running-next-task'

    # 回首页也应是可编辑的（旧版首页被锁）
    Back-Key
    Start-Sleep -Seconds 1
    $homeRunning = Get-Home
    $homeField = $homeRunning.SelectNodes('//node[@class="android.widget.EditText"]') | Select-Object -First 1
    if (-not $homeField) { throw '首页在任务进行中找不到输入框' }
    if ($homeField.enabled -eq 'false') { throw '首页在任务进行中仍是锁的：输入框被禁用' }
    if (-not (Find-Node $homeRunning '开始修图')) { throw '首页在任务进行中「开始修图」按钮被顶掉了' }
    if (-not (Find-Node $homeRunning '没有照片？写一句话出图')) { throw '首页在任务进行中缺少「写一句话出图」入口' }
    Shot '12b-home-running'
    Write-Host "   假队列收到 $count 个任务；前台切回后仍可编辑并提交下一张（$($extra.text)）"
}

Step '任务完成后不自动跳页，提示「查看」进入作品详情' {
    # 依赖第 14 步起的假队列与 adb reverse（脚本退出时才清理）。等两个任务都跑完。
    if (-not $script:stubProc -or $script:stubBase -eq '') { throw '假队列没在跑（本步依赖第 14 步）' }
    $deadline = (Get-Date).AddSeconds(80)
    $allDone = $false
    while ((Get-Date) -lt $deadline) {
        try {
            $stubState = Get-StubState
            $stubJobs = @($stubState.jobs)
            $unfinished = @($stubJobs | Where-Object { $_.status -ne 'succeeded' }).Count
            if ($stubJobs.Count -ge 2 -and $unfinished -eq 0) { $allDone = $true; break }
        } catch { }
        Start-Sleep -Milliseconds 1000
    }
    if (-not $allDone) { throw '假队列 80 秒内没有把两个任务都跑完' }
    # 不自动跳页，只出现底部提示条（Long 时长），轮询捕捉提示条。
    $promptUi = $null
    $promptDeadline = (Get-Date).AddSeconds(30)
    while ((Get-Date) -lt $promptDeadline) {
        $candidate = Get-Ui
        if (Find-Node $candidate '刚才那张已经好了') { $promptUi = $candidate; break }
        Start-Sleep -Milliseconds 500
    }
    if (-not $promptUi) { throw '任务完成后没有出现「刚才那张已经好了」提示条' }
    if (-not (Find-Node $promptUi '阁楼')) { throw '任务完成后页面被切走了（应仍停留在创作首页）' }
    if (-not (Find-Node $promptUi '查看')) { throw '完成提示条里没有「查看」按钮' }
    if (Find-Node $promptUi '按这张重做') { throw '任务完成后自动打开了作品详情（应只在点「查看」后打开）' }
    Shot '13-result-prompt'
    # 点提示条里的「查看」：进入唯一作品详情（查看/对比）页，不出现旧结果页按钮
    Tap-Node (Find-Node $promptUi '查看')
    Start-Sleep -Seconds 2
    $detail = Get-Ui
    Require-Texts $detail '作品详情（提示条「查看」进入）' @('按这张重做', '继续改这张', '存到相册')
    foreach ($oldAction in @('再改一张', '再写一张', '看原图对比', '看这张大图')) {
        if (Find-Node $detail $oldAction) { throw "作品详情里还残留旧结果页按钮：$oldAction" }
    }
    Shot '13-result-only-in-detail'
    # 关掉作品详情，从作品卡片进入：同样只能进作品详情（查看/对比）页
    Back-Key
    Start-Sleep -Seconds 1
    Tap-Node (Find-Node (Get-Ui) '作品')
    Start-Sleep -Seconds 2
    $libUi = Get-Ui
    Require-Texts $libUi '作品页（新结果）' @('作品', '已归档 0')
    $card = Find-Desc $libUi 'firstnext'
    if (-not $card) { throw '作品页找不到刚生成的第二张结果（firstnext）' }
    Tap-Node $card
    Start-Sleep -Seconds 2
    $worksDetail = Get-Ui
    Require-Texts $worksDetail '作品页打开的作品详情' @('按这张重做', '继续改这张', '存到相册')
    if (Find-Node $worksDetail '再改一张') { throw '作品详情里出现旧结果页的「再改一张」' }
    Shot '13b-works-detail'
    # 再从任务页点已完成任务的「查看」：也进同一作品详情
    Back-Key
    Start-Sleep -Seconds 1
    Tap-Node (Find-Node (Get-Ui) '任务')
    Start-Sleep -Seconds 2
    $jobsUi = Get-Ui
    Require-Texts $jobsUi '任务页（完成后）' @('任务', '已完成')
    $view = Find-Node $jobsUi '查看'
    if (-not $view) { throw '任务页找不到已完成任务的「查看」' }
    Tap-Node $view
    Start-Sleep -Seconds 2
    $taskDetail = Get-Ui
    Require-Texts $taskDetail '任务页「查看」进入的作品详情' @('按这张重做', '继续改这张', '存到相册')
    if (Find-Node $taskDetail '再改一张') { throw '任务页查看的作品详情里出现旧结果页的「再改一张」' }
    Write-Host '   任务完成后停留在原页面，只出现「刚才那张已经好了」+「查看」提示；点「查看」、作品卡片、任务页「查看」三个入口都进入作品详情（查看/对比）'
}

# ---------------------------------------------------------------------------

if ($script:stubReverse) {
    Adb reverse --remove tcp:9742 | Out-Null
}
if ($script:stubProc) {
    try { Stop-Process -Id $script:stubProc.Id -Force -ErrorAction SilentlyContinue } catch { }
    $script:stubProc = $null
}

if (-not $KeepEmulator -and $startedByUs) {
    Adb emu kill | Out-Null
}

$passed = @($results | Where-Object { $_.Ok }).Count
$failed = @($results | Where-Object { -not $_.Ok }).Count
$report = Join-Path $outPath 'report.txt'
$lines = @()
$lines += "设备验收 $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')"
$lines += "APK: $apkPath"
$lines += "版本: $($script:apkVersion)"
$lines += "SHA256: $($script:apkSha256)"
$lines += "输出: $outPath"
$lines += ''
foreach ($r in $results) {
    $lines += ("{0}  {1}{2}" -f $(if ($r.Ok) { 'PASS' } else { 'FAIL' }), $r.Name, $(if ($r.Ok) { '' } else { "  <- $($r.Detail)" }))
}
$lines += ''
$lines += "合计 $passed 通过 / $failed 失败"
Set-Content -Path $report -Value $lines -Encoding utf8
$lines | ForEach-Object { Write-Host $_ }

if ($failed -gt 0) { exit 1 }
