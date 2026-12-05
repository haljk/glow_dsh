# 仓库研发基线（Glow / 阁楼）

> 这是**仓库级通用规则**：两半都适用的事写在这里，各半边的代码地图、验证命令、坑与检查清单写在各自的文件里。
> 开工前先按 §2 路由到对应那一份，不要凭记忆改代码。
> 冲突时：**代码 > 各半边 `AGENTS.md` > 各半边 `DESIGN.md` > 其它文档**；提交与版本口径以根 `README.md` 为准。

## 1. 这是什么

一个人的图像工作室，两种交付形态，共用一个仓库、一处提交：

| 目录 | 是什么 | 这一半的基线 |
| --- | --- | --- |
| `dsh/` | DSH 插件版（`@local/glow`）：侧边栏面板 + 本地出图/精修 | **`dsh/AGENTS.md`** |
| `android/` | 安卓版（Gradle 单模块，Kotlin + Compose） | **`android/AGENTS.md`** |
| `tools/` | 两边的构建、版本与提交校验脚本（共享，改它等于改两边流程） | — |
| `ref/` | 服务端能力与提示词指南（外部资料，只读参考，不要当产品文档引用） | — |
| `dist/`、`build/` | 构建产物与验证证据，**不入库** | — |

**提交只有一个地方：仓库根。** 不在子目录 `git init`。

## 2. 开工前先读哪一份

| 你要做的事 | 先读 |
| --- | --- |
| 改插件（`dsh/`） | `dsh/AGENTS.md`；产品意图看 `dsh/docs/PRODUCT-DESIGN.md`，配置契约看 `dsh/docs/CONFIG-EXCHANGE.md` |
| 改安卓（`android/`） | `android/AGENTS.md`；界面规则看 `android/DESIGN.md` |
| 判断两边口径是否一致 | `android/AGENTS.md` §11 的对照表（已核过三轮，别重新猜）；契约以 `dsh/docs/CONFIG-EXCHANGE.md` 为准 |
| 出图规则 / 提示词模板 / 尺寸 | 两边是同一套规则，改文案要两边一起核；安卓靠金标准 `android/app/src/test/resources/conformance/vectors.json` |

**当前目录可能是任何子目录，但 `git` 一律在仓库根执行。**

## 3. 通用红线

**提交**

- 标题写成 `范围: 结果`，范围只有 `dsh` / `android` / `repo` 三种；结果写“改完是什么样”，不写“改了哪几行”。
- 一次迭代一件事；同一版里的几处修复写在同一条提交里，正文逐条列清；确实同时改两边时，正文分边写清。
- **不要 `git add -A`**：会把另一边未提交的改动卷进本次提交，而钩子照样放行。按目录或具体文件 add。
- **不要改写已提交历史**（rebase / squash / amend）：提交数一变小，安卓 versionCode 就回退（`INSTALL_VERSION_DOWNGRADE`），短哈希也断了追溯。
- 提交前先 `git status --short` 看清边界：另一边常有并行会话在工作，**不要碰它未提交的改动**。

**版本（两边来源不同，互不联动）**

| 半边 | 版本从哪来 | 谁动 | 细节 |
| --- | --- | --- | --- |
| DSH 插件 | 手写语义化版本（`dsh/package.json`） | 每次迭代的人，同一条提交里升 | `dsh/AGENTS.md` §4 |
| 安卓 | `tools/build-android.ps1` 按提交数推导 `1.1.<提交数>-<短哈希>` | 构建脚本，**不要手写** | `android/AGENTS.md` §5 |

- **先提交再构建**：安卓版本号取自 HEAD，先构建后提交会打出一条落后的号，tag 一贴就和产物对不上（`v1.1.53` 就是这么错的）。
- 钩子装在 `.git/hooks`，每台机器跑一次：`cd dsh; npm run hooks:install`。没装则规则静默失效。
  `pre-commit` 拦「改了 `dsh/` 没升版 / 文档数字对不上」，`commit-msg` 拦标题格式。

**数据与不可逆操作**

- **不要新增任何自动删除用户作品的路径**（两半都是）：归档只是改字段；记录淘汰、清空记录都不得碰作品目录。
  已完成、尤其已归档的结果往往还没导出，应用/插件里那份就是唯一的一份。
- **不读真实用户数据**：`~/.glow/`、用户图片目录一律不碰；验证用临时 HOME + 合成数据。
- 批量导出 PDF：**安卓不跟进**（用户决定整块撤掉，插件保留）。

## 4. 交付门槛（每条交付都要过，不是可选）

| 半边 | 命令 | 硬性要求 |
| --- | --- | --- |
| 插件 | `cd dsh; npm run verify` | 语法 + 文档一致性 + 八支回归全绿 |
| 安卓 | `tools\build-android.ps1 -Test` + `tools\verify-android-device.ps1` | 单测全绿 **且** 设备门禁通过 |

- 安卓设备门禁会起模拟器、装本次 APK、逐屏断言、留证据到 `build/device-verify/`。**没跑过就不算验过**。
- 做不到真机验证就如实标注（插件 Web 层、安卓真机手感都是这一类）；**不要用“应该没问题”代替**。
- 交付话术：受众是不懂技术的业务负责人——结论先行 → 交付了什么 → 验收结论 → 需要用户做什么。
  不写客套、不复述问题、不贴大段代码；术语紧跟一句大白话；没做的事直说“没做/未验证”。

## 5. 工具与环境的通用坑

| 坑 | 表现 | 正确做法 |
| --- | --- | --- |
| `… \| Select-Object -First N` 截流 | PowerShell 收满 N 条就掐断上游，命令返回成功、结果还是旧的 | 重定向到日志文件再筛 |
| PowerShell 5.1 读无 BOM 的 `.ps1` | 中文注释变乱码甚至解析失败 | 工具改过脚本后确认 BOM 还在（`UTF8Encoding($true)`） |
| 标量上 `.Count` | 断言恒过、累计数永远是 0 | 先 `@(...)` 包成数组再计数 |
| 双引号里的 `` `n ``、`$( )` 与花括号 | 写成字面量或提前展开，生成的 JSON/代码被破坏 | 单引号拼接，或落成临时脚本文件再执行 |
| `.Replace()` 静默不中 | 以为改了，其实没匹配上 | 改完立刻 `Select-String` 复核 |
| `Select-String -Path a.md,b.md` | 只输出 basename，容易改错同名文件 | 看 `$_.Path` 全路径，或分开查 |
| CRLF 警告 | 提交时提示换行将被替换 | 仓库统一 LF，忽略即可 |

## 6. 一页速查

```powershell
cd D:\JKWorkSpace\glow\dsh
npm run verify            # 插件全量回归 + 文档一致性
git commit -m "dsh: <结果>"   # 钩子会校验版本、记录、标题、文档
git push origin main      # 需先开本机代理（127.0.0.1:7890）
```

```powershell
cd D:\JKWorkSpace\glow
powershell -NoProfile -ExecutionPolicy Bypass -File tools\build-android.ps1 -Test
powershell -NoProfile -ExecutionPolicy Bypass -File tools\verify-android-device.ps1   # 门禁，交付前必跑
node tools/check-android-docs.mjs                                                    # 安卓文档数字自查
```

版本历史与每版“去掉了什么”看根 `CHANGELOG.md`。
