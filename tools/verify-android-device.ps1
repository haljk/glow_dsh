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
