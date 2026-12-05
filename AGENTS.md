# 仓库研发基线（Glow / 阁楼）

> 在本仓库任何位置开工前，先读这一份，再读对应子目录的说明。
> 与权威文档冲突时：**代码 > 本文件 > 子目录 `DESIGN.md` > 其它文档**。
> 提交与版本口径以仓库根 `README.md` 为准，本文件只做摘录与落地。
> 基线建立于 2026-12-05（DSH 插件 2.1.6）；数字均为当日实测，改完代码顺手更新对应一行。

---

## 1. 这是什么

一个人的图像工作室，两种交付形态，共用一个仓库、一处提交：

| 目录 | 是什么 | 归属 |
| --- | --- | --- |
| `dsh/` | DSH 插件版（`@local/glow`）：侧边栏面板 + 本地出图/精修 | DSH 侧工作范围 |
| `android/` | 安卓版，Gradle 单模块工程 | 安卓侧工作范围，见 `android/AGENTS.md` |
| `tools/` | 两边的构建、版本与提交校验脚本 | 共享，改它等于改两边流程 |
| `ref/` | 服务端能力与提示词指南（外部资料，只读参考） | 不要当产品文档引用 |
| `dist/` | 构建产物，**不入库** | 构建脚本写 |

**提交只有一个地方：仓库根。** 不在子目录 `git init`。

## 2. 铁律（违反即返工）

1. **不读真实用户数据**：`~/.glow/`（设置、任务、常用提示词）与用户图片目录（`C:\Users\ASUS\Pictures\glow`）。
   所有验证一律用**临时 HOME + 合成图片**（`mkdtemp`）。需要判断“用户那边为什么少了几张”时，走代码推导 + 合成数据复现，不要去看他的文件。
2. **不把 `android/` 混进 DSH 的提交**。两侧各改各的，提交正文分别写清。
3. **一次迭代一个版本号**：改动 `dsh/` 任一文件 → `dsh/package.json` 升一位 + 根 `CHANGELOG.md` 加同名 `### x.y.z` 标题。
   修复升补丁位、新增能力升次版本位、改对外契约升主版本位。
4. **提交标题是「范围: 结果」**，范围只有 `dsh` / `android` / `repo` 三种；结果写“改完是什么样”，不写“改了哪几行”。
5. **交付前必须独立验收**：派一个**新建的**子 Agent（不是 fork），唯一输入是“用户原需求原文 + 交付物路径 + 验收标准”，要求逐项给「通过 / 不通过」。不通过就修，修完重验。
6. **不能真机验证就如实说**：DSH 插件的 Web 层需要启动令牌，本机没有可渲染的浏览器环境。界面只能到“假 React/DOM 断言”这一层，任何“看起来对不对”的结论必须标注为**待真机确认**，不得声称已验证。

## 3. 提交前会自动发生什么

钩子装在 `.git/hooks`，每台机器跑一次：`cd dsh; npm run hooks:install`

| 钩子 | 做的事 | 规则位置 |
| --- | --- | --- |
| `pre-commit` | ① 改了 `dsh/` 没升版或有改无记录 → 拦下 ② 文档与代码数字对不上 → 拦下 | `tools/check-version.mjs`、`dsh/tools/check-docs.mjs` |
| `commit-msg` | 标题必须是 `范围: 结果` | `tools/check-subject.mjs` |

确需跳过版本检查：`GLOW_SKIP_VERSION_CHECK=1`，并在提交正文写明原因。

**推送依赖本机代理**：git 配了 `http.proxy=127.0.0.1:7890`（Clash）。代理没开时 `git push` 会失败（连 127.0.0.1:7890 拒绝连接），直连 github.com 也不通——开代理再推，不要改远端地址绕。

## 4. 验证与数字同步

```powershell
cd dsh
npm run verify        # 语法 + 文档一致性 + 八支回归，1327 项，约 60 秒
npm run docs:check    # 只查文档与代码是否一致（提交前钩子跑的就是它）
npm run docs:sync     # 实跑一遍回归，把断言数写回 tools/doc-counts.json
npm test              # 只跑纯函数（214）
npm run test:host     # Host 防护（284）
npm run test:client   # 界面规则（582）
npm run test:gallery  # 作品画廊（125）
npm run test:e2e      # 直发 46 + 取消/取回 32 + 通知 18 + 通知 26
```

**断言数一改，必须同步这几处**（`docs:check` 会逐条比对，`doc-counts.json` 是基线）：

`tools/doc-counts.json` → 根 `README.md` → `dsh/README.md`（两处）→ `dsh/DESIGN.md`（结构表与 §12）→ `dsh/VERIFICATION.md`（头表与 §8）→ `CHANGELOG.md` 该版条目。

数字本身在脚本里静态算不准（大量断言写在循环里），所以基线靠 `docs:sync` 实跑刷新；`docs:check` 只比对“文档 ↔ 基线”与代码常量。

## 5. DSH 插件：代码在哪，各管什么

| 文件 | 行数（2026-12-05） | 职责 |
| --- | --- | --- |
| `dsh/index.js` | ~3400 | 宿主：路由、设置与配置导入导出、任务队列与重试、结果落盘、常用提示词、参考图副本、PDF 用的文件接口 |
| `dsh/client.js` | ~7000 | 单文件客户端：面板、画质/尺寸、常用提示词与管理浮层、作品区两页签、画廊（大图 + 缩略图带 + 右侧竖排） |
| `dsh/tools/check-*.mjs` | — | 八支回归脚本，一个区域一支，别写“万能大脚本” |
| `dsh/docs/*` | — | `DETAIL.md` 用户手册、`PRODUCT-DESIGN.md` 产品意图、`CONFIG-EXCHANGE.md` 与安卓的配置契约、`image-service-reference.md` 服务契约 |

