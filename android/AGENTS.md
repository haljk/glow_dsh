# 安卓版研发基线（Glow / 阁楼）

> 在 `android/` 下开工时先读这一份。它记录「这是什么、在哪干活、怎么验、哪些坑已经踩过」。
> 与权威文档冲突时：代码 > 本文件 > `DESIGN.md` > `history/`。
> 提交与版本口径以仓库根 `README.md` 为准，本文件只做摘录与落地，不替代它。
> 基线建立于 2026-11-30，数字均来自当日实测；改完代码顺手更新对应一行。

---

## 1. 这是什么

一个人的图像工作室。手机 App 直接连局域网 / VPN 里的本地模型服务出图，**没有中间服务器**，
不经过任何第三方接口。一个仓库放两个版本：

| 目录 | 是什么 | 归属 |
| --- | --- | --- |
| `android/` | 安卓版，Gradle 单模块工程（本目录） | 本项目的工作范围 |
| `dsh/` | DSH 插件版，另一套独立代码 | 不在本项目范围内，不要顺手改 |
| `tools/` | 两边的构建、校验脚本 | 共享，改它等于改两边的流程 |
| `dist/` | 构建产物（APK），**不入库** | 构建脚本写 |

**提交只有一个地方：仓库根 `D:\JKWorkSpace\glow`。** 不在 `android/` 里 `git init`，也不单独建仓。

## 2. 技术底座与规模（2026-11-30 实测）

| 项 | 值 |
| --- | --- |
| 包名 / 应用 ID | `dev.haljk.glow` |
| minSdk / target / compile | 26 / 36 / 36 |
| Kotlin / AGP / Gradle | 2.3.20 / 9.0.1 / 9.1.0 |
| 代码规模 | 56 个 Kotlin 文件、14188 行（main 29 / 10166，test 27 / 4022） |
| 单元测试 | 176 例，26 个测试类 |
| 形态 | 单 Activity + Compose，页面用一个 `when` 切换；**没有** Navigation 组件 |
| 出图执行位置 | 前台服务（`dataSync`），一次一个任务，带常驻通知 |

## 3. 代码在哪，各管什么

```
app/src/main/kotlin/dev/haljk/glow/
├─ core/     纯 Kotlin，无 Android 依赖：预设、角色、冻结清单、指令合成、尺寸表、配对串
├─ data/     OkHttp 客户端、任务注册表、任务落盘、作品 sidecar、设置、常用提示词
├─ service/  GenerationService：提交 → 排队轮询 → 取图 → 落盘
└─ ui/       工作台 / 全部作品 / 任务 / 设置，查看器，扫码与配对码
```

- 产品规则（哪几项被冻结、角色句式、比例取整、拒绝条件）全在 `core/`，只靠 JVM 单测验证，不需要真机。
- 两边一致性靠金标准：`app/src/test/resources/conformance/vectors.json`（现 36 条合成 + 24 条尺寸 + 3 条拒绝，由 `tools/record-conformance.mjs` 离线录制），
  `core/` 的用例逐条比对，字符串必须完全一致。
- 改 `core/` 的规则前先想清楚：动了它，插件版那边就不是同一套产品口径了。

## 4. 一次迭代的标准动作

工作目录一律 `D:\JKWorkSpace\glow`（仓库根，不是 `android\`）。

```powershell
cd D:\JKWorkSpace\glow
# 1 改 android\ 下的代码
git status --short                              # 应该只看到 android/… 开头的改动
git add android/                                # 禁止 git add -A、git commit -a
git commit -m "android: <改完之后是什么样>"      # 范围前缀只有 android / dsh / repo 三种
.\tools\build-android.ps1 -Test                 # 全量单测 + 出包，产物 dist\glow-debug.apk（用例数见 §2）
powershell -NoProfile -ExecutionPolicy Bypass -File tools\verify-android-device.ps1
                                                # 交付前必跑：模拟器装包、逐屏断言、截图（见 §7）
