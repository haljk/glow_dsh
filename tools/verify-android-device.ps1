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

function Get-Workbench([int]$Seconds = 90) {
    # 看的是「界面树里有没有工作台」，不是「焦点在不在我们身上」：
    # 这台模拟器是多项目共用的，别的测试包（adfucker / zhibo8）会抢焦点并把自己顶到前面，
    # 只看焦点会把「被抢了一下」误判成「应用没起来」。被抢就再拉一次，直到工作台真的画出来。
    # 判据只看界面树：`dumpsys window` 的 mCurrentFocus 在这台设备上经常先报 launcher
    # （应用已经画在屏幕上、焦点却还挂在桌面），拿它当判据会把「已经在跑」误判成「没起来」。
    $deadline = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $deadline) {
        $ui = Get-Ui
        if (Find-Node $ui '写一句话出图') { return $ui }
        Adb shell am start -n dev.haljk.glow/.MainActivity | Out-Null
        Start-Sleep -Seconds 2
        Clear-PermissionDialogs
    }
    throw '应用没有进入前台，或工作台一直没有画出来'
}

Step '启动应用' {
    # 先把共用设备上会抢焦点的测试包停掉（只是 force-stop，不卸载、不改它的数据）。
    foreach ($other in @('com.adfucker.debug', 'android.zhibo8')) {
        Adb shell am force-stop $other | Out-Null
    }
    Adb shell am force-stop dev.haljk.glow | Out-Null
    Adb shell am start -n dev.haljk.glow/.MainActivity | Out-Null
    Start-Sleep -Seconds 2
    Clear-PermissionDialogs
    $null = Get-Workbench
    Shot '01-workbench'
}

Step '工作台两个场景与主按钮' {
    $ui = Get-Ui
    Require-Texts $ui '工作台' @('写一句话出图', '拿一张图精修', '生成图片')
    Require-Texts $ui '工作台' @('按模板填')
    # 两套出图服务是 2.3.0 起的固定能力：工作台上要能看见这一行，以及两套服务的名字。
    # 胶囊上只写短名（H3 / Qwen）：型号全名留在设置页的状态行，工作台这一行不再重复一遍。
    Require-Texts $ui '工作台的图像服务' @('图像服务', 'H3', 'Qwen')
}

Step '常用提示词两份清单与两重过滤（模拟器实测）' {
    # 2.4.0 起常用提示词按出图模式分成两份清单，条目自己记 mode（`mode` 是归属，版本上的 mode 只是镜像）。
    # 三个条目：改图只有 H3 版、改图两版都有、文生图只有 H3 版。文件是 version 2 形状；
    # 老形状（裸数组）也读得进来，但读进来一律归改图，验不出「分两份」，所以这里必须写新形状。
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
    $ui = Get-Workbench
    # 一、文生图场景只该看见文生图那份清单里的条目。
    Tap-Node (Find-Node $ui '写一句话出图')
    Start-Sleep -Seconds 1
    $textUi = Get-Ui
    Require-Texts $textUi '文生图场景的常用提示词' @('文生图一条')
    if (Find-Node $textUi '改图两版') { throw '文生图场景不该出现改图清单里的条目' }
    Shot '01b-favorites-text-list'

    # 二、切到精修：只该看见改图那两条。
    Tap-Node (Find-Node $textUi '拿一张图精修')
    Start-Sleep -Seconds 2
    $editUi = Get-Ui
    Require-Texts $editUi '精修场景的常用提示词' @('改图H3版', '改图两版')
    if (Find-Node $editUi '文生图一条') { throw '精修场景不该出现文生图清单里的条目' }

    # 三、同一份清单里再按服务过滤：切到 Qwen，只剩两版都有的那条。
    Tap-Node (Find-Node $editUi 'Qwen')
    Start-Sleep -Seconds 2
    $qwenUi = Get-Ui
    Require-Texts $qwenUi 'Qwen 下的常用提示词' @('改图两版')
    if (Find-Node $qwenUi '改图H3版') { throw 'Qwen 下不该出现只有 H3 版的条目' }
    Shot '01c-favorites-qwen'
    Tap-Node (Find-Node $qwenUi 'H3')
    Start-Sleep -Seconds 1

    # 四、管理浮层：两份清单页签各自报数，名单只列当前页签那一份。
    $h3Ui = Get-Ui
    Tap-Node (Find-Node $h3Ui '管理')
    Start-Sleep -Seconds 2
    $sheet = Get-Ui
    Require-Texts $sheet '管理浮层的两份清单页签' @('文生图 1/10', '改图 2/10')
    # 从精修场景打开，落在改图那份：名单里是改图两条，文生图那条不在这份清单里。
    Require-Texts $sheet '管理浮层的改图清单' @('改图H3版', '改图两版')
    if (Find-Node $sheet '文生图一条') { throw '改图页签下不该列出文生图清单的条目' }
    Shot '01d-favorites-manager-edit-tab'
    Tap-Node (Find-Node $sheet '文生图 1/10')
    Start-Sleep -Seconds 2
    $textSheet = Get-Ui
    Require-Texts $textSheet '管理浮层的文生图清单' @('文生图一条')
    if (Find-Node $textSheet '改图H3版') { throw '文生图页签下不该列出改图清单的条目' }
    Shot '01e-favorites-manager-text-tab'
    Adb shell input keyevent 4 | Out-Null
    Start-Sleep -Seconds 1
}
Step '设置页：服务地址与配置导出 / 导入' {
    $ui = Get-Ui
    Tap-Node (Find-Desc $ui '设置')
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
    $ui = Get-Ui
    Tap-Node (Find-Node $ui '导出配置文件')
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

Step '回到工作台并进入全部作品' {
    # Bring the task back to the front instead of guessing how many BACKs to press: a sheet
    # that was still open used to swallow the first one and leave the app on settings.
    Adb shell am start -n dev.haljk.glow/.MainActivity | Out-Null
    Start-Sleep -Seconds 2
    $ui = Get-Ui
    # The app keeps its page in memory, so bringing the task forward lands back on settings.
    $back = Find-Desc $ui '返回'
    if ($back) { Tap-Node $back } else { Adb shell input keyevent KEYCODE_BACK | Out-Null }
    Start-Sleep -Seconds 2
    $ui = Get-Ui
    $all = Find-Node $ui '全部 ›'
    if (-not $all) {
        # 没有作品时工作台不显示「全部」，这不算失败——只要能回到工作台就行
        Require-Texts $ui '工作台' @('写一句话出图')
        return
    }
    Tap-Node $all
    Start-Sleep -Seconds 1
    $gallery = Get-Ui
    Require-Texts $gallery '全部作品' @('全部作品')
    Shot '05-gallery'
}

# ---------------------------------------------------------------------------

if (-not $KeepEmulator -and $startedByUs) {
    Adb emu kill | Out-Null
}

$passed = @($results | Where-Object { $_.Ok }).Count
$failed = @($results | Where-Object { -not $_.Ok }).Count
$report = Join-Path $outPath 'report.txt'
$lines = @()
$lines += "设备验收 $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')"
$lines += "APK: $apkPath"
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