**架构要点（改之前先懂）**

- **宿主拥有逻辑，界面只负责呈现**：指令拼装（仅文生图五格）、尺寸归一的两侧各自计算、任务状态机、落盘都在 `index.js`。
- **精修永远直发**：用户写什么就发什么，宿主不拼模板/职责句/保留句/计数句/封闭句；`/presets`、`/prompt` 都已 404。
- **精修只收一张图**：再选图或 Ctrl+V 是**覆盖**当前那张（提示“已替换为这张图”）。
- **队列优先**：`POST /v1/images/jobs` + 轮询；提交阶段 30 秒预算、4 次重试、429 平移预算；失败记录可“重试 / 填回面板”。
- **结果与参考图副本**：`~/.glow/tasks/<id>/ref-N.png`（插件的账）+ 作品旁 `.ref-1.png`（受设置控制）；
  内存里没有字节时按本机任务号回任务目录读，`/taskref` 同时接受本机与服务端任务号，结果名独占创建。
- **列表分页**：`/history` 支持 `offset`（非负整数，小数向下取整）、`limit` 夹到 200、`counts` 永远给全量；
  归档箱首屏 200 + “已显示 X / 共 N 张” + “加载更多”；批量导出逐页读到读不满为止（硬上限 20 页）。

## 6. 干活方式

1. **开工先锁目标与验收口径**，把任务拆成可勾的清单（todo），中途不换目标、不缩范围。
2. **大改（>2 个区域）派子 Agent 并行**，按文件划分互不重叠的写入范围：
   - 宿主侧：`index.js` + `check-glow/check-host-guards/check-edit-verbatim`
   - 界面左栏：`client.js` + `check-client-rules.mjs`
   - 作品区/画廊：`client.js`（与左栏**必须串行**，同一文件）+ 独立 `check-client-gallery.mjs`
   - 文档：`DESIGN.md` 一支、说明类文档一支
3. **同一文件不允许两个 Agent 同时写**。已经撞过一次（画廊 vs 对比模式），裁决顺序后一位重做返工最贵。
4. **每处修复配“反向验证”**：把行为改回去，确认对应断言会红——否则断言是空的。
5. **UI 任务先用 `modern-web-guidance`** 技能检索（`dialog`、`drag-and-drop`、`dynamic-sort`、`accessibility` 等），交付时按技能要求写一段 `### Modern Web Guidance` 说明用到的规则原文。

## 7. 已经踩过的坑

| 坑 | 表现 | 正确做法 |
| --- | --- | --- |
| PowerShell 双引号里的 `` `n `` | 写成字面量 `n`，JSON/代码被破坏 | 用单引号拼接或写成临时 `.mjs` 文件跑 |
| `$()` 与花括号在 `pwsh` 内联脚本里被展开 | 生成代码语法错误 | 复杂改动落成临时脚本文件，`node file.mjs` 执行 |
| `Select-String -Path a.md,b.md` 只输出**basename** | 误以为是根 `README.md`，实际是 `dsh/README.md`，导致改错文件 | 用 `$_.Path` 看全路径，或分开查 |
| `.Replace()` 静默不中 | 以为改了，其实没匹配上 | 改完立刻 `Select-String` 复核 |
| CRLF 警告 | `index.js`/`client.js` 提交时报 CRLF 将被替换 | 忽略即可，仓库统一 LF |
| 临时 HOME 残留 | `npm run verify` 在系统临时目录留一堆空 `glow-*` 目录 | 正常现象；仓库内必须干净 |
| 时序类断言偶发红 | 取消状态、重试取图读一次就断言 | 改成 `waitFor` 等状态落地，别放宽断言 |
| 文档数字漂移 | 同一文档前后两处数字不同 | `docs:check` + 交付前跑一次完整审查 |
| 未升版提交 | 钩子拦下 | 一次迭代一个版本，`CHANGELOG` 写清“去掉了什么/改成了什么/断言变化” |

## 8. 交付话术

- 受众是**不懂技术的业务负责人**：先说结论（能/不能、结果、建议），再说数据与影响，最后才是“需要你做什么”。
- 不写客套、不复述问题、不贴大段代码；必须出现的术语紧跟一句大白话。
- 完成的默认交付：**结论 → 交付了什么 → 验收结论 → 需要用户做的动作**。
- 没有真机验证、没有做某件事，就直说“没做/未验证”，不要用“应该没问题”代替。

## 9. 一页速查

```powershell
cd D:\JKWorkSpace\glow\dsh
npm run verify            # 全量：1327 项
npm run docs:check        # 文档一致性
npm run docs:sync         # 刷新断言数基线
npm run version:check     # 版本号是否跟上（在 dsh/ 下）
git add ... && git commit -m "dsh: <结果>"   # 钩子会校验版本、记录、标题、文档
git push origin main      # 需先开本机代理
```

版本历史与每版“去掉了什么”看根 `CHANGELOG.md`；用户可见的行为细节看 `dsh/docs/DETAIL.md`。
