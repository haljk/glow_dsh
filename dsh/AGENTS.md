# 插件侧研发基线（DSH 插件 · 阁楼）

> 在 `dsh/` 下开工前先读这一份。**仓库通用规则（提交前缀、版本口径、钩子、数据红线）见根 `AGENTS.md`**，
> 本文只写这一半的细节。冲突时：代码 > 本文 > `dsh/DESIGN.md` > 其它文档。

## 1. 代码在哪，各管什么

| 文件 | 行数（2026-12-05） | 职责 |
| --- | --- | --- |
| `dsh/index.js` | ~3400 | 宿主：路由、设置与配置导入导出、任务队列与重试、结果落盘、常用提示词、参考图副本、PDF 用的文件接口 |
| `dsh/client.js` | ~7000 | 单文件客户端：面板、画质/尺寸、常用提示词与管理浮层、作品区两页签、画廊（大图 + 缩略图带 + 右侧竖排） |
| `dsh/tools/check-*.mjs` | — | 八支回归脚本，一个区域一支，别写“万能大脚本” |
| `dsh/docs/*` | — | `DETAIL.md` 用户手册、`PRODUCT-DESIGN.md` 产品意图、`CONFIG-EXCHANGE.md` 与安卓的配置契约、`image-service-reference.md` 服务契约 |

## 2. 架构要点（改之前先懂）

- **宿主拥有逻辑，界面只负责呈现**：指令拼装（仅文生图五格）、尺寸归一的两侧各自计算、任务状态机、落盘都在 `index.js`。
- **精修永远直发**：用户写什么就发什么，宿主不拼模板/职责句/保留句/计数句/封闭句；`/presets`、`/prompt` 都已 404。
- **精修只收一张图**：再选图或 Ctrl+V 是**覆盖**当前那张（提示“已替换为这张图”）。
- **队列优先**：`POST /v1/images/jobs` + 轮询；提交阶段 30 秒预算、4 次重试、429 平移预算；失败记录可“重试 / 填回面板”。
- **结果与参考图副本**：`~/.glow/tasks/<id>/ref-N.png`（插件的账）+ 作品旁 `.ref-1.png`（受设置控制）；
  内存里没有字节时按本机任务号回任务目录读，`/taskref` 同时接受本机与服务端任务号，结果名独占创建。
- **列表分页**：`/history` 支持 `offset`（非负整数，小数向下取整）、`limit` 夹到 200、`counts` 永远给全量；
  归档箱首屏 200 + “已显示 X / 共 N 张” + “加载更多”；批量导出逐页读到读不满为止（硬上限 20 页）。
- **生效方式**：改了 `index.js` 必须**重启 DSH**（Host 半边只在启动时加载，刷新页面不会重载）；只改 `client.js` 刷新页面即可。
  只刷新不重启会留下「界面新的、后端旧的」半新状态。

## 3. 验证与数字同步

```powershell
cd dsh
npm run verify        # 语法 + 文档一致性 + 八支回归，1327 项，约 60 秒
npm run docs:check    # 只查文档与代码是否一致（提交前钩子跑的就是它）
npm run docs:sync     # 实跑一遍回归，把断言数写回 tools/doc-counts.json
npm test              # 纯函数（214）
npm run test:host     # Host 防护（284）
npm run test:client   # 界面规则（582）
npm run test:gallery  # 作品画廊（125）
npm run test:e2e      # 直发 46 + 取消/取回 32 + 通知 18 + 通知 26
```

**断言数一改，必须同步这几处**（`docs:check` 会逐条比对，`doc-counts.json` 是基线）：

`tools/doc-counts.json` → 根 `README.md` → `dsh/README.md`（两处）→ `dsh/DESIGN.md`（结构表与 §12）→ `dsh/VERIFICATION.md`（头表与 §8）→ `CHANGELOG.md` 该版条目。