```

**为什么先提交再构建**：版本号是 `1.1.<HEAD 提交数>-<短哈希>`。先构建后提交，打出来的号落后一条，
tag 一贴就和产物对不上——`v1.1.53` 就是这么错的（它指向第 54 个提交，重算是 `1.1.54`）。

发版才需要下面三步，日常迭代不用：

```powershell
git rev-list --count HEAD                       # 必须等于上一步构建打印的提交数
git tag -a v1.1.<同一数字> -m "安卓 1.1.<N>：<一句话>"
git push origin main; git push origin v1.1.<N>  # 先推提交，再推 tag
```

## 5. 提交与版本红线

- 标题写成 `范围: 结果`，范围只有 `android` / `dsh` / `repo`；结果写「改完之后是什么样」，不写改了哪几行。
- 一条提交一件事。同一版里的几处修复写在同一条里，正文逐条列清。
- **版本号两个来源、互不联动**：插件版手写在 `dsh/package.json`（改 `dsh/` 必须同一条提交升版并在
  `CHANGELOG.md` 补同名标题，钩子强制）；安卓版由构建脚本按提交数推导，**不要手写、不要手动升**。
- 只改 `android/` 时**不要**动 `dsh/package.json`。
- 提交钩子已在本机安装（`.git/hooks` 的 `pre-commit` 与 `commit-msg`），会拦标题格式和漏升版。
  换机或重克隆后必须补 `cd dsh; npm run hooks:install`，否则规则静默失效。
- **不要改写已提交历史**（rebase / squash / amend）：提交数一变小，versionCode 就回退，
  `adb install -r` 会以 `INSTALL_FAILED_VERSION_DOWNGRADE` 失败，短哈希也断了追溯。
- 绕过钩子（`--no-verify`、`GLOW_SKIP_VERSION_CHECK`）只在明确说明原因时用；
  在 PowerShell 里是 `$env:GLOW_SKIP_VERSION_CHECK='1'`，照抄 shell 写法会报命令找不到。

## 6. 构建环境（换机器要先改脚本顶部四项常量）

| 项 | 本机约定值 |
| --- | --- |
| JDK | `C:\Program Files\Amazon Corretto\jdk21.0.10_7`（脚本强制覆盖 `JAVA_HOME`） |
| Android SDK | `C:\Android\Sdk`（platform 36、build-tools 36.0.0、platform-tools 含 adb） |
| Gradle | `C:\gradle\gradle-9.1.0`，**不走 wrapper** |
| 构建目录 | `C:\glow-build\android`（脚本用 robocopy 镜像过去再编） |

- 为什么镜像：Gradle 测试进程读不了含中文的源码路径，会集体 ClassNotFoundException。
  当前仓库路径 `D:\JKWorkSpace\glow` 已是纯 ASCII，这一步现在是冗余保险——别因此删掉它。
- 统一走 `tools/build-android.ps1`。直接跑 `gradlew` 会得到 `1.1-unknown` 的空版本号，也没有镜像。
- **跑脚本时不要用 `| Select-Object -First N` 截流**：PowerShell 会在收满 N 条时终止上游进程，
  一次构建就这样被掐断过（包还是旧的，命令却返回成功）。要留证据就重定向到日志文件再筛。
- 脚本脆弱点：四项绝对路径无存在性检查；`robocopy /MIR` 写死共享目录，两人同机同时构建会互相覆盖；
  拿不到 git 信息时静默降级成 `versionCode=1`；出包后不回头校验 APK 里的版本号。
  换机器、换 Gradle 大版本、或要出正式包（当前只有调试签名）都要重看这个脚本。

## 7. 验证口径

**已完成（2026-11-30，本机实测）**：`build-android.ps1 -Test` 通过，全量单测 0 失败（用例数见 §2），
产物 `dist\glow-debug.apk` 15.34 MB。版本号由脚本按 HEAD 推导（例：提交 `38eacb0` → `1.1.70-38eacb0`，
APK 内实测一致）；它随每条提交递增，以脚本打印的号为准，别按上一次的数推算。

**没验证过的，别当成已验证**：

- 真机与模拟器：当日 `adb devices` 为空，一轮都没跑。
- 深色模式除工作台、查看器、设置外的其余页面。
- 扫码配对的端到端（生成 → 另一块屏幕显示 → 扫 → 差异 → 写入）。
- 双指缩放（只能真机手动确认，adb 注不进双指）。
- `dataSync` 前台服务在 API 34+ 的每日时长上限，对超长排队的实际影响。
- 断点恢复的**运行时**行为：单测覆盖了「该不该要求参考图」和记录读写，但没在真机上跑过
  杀进程 → 重开 → 自动取回整条链路（当日无设备）。
- 滑动对比的对齐：矩形换算有单测（`ui/CompareLayoutTest.kt`），但「同一张脸有没有对齐」只能真机看图。
- 常用提示词的弹窗手感：默认焦点落在「不删了」是 Compose 焦点请求，未在真机上确认过。
- 任务页「查看」的跳转：解析与兜底有 Robolectric 用例（`ui/OpenResultTest.kt`），
  但「点下去确实打开了查看器」这层界面联动没在真机上点过。
- 重做 / 继续改：回填、取回、部分缺失的报数都有用例（`ui/RedoTest.kt`），但「点完真的回到工作台
  看到填好的表单」没在真机上点过；查看器底栏五个动作在窄屏上的排布也只看过代码。

**交付前必须过模拟器这一关（硬性门禁）**：`tools/verify-android-device.ps1` 会启动 `glow` 这个 AVD、
装上本次的 APK、逐屏断言（工作台三场景、设置页、配置导出/导入、导出真的写出文件、全部作品）、
存截图与报告到 `build/device-verify/`，有任何一步不过就以非零退出。**没跑过它，就不算验过**——
JVM 单测看不见界面能不能点、文件能不能落地、分享面板会不会起来。

在此之前，这套 AVD 明明在本机存在（`emulator -list-avds` 有 `glow`，android-36 镜像齐全），
却一直没人启动它，于是多轮「已验证」其实只到 Robolectric 层；真机一跑就抓到两处只有设备才暴露的问题
（收藏上限写死 `1/5`、导出文件里 `/` 被转义）。所以这条不是流程装饰。

**模拟器之外仍要人工确认的**：真手机的触屏手感、系统分享面板里各 App 的表现、
各种文件管理器的差异；`verify-android-device.ps1` 覆盖不到的只有这些。

**改完必须自测的最小集**（模拟器能覆盖的部分由上面的脚本代劳）：提交 → 排队 → 完成；
运行中杀掉进程 → 重开能接着取回；断网三分钟 → 状态是「结果待取回」而不是失败；
运行中按下取消 → 结果仍然保存；直发模式开关 → 服务端收到的提示词与输入逐字一致；
批量删除后目录无孤儿文件。

## 8. 已核实的高危问题（先修这些）

证据均为 2026-11-30 静态核对过的代码位置；修完请同时更新本节。

**H1（已修）断点恢复的精修任务曾必定立即失败，服务端已出的图作废。**
原因是恢复时把参考图清单传成空，服务又无条件先读、读到空就抛「没能读取参考图，请重新选择」——
精修/合成在切走或被杀后点「继续取回」当场失败，图在服务端、钱已经花了。
现在：恢复请求带回 `pending-job.json` 里已存好的清单；真的读不到时只丢原图副本、不判失败
（`JobRequest.requiresReferences` 只对新提交生效）；`TaskRecord.isEdit` 让行内「继续取回」按原类型继续，
不再被当成文生图（老记录读作 false）。拦回归的用例是
`app/src/test/kotlin/dev/haljk/glow/data/ResumeReferenceTest.kt`（6 例）。
边角没改：任务还没取回时把出图方式从「队列」切到「同步」，恢复会走同步分支、忽略任务号另发一次精修。
改动前就是这样，且要在取回途中切模式才会碰到；要不要拦属于产品取舍。

**H2（已修）参考图曾被静默丢张，指令与实际不符。**
参考图是逐张读的，读不出来就少一张；只有「一张都读不到」才会在新提交时被拦下
（`GenerationService.kt` 的 `readReferences` 与两处调用点上的守卫）。两张里坏一张，
指令仍写着「图 2 是构图与机位」，实际只传了一张，用户会怪模型。现在新提交时任意一张读不出来就报「第 N 张参考图读不出来，请重新选一次」；恢复中的任务仍然宽松（授权可能已过期）。

**H3（已修）前台服务曾没有重入保护，两个任务会互杀。**
`GenerationService.kt:67-130` 每次 `onStartCommand` 都新起协程，没有「已有任务在跑」的判定；
`:126` 的 `stopSelf()` 不带 startId，先结束的任务会把整个服务（含第二个任务）停掉。
现在服务里有一个「正在跑」标记：第二个任务直接被拒（提示「已有一张在生成」），退出时按 startId 停，不会再互相打断。

**H4（已修）图片缓存曾没有上限，长时间使用必然 OOM。**
`ImageLoading.kt:25` 是全局 `ConcurrentHashMap`，只 put 不淘汰，键还带 `lastModified()`；
查看器按 1800–2048 像素解码（`ViewerScreen.kt:223` 等），单张约 16 MB。
`AndroidManifest.xml:30` 的 `largeHeap="true"` 只是拖延崩溃。现在是 `ui/ImageLoading.kt` 里的有界缓存：最多 16 条、2400 万像素，先到先淘汰。

**H5（已修）「清空记录」曾没有二次确认，并把在跑任务的记录与原图一起删掉。**
原来一键直接删掉整个 `files/tasks/`。现在先弹确认、写清「记录与原图副本一起删，作品不受影响」，
并保留正在跑的那条（`TaskStore.clear(keepId)`）；磁盘记录同时按 200 条上限淘汰
（`TaskStore.MAX_RECORDS`，排队中/在跑的不删），不再随使用无限增长。
回归用例在 `data/TaskStoreLimitsTest.kt`。

**查看按钮曾静默失效（已修，用户报障）。** 任务页的「查看」只在**未归档**列表里按名字找图，
图一旦归档就找不到，`viewing` 没被设上——点了没有任何反应，也不报错，看起来像按钮坏了。
现在按「未归档 → 已归档 → 直接读磁盘」三级查找（`GlowViewModel.openResult`），
真找不到时提示「这张图已经不在了」。用例在 `ui/OpenResultTest.kt`（3 例）。

**任务状态曾挂在底栏、挡住编辑区（已修，用户报障）。** 底栏同时承担状态与主按钮：键盘一弹，它按键盘高度
长高一截、内边距被 Surface 涂成实心，压在指令编辑区上；「已生成」期间主操作按钮还被它顶掉，
看完结果要手点一次「关闭」。现在状态搬到顶栏下方一条细条（运行中 / 待取回 / 已生成，已生成 10 秒自动收起），
底栏只留主操作按钮；内边距改为「导航栏 ∪ 键盘」取较大并放在 Surface 外面。
用例在 `ui/WorkbenchUiTest.kt`（状态在顶部、主按钮仍在底部、10 秒自动收起）。

**中危，随版本一并处理**：`navigation3` 三个依赖 0 引用（`build.gradle.kts:126-128`）；
`androidTest` 四个依赖但 `app/src/androidTest` 不存在；二维码导入的差异清单有两行重复
（`SettingsScreen.kt:536-537`）；主线程读磁盘（`GlowApp.kt:1255`、`GlowViewModel.kt:513-519`）；
`revision` 只写不读导致不在工作台时作品列表不刷新（`JobRegistry.kt:103`）；
`startForeground` 之前先读磁盘（`GenerationService.kt:85-88` 早于 `:103`）；
明文 HTTP 全局放开且 `allowBackup` 会把内网地址与作品一起上云（`AndroidManifest.xml:24,31`）；
从作品库进查看器不复位「并排」标志（`GlowApp.kt:1160-1165`）。

## 9. 文档漂移：别照抄 `DESIGN.md` 这几处

| 文档说 | 实际 |
| --- | --- |
| §首表「36 个 Kotlin 文件，约 8900 行」 | 见本文件 §2 |
| §首表「单元测试 74 例」 | 见本文件 §2（同文档 §11 写的 92 也是旧的） |
| 第 21 行「四个页面与三个覆盖层」 | 页面 4 个没错；覆盖层实际 12 处，后面只列了 8 项 |
| §7.1「客户端分三套 OkHttp」 | 四套（`ModelClient.kt:87,96,103,108`，第四套是给提示词服务的） |
| 提示词服务（扩写 / 改写，`:9739`） | 只有 §4 一句和 §10 配置串，没有独立章节；实现见 `ModelClient.kt:108,496`、`GlowViewModel.kt:583` |
| §12 第 1 条「深色模式只截过两屏」 | 已过期，`history/screenshots/` 里已有深色三屏 |
| §12 第 6 条「一次只跑一个任务」 | 只在界面层成立，见 H3 |

`history/android-architecture.md` 是**历史快照**（写 44 个单测、`java/` 路径），只当决策记录看，不要当现状。

## 10. 不要做的事

- **不要新增自动删除作品文件的路径。** 已完成、尤其是已归档的结果，往往还没导出到系统相册，
  应用里那份就是唯一的一份。它们只有一条消失路径：用户点「删除」并在确认框里确认。
  归档、任务记录按上限淘汰、任务页「清空记录」都不得碰 `files/gallery/`——`TaskStoreLimitsTest`
  里有一条用例专门盯着这个边界。
- 不要碰 `dsh/` 下未提交的改动（截至 2026-11-30 有一批并行会话在做的工作，不属于本项目）。
- 不要在 `android/` 里 `git init`、不要在子目录建仓库。
- 不要用 `git add -A`：会把 `dsh/` 的未提交改动卷进 `android:` 提交，而钩子照样放行。
- 不要为了「整理历史」做 rebase / squash / amend。
- 不要把 `history/` 当权威文档；不要把 `dist/` 提交进库。
- 不要在未真机自测的情况下对外说「验证通过」——本机当前无设备接入。

## 11. 与插件版的口径对照（2026-11-30）

插件版 `dsh/` 是同一套产品规则的另一份实现，`dsh/DESIGN.md` 与 `dsh/docs/PRODUCT-DESIGN.md`
是口径的出处。已核过三轮，结论记在这里，避免下次重新猜：

| 项 | 状态 |
| --- | --- |
| 滑动对比两张图落在同一矩形、按结果比例、原图裁边 | 已对齐（`ui/CompareLayout.kt`） |
| 任务记录按上限淘汰（插件 200 条）；删记录要二次确认 | 已对齐（`TaskStore.MAX_RECORDS`） |
| 五个处理方式（含转真实世界）+ 九段式指令 + 缺参考三句 + 正向保留句 | 已对齐（`core/Preset.kt`、`core/Instruction.kt`、`core/Preserve.kt`；金标准 36 条逐字符一致） |
| 直发：发出去就是原文，连「图1」也不替换；精修/合成默认打开 | 已对齐（`core/Instruction.kt` 直发分支、`Settings.rawInstruction` 默认 true） |
| 角色四项业务词（人物/背景/衣服/样子）；精修第 2 张无用途下拉；合并缺人物/场景/姿态可留空 | 已对齐（`Role.uiChoices`、精修不给下拉、合并三个可留空输入框已画出） |
| 文生图五格模板（主角/外观/场景/风格/文字） | 已对齐（`composeText` + 「按模板填」开关与五格，含风格选择） |
| 常用提示词按名字存（名字必填 ≤40 字、列表只显名字、旧条目补名字、删除两步确认） | 已对齐（`data/Settings.kt` 的 `FavoriteStore`、`ui/GlowApp.kt` 的名称对话框）；条数已改为 10 |
| 按这张的参数重做（连同参考图与各自用途、部分缺失会报数）/ 继续改这张 | 已对齐（`GlowViewModel.redoWith` / `continueEditing`，`DESIGN.md` §9.3；记录与 pending 都带 `scenario` / `refRoles` / `verbatim`） |
| 配置导出 / 导入（9 项设置 + 常用提示词，整体替换） | 已对齐（`data/ConfigExchange.kt`、`ui/SettingsScreen.kt`；契约见 `dsh/docs/CONFIG-EXCHANGE.md`；两个方向都实测过：插件导出 → 安卓解析有固定样本 `config/dsh-export.json`，安卓导出 → 插件导入当场跑通） |
| 编辑结果点开直接进对比 | **有意不同**：安卓放在缩略图的「对比」角标上，竖屏并排看不清（`DESIGN.md` §9） |
