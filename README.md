# Glow（阁楼）

一个人的图像工作室，同一个仓库里放两个版本。所有推理都走局域网里的本地模型服务，不经过任何第三方接口。插件版可切两套出图服务（H3 / Qwen）。

> 阁楼 = 一个人的小工作室；glow = 图像的光与质感。

## 这个仓库里有什么

| 目录 | 是什么 | 入口 |
| --- | --- | --- |
| `dsh/` | **DSH 插件版**（在 DeepSeek Harness 里跑），本目录之外没有别的 package | `dsh/package.json` |
| `android/` | 安卓版，Gradle 工程 | `android/` |
| `design/glow-app/` | 安卓新版界面设计稿（静态 HTML，供设计工作台预览；不参与构建，不产出 APK/插件） | `design/glow-app/home.html` |
| `tools/` | 两边的构建、调试与校验脚本 | 见下 |
| `dist/` | 构建产物（APK 等），**不入库** | — |

两个版本共用同一套产品口径与术语，但代码、构建、版本号各自独立。

## 30 秒上手

**插件版**（命令在 `dsh/` 里跑，不在仓库根）：

```powershell
cd dsh
npm run verify        # 语法检查 + 文档一致性检查 + 全部回归脚本，1885 项，约 60 秒
```

装进 DSH：在「插件」页面用「添加插件」选 **`dsh/` 子目录**（不是仓库根目录），刷新页面后左侧出现「阁楼」。
配置、两种出图场景、已知限制见 [dsh/README.md](dsh/README.md) 与 [dsh/DESIGN.md](dsh/DESIGN.md)。

> 改完代码怎么生效：**改了 `dsh/index.js` 必须重启 DSH**（Host 半边只在启动时加载，刷新页面不会重载）；
> 只改 `dsh/client.js` 刷新页面即可。只刷新不重启会留下「界面是新的、后端是旧的」半新状态。
> 详见 [dsh/README.md](dsh/README.md) 的「维护与发布」。

**安卓版**：

```powershell
.\tools\build-android.ps1     # 镜像到 ASCII 目录 → 按提交数生成版本号 → 产物写进 dist/（单测默认不跑，加 -Test 才跑）
```

需要本机 JDK 21 与 Android SDK；脚本里的 SDK/Gradle 路径是本机约定，换机先改脚本顶部的路径常量。
界面规范、任务模型与真机验证记录见 [android/DESIGN.md](android/DESIGN.md)。

## 提交与版本口径

**提交只有一个地方：本仓库根目录。** `dsh/` 与 `android/` 都不单独建仓库，也不要在子目录里 `git init`。

**提交信息写成 `范围: 结果`**，一眼看出改了哪半边：

```
dsh: keep the size a reused result was made with
android: ...
repo: add a root README that says which half lives where
```

- 范围只有 `dsh` / `android` / `repo` 三种；结果写「改完之后是什么样」，不写「改了哪几行」。
- 一条提交只做一件事 **一次迭代就是一件事**：同一版里的几处修复写在同一条提交里，正文逐条列清，别把两件事混进一条。
- 确实要同时改两边时，在正文里分别写清两边各自的结果。
- 命令、路径、排错这类过程信息写进提交正文或文档，不进标题。

**两个版本号的来源不同，从前不联动，现在也不联动**：

| 半边 | 版本号从哪来 | 谁负责动 |
| --- | --- | --- |
| DSH 插件 | 手写语义化版本，写在 `dsh/package.json` | 每次迭代的人 |
| 安卓 | `tools/build-android.ps1` 按提交数推导（`1.1.<提交数>-<短哈希>`） | 构建脚本 |

**插件升版是硬要求**：只要提交里改动了 `dsh/` 下任一文件，同一条提交必须同时做到两件事——把 `dsh/package.json` 的 `version` 往前升一位，并在 [CHANGELOG.md](CHANGELOG.md) 的「DSH 插件」一节补一条同名标题。装了钩子之后这两条不满足就提交不了。

- 升哪一位：修复 → 补丁位；新增能力 → 次版本位；改对外契约 / 破坏兼容 → 主版本位。
- 手动检查（对照 HEAD，暂存与未暂存的改动都算）：`cd dsh; npm run version:check`。
- 钩子还会跑一次**文档一致性检查**：`cd dsh; npm run docs:check`。改了上限、尺寸、默认档、断言数或版本号却没同步文档，它会把 文件:行号 和正确值一起列出来；断言数变了先 `npm run docs:sync` 刷新 `dsh/tools/doc-counts.json`，再改文档。
- 唯一的例外是确认这次不该留在版本史上（例如纯错别字），可临时 `GLOW_SKIP_VERSION_CHECK=1` 提交，但要在提交信息里说明原因。
- 打 tag：插件发版按 `dsh-v<版本号>` 命名（如 `dsh-v1.2.2`；插件已有 `dsh-v1.6.0` 标签，安卓侧是 `v1.1.53`），安卓发版用 `v1.1.x`。**先构建出真实版本号，再按它打 tag** —— 现有 `v1.1.53` 指向的提交按脚本重算是 `1.1.54`，就是先打 tag 后构建造成的错位。

## 每台机器做一次

```powershell
cd dsh
npm run hooks:install     # 装两个提交钩子
```

两个钩子各三行，规则分别写在 `tools/check-version.mjs`（`pre-commit`：版本与变更记录）和 `tools/check-subject.mjs`（`commit-msg`：标题必须是 `范围: 结果`）里；要改规则改这两个文件即可。

## 文档在哪

| 文档 | 内容 |
| --- | --- |
| [dsh/README.md](dsh/README.md) | 插件版：上手、配置、验证、**维护与发布** |
| [dsh/DESIGN.md](dsh/DESIGN.md) | 插件当前行为的权威说明 |
| [dsh/VERIFICATION.md](dsh/VERIFICATION.md) | 插件验证记录与可在真机上复验的清单 |
| [dsh/docs/PRODUCT-DESIGN.md](dsh/docs/PRODUCT-DESIGN.md) | 产品意图：给谁用、为什么这么设计 |
| [dsh/docs/DETAIL.md](dsh/docs/DETAIL.md) | 插件详情页正文（给用户看的说明书） |
| [android/DESIGN.md](android/DESIGN.md) | 安卓版权威说明 |
| [CHANGELOG.md](CHANGELOG.md) | 两边各自的变更记录 |

## License

[MIT](LICENSE)