数字在脚本里静态算不准（大量断言写在循环里），所以基线靠 `docs:sync` 实跑刷新；`docs:check` 只比对“文档 ↔ 基线”与代码常量。

## 4. 这一半的版本纪律

- 动过 `dsh/` 任一文件 → **同一条提交**里把 `dsh/package.json` 的 version 升一位，并在 `CHANGELOG.md` 的「DSH 插件」节补同名 `### x.y.z` 标题。修复升补丁位、新增能力升次版本位、改对外契约升主版本位。
- 只改 `android/` 时不要碰 `dsh/package.json`。
- 确需跳版（如纯错别字）：`GLOW_SKIP_VERSION_CHECK=1` 提交，并在正文写明原因。
- 推送依赖本机代理（`http.proxy=127.0.0.1:7890`，Clash）：代理没开时 `git push` 会失败，先开代理，不要改远端地址绕。

## 5. 干活方式

1. **开工先锁目标与验收口径**，把它拆成可勾的清单逐项推进；中途不换目标、不缩范围、不改验收标准。
   自己查得到、判断得了、修得动的一律自己做完；只有真阻塞（缺凭据、外部服务不可用、必须由人拍板）才停下问。
2. **交付前必须独立验收**：派一个**新建的**子 Agent（不是 fork），唯一输入是「用户原需求原文 + 交付物路径 + 验收标准」，
   要求逐项给「通过 / 不通过」并列出缺失项。不通过就修，修完重新验；只有单句问答、无交付物时才可免。
3. **大改（>2 个区域）派子 Agent 并行**，按文件划分互不重叠的写入范围：
   - 宿主侧：`index.js` + `check-glow / check-host-guards / check-edit-verbatim`
   - 界面左栏：`client.js` + `check-client-rules.mjs`
   - 作品区/画廊：`client.js`（与左栏**必须串行**，同一文件）+ 独立 `check-client-gallery.mjs`
   - 文档：`DESIGN.md` 一支、说明类文档一支
4. **同一文件不允许两个 Agent 同时写**。已经撞过一次（画廊 vs 对比模式），裁决顺序后一位重做返工最贵。
5. **每处修复配“反向验证”**：把行为改回去，确认对应断言会红——否则断言是空的。
6. **界面任务先用 `modern-web-guidance`** 技能检索（`dialog`、`drag-and-drop`、`dynamic-sort`、`accessibility` 等），
   交付时按技能要求写一段 `### Modern Web Guidance` 说明用到的规则原文。

## 6. 已经踩过的坑

| 坑 | 表现 | 正确做法 |
| --- | --- | --- |
| 读用户真实数据 | `~/.glow/` 的设置/任务/常用提示词、`Pictures/glow` 里的图 | 验证一律用**临时 HOME + 合成图片**（`mkdtemp`）；判断“用户那边为什么少了几张”走代码推导 + 合成数据复现 |
| `Select-String -Path a.md,b.md` 只输出 basename | 误以为是根 `README.md`，实际是 `dsh/README.md`，改错文件 | 用 `$_.Path` 看全路径，或分开查 |
| `.Replace()` 静默不中 | 以为改了，其实没匹配上 | 改完立刻 `Select-String` 复核 |
| 临时 HOME 残留 | `npm run verify` 在系统临时目录留一堆空 `glow-*` 目录 | 正常现象；仓库内必须干净 |
| 时序类断言偶发红 | 取消状态、重试取图读一次就断言 | 改成 `waitFor` 等状态落地，别放宽断言 |
| 文档数字漂移 | 同一文档前后两处数字不同 | `docs:check` + 交付前跑一次完整审查 |
| 未升版提交 | 钩子拦下 | 一次迭代一个版本，`CHANGELOG` 写清“去掉了什么/改成了什么/断言变化” |
| Web 层无法真机渲染 | 本机没有可渲染浏览器/需要启动令牌 | 界面结论只能到“假 React/DOM 断言”，标成**待真机确认**，不得声称已验证 |
