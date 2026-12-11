# dsh-feiyu-etiquette（肥鱼社交礼仪）

评论发出去之前先判断，再说话。**两次判断 + 处置矩阵**（2026-12-11 零点定稿）：

```
待发评论 + context（videoTitle / videoDescription）
        │
        ▼
第一判：视频两类（纯规则，不调模型）
        │
   ┌────┴──────────────────────────────┬──────────────────────────────┐
   │ 视频相关                            │ 视频无关
   ▼                                    ▼
relevantPolicy="allow"（默认）        unrelatedPolicy="block"（默认）
  ├ 技术 → pass                        └ 全部 block(unrelated_video_block)
  ├ 二创 → rewrite（fail-closed）         不分类、不调模型
  └ 无关 → block
relevantPolicy="block"                unrelatedPolicy="allow"
  └ 全部 block(relevant_video_block)     ├ 技术 → block(unrelated_video_tech_block)
                                          ├ 二创 → block(unrelated_video_fanwork_block)
                                          └ 无关 → rewrite（必须过改写器，失败 block）
```

| 档位（评论三档） | 含义 | 相关视频 + allow 时 |
| --- | --- | --- |
| `strong-tech` | 与肥鱼的技术身份强相关 | 放行原文（不改写、不套鱼八股） |
| `fanwork` | 肥鱼二创 = 关于肥鱼 + 无关技术（技术词优先） | **必须**经改写器改写；没开/超时/失败/输出不合格 → 一律 block |
| `unrelated` | 不相关 | 默认闭嘴 |

核心是 **fail-closed**：改写器抛错、连不上、返回空、超时、照抄原文，全部落 `action=block`，
调用方不得把原文发出去，也不得自己改写绕过。二创定义不加拟人口吻。

## 安装

包名 `dsh-feiyu-etiquette`，独立 DSH 插件包（ESM、零运行时依赖）：

```bash
dsh plugin add dsh-feiyu-etiquette
```

或从本地目录 / tgz 安装（开发期与离线发布包用这个）：

```bash
dsh plugin add ./dsh-feiyu-etiquette
# 或者：dsh plugin add ./dsh-feiyu-etiquette-0.1.0.tgz
```

`package.json` 里 `dsh.bundle.patch` 指向 `cordis.patch.yml`，安装时由 DSH 自动插入层栈。
本仓库内的验证方式：

```bash
node --check index.js
node --check lib/settings.js && node --check lib/classify.js
node --check lib/rewriter.js && node --check lib/gate.js
node --test "test/*.test.js"
```

## 设置页（DSH 设置 → 肥鱼社交礼仪）

装好后 DSH 设置里多一个「肥鱼社交礼仪」页（`settings.section` slot，order 75），三张卡片：

1. **小模型服务**：状态灯（未启动 / 启动中 X.Xs / 已就绪 X.Xs / 正在停止 / 失败原因）、
   `启动服务`、`停止服务`；启动中每 500ms 轮询 `/service/status` 显示计时。
2. **启用改写器**：勾选 `rewriter.enabled`；勾选后显示「按需自动启停」——
   默认**改写时自动启动、改完立即停**（省显存），也可设 `service.idleStopAfterMs>0` 空闲 N ms 后停；
   服务未就绪时勾选会提示「二创评论会因服务未就绪而闭嘴」，保存后按 fail-closed 执行。
3. **视频策略**：`video.relevantPolicy` / `video.unrelatedPolicy` 两个开关，保存即写入 `config.json`。

固定目录（插件根目录，**不填路径**）：

```
dsh-feiyu-etiquette/
├─ launcher/llama-server.exe      # Windows；其他平台 llama-server
├─ models/qwen3-merged-aigc_zhv3-Q4_K_M.gguf
├─ index.js
└─ client.js
```

启动时 `cwd` 指到 `models/`，`-m` 只传裸文件名，绕开 llama.cpp 的 ANSI 中文路径坑。
缺文件时设置页显示可读错误（缺启动器 / 缺模型并列出 `models/` 下的 `.gguf`）。

**按需启停**：`rewriter.enabled=true` 时，gate 在需要改写前调用
`service.ensureRunning({ timeoutMs: service.startupTimeoutMs })`——未运行就自动 spawn 并等就绪，
已运行直接用；多个改写并发时共享同一个启动 promise（幂等，不重复 spawn）。启动失败/超时 → block
（理由码 `rewriter_error` / `rewriter_timeout`）。改写完成后按 `service.idleStopAfterMs` 停服务：
`0`（默认）= 改完立即停，`>0` = 空闲 N ms 后停。`rewriter.enabled=false` 时永远不启动。
每次判定把本次启动耗时记进 `serviceStartMs`（返回与审计都有）。

## 工作区隔离

本工具只在 **B 站巡游鱼工作区（bili-mode）** 可见，其他工作区的会话里被 `tools.restrict` 隐藏
（照 `dsh-bili-gate` 的机制：`agent/created`、`agent/disposed`、`tools/change` 时判定。
注意 `restrict()` 自身会触发 `tools/change`，所以 `tools/change` 用 `queueMicrotask` 合并、
`rescan` 防重入、`hide` 按 agent 幂等——否则会同步无限递归把主线程占死）。

两条判据任一命中即放行：

1. 会话的智能体预设 id === `bili-mode`；
2. 会话工作区（`session.header.cwd`，`session.cwd` 作兼容兜底）等于或位于
   `c:\users\18025\desktop\b站巡游鱼` 之下。

非 B 站工作区 → `agent.ctx.tools.restrict({ deny: ['feiyu_etiquette_decide'] })`；判定为 B 站 →
撤销此前误挂的 restrict。设置页是全局 UI，无法按会话隐藏，页面顶部已标注
「仅 B 站巡游鱼工作区（bili-mode）生效」。

API（客户端用，也可 curl）：

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/dsh-feiyu-etiquette/api/settings` | 读设置 |
| POST | `/dsh-feiyu-etiquette/api/settings` | 校验 + 持久化（非法值 400，不写文件） |
| GET | `/dsh-feiyu-etiquette/api/service/status` | 服务状态（客户端轮询用） |
| POST | `/dsh-feiyu-etiquette/api/service/start` | **非阻塞**启动，立即返回 `starting` |
| POST | `/dsh-feiyu-etiquette/api/service/stop` | 停止（Windows 用 `taskkill /T /F` 杀进程树） |

## 改写器（可选，无界面备用）

只有「二创」评论需要改写器；插件默认 `rewriter.enabled=false`，不开就是二创全部 block。需要放行时准备两样（日常用上面的设置页启动，本节给不想用设置页的场景）：

1. **llama-server**（llama.cpp 的 OpenAI 兼容服务端）：从 <https://github.com/ggml-org/llama.cpp/releases> 下载 Windows 预编译包（`bin-win-vulkan-x64` 或 `bin-win-cpu-x64`），解压后把 `llama-server.exe` 放进插件的 `launcher/` 目录。
2. **模型**：`qwen3-merged-aigc_zhv3-Q4_K_M.gguf`（1.1 GB），从 HuggingFace `skskk/aigc-rewriter` 或镜像站下载，放进插件的 `models/` 目录。
   - 原版权重（bf16 safetensors，3.2 GiB，供自行转换/自建服务）：ModelScope <https://www.modelscope.cn/models/ZeroAndFish/aigc-rewriter-original>。

无界面启动（备用）：

```bat
launcher\启动改写器-压缩版.cmd     :: 8181，Q4_K_M，有 GPU 就用 GPU
```

脚本只做四件事：找 `llama-server.exe`、找 gguf、校验 GGUF 文件头、启动；**不改系统设置、不自动下载、不写注册表、不设开机自启**。只做预检不启动：加 `-CheckOnly` 参数（`launcher\启动改写器-压缩版.cmd -CheckOnly`）。

> **Windows 已知限制（来自 llama.cpp 上游）**：llama.cpp 在 Windows 上用 ANSI 代码页打开模型文件，路径含中文等非 ASCII 字符时会报 `failed to open GGUF file (No such file or directory)`。本仓库启动器已规避：先 `cd` 到模型所在目录、再用裸文件名（纯 ASCII）启动。目录名可以含中文，**模型文件名请保持纯 ASCII**。

## 配置

配置文件：`<DSH_HOME>/feiyu-etiquette/config.json`（不存在就用默认值——默认 `rewriter.enabled=false`，
也就是二创评论默认全部闭嘴）。完整字段见 `config.example.json`，要点：

- `video.relevantKeywords` / `video.patterns`：第一判「视频两类」的词表（`keywords` 子串、
  `patterns` 正则源串，带 `i` 标志）。出厂词 = 肥鱼身份词 + 技术词；
- `video.relevantPolicy`：视频相关时 `allow`（默认：按评论三档处置）或 `block`
  （全部 `block(relevant_video_block)`，不分类、不调模型）；
- `video.unrelatedPolicy`：视频无关时 `block`（默认：全部闭嘴，**不分类、不调模型**）或
  `allow`（仍跑评论分类：技术/二创直接 block，只有无关评论必须经改写器，未开启/失败 → block）；
- `service.port`：小模型监听端口（默认 8181，与 `rewriter.compressed.baseUrl` 的端口保持一致；
  改端口要两处一起改）；
- `service.startupTimeoutMs`：启动等待就绪的超时（默认 60000ms）；
- `service.modelFile`：`models/` 下的模型文件名（默认压缩版 `qwen3-merged-aigc_zhv3-Q4_K_M.gguf`）；
- `service.autoStart`：`true`（默认）时 `rewriter.enabled` 允许按需自动启动；`false` 时只用设置页
  手动预启的服务，服务没起就 block（fail-closed）；
- `service.idleStopAfterMs`：改写完成后多久停服务，`0`（默认）= 立即停，`>0` = 空闲 N ms 后停；
- `rewriter.enabled`：默认 `false`，手动改 `true` 才允许改写放行；
- `rewriter.backend`：只支持 `compressed`（压缩版 Q4_K_M，8181）。原版后端已不再内置（原版权重见上方 ModelScope 链接，供自行转换/自建服务），
  写成其他值会校验报错，运行时按非法 backend 走 `rewriter_error`（fail-closed 不变）；
- `rewriter.timeoutMs`：总超时预算（100..600000ms），**含重试与退避在内**（SKILL 5.4 口径）；
- `rewriter.maxRetries`：只对连接失败 / 429 / 5xx 重试（0..5）；
- `rewriter.validation`：`minChars` / `maxChars` 绝对长度、`minRatio` / `maxRatio` 相对原文比例
  （默认 0.5 / 1.6，SKILL 5.4）、`ngram` / `maxCopyRatio`（原文 n-gram 在输出里的覆盖率 ≥
  该值即判照抄）；`prompt` 非空时整体替换内置提示词；
- `classify.order`：判定优先级，默认 `["strongTech","fanwork","unrelated"]`；
  改成 `["fanwork","strongTech","unrelated"]` 可让二创优先；
- `classify.{strongTech,fanwork,unrelated}`：每档 `keywords`（子串，英文不分大小写）+
  `patterns`（正则源串数组，带 `i` 标志）；`rules` 是清单草案里的字段名，语义与 `patterns`
  等价（字符串或字符串数组）；坏正则跳过并记 warning，不阻断启动；
- `classify.default`：全部未命中时的归属，默认 `unrelated`；
- `audit.enabled` / `audit.maxBodyChars`：审计开关与正文截断长度（默认 200 字）；
- `audit.includeText`：是否把评论正文写进审计，**默认 `false`**（清单第四节与 SKILL 第 7 节都
  要求「审计不写评论正文/昵称」）。确实需要正文时设成 `true`。

配置改完不用重启：工具每次调用都重新读文件。校验错误不会静默改成合法值——非法 `backend`
会让二创判定直接 `block(rewriter_error)`，这是刻意的。

## 工具：`feiyu_etiquette_decide`

**告知式（省 token）**：工具描述先声明——在 bili-mode 下，视频无关一律不写评论（不要调用工具尝试
绕过）；相关视频里技术类可直接写、二创必须调本工具改写；这些规则已前置告知，违背会被拦截。
gate 逻辑不变；返回里带 `advice` 告诉调用方下一步怎么做。

```jsonc
// 入参（与 SKILL.md 第 4 节一致；text/source 是兼容别名）
{ "comment": "待发评论正文（必填，原样传入）",
  "context": { "videoTitle": "视频标题", "videoDescription": "", "author": "", "isOwnVideo": false },
  "includeSettings": false }

// 返回
{ "action": "pass|rewrite|block", "category": "strong-tech|fanwork|unrelated",
  "videoCategory": "relevant|unrelated",
  "reason": "理由码", "advice": "下一步建议", "rewritten": "改写后正文（仅 rewrite）",
  "serviceStartMs": 1200, "latencyMs": 12, "auditWritten": true }
```

- `category` 始终是那三档之一（**不新增枚举**）：没跑分类的路径（两种 `block` 策略）固定回
  `unrelated`；跑了分类的路径（相关 + allow、无关 + allow）给出实际评论档位；
  `videoCategory` 单独标明视频维度。
- `videoCategory` 由第一判给出；context 里没有 `videoTitle` / `videoDescription` 时
  按 `unrelated` 处理：**缺信息 = 不可信 = 闭嘴**，默认 `block(unrelated_video_block)`；
  只有 `unrelatedPolicy="allow"` 时才按新矩阵处理（技术/二创 block，无关评论强制改写）。

理由码：

| 理由码 | action | 含义 |
| --- | --- | --- |
| `strong_tech_pass` | pass | 强相关技术，放行原文 |
| `relevant_video_block` | block | 视频相关 + `relevantPolicy="block"`：全部 block，不分类不调模型 |
| `unrelated_video_block` | block | 视频无关（含 context 缺失）+ 默认策略：不分类、不调模型 |
| `unrelated_video_tech_block` | block | 视频无关 + `allow`，评论是技术类 |
| `unrelated_video_fanwork_block` | block | 视频无关 + `allow`，评论是二创类 |
| `unrelated_video_rewritten` | rewrite | 视频无关 + `allow`，无关评论强制改写成功 |
| `unrelated_default_block` | block | 视频相关但评论不相关，默认闭嘴 |
| `rewriter_disabled` | block | 二创但改写器未开启 |
| `rewriter_timeout` | block | 改写超时 |
| `rewriter_invalid_output` | block | 空 / 长度不合格（绝对或相对原文）/ 照抄原文 |
| `rewriter_error` | block | 连接失败 / 非 2xx / 响应不是合法 JSON / backend 配置非法 |
| `fanwork_rewritten` | rewrite | 改写成功，可发 `rewritten` |
| `internal_error` | block | 未预料异常兜底（已列入 SKILL 5.4；调用方同样当 block） |

审计日志：每次判定往 `<DSH_HOME>/feiyu-etiquette/audit.jsonl` 追一行 JSON，核心字段与 SKILL
第 7 节一致：`time` / `category` / `action` / `reason` / `rewriter`（`disabled`|`ok`|`timeout`|
`error`|`invalid_output`）/ `latencyMs`，另附 `videoCategory` / `videoMatched` / `bucket` /
`matched` / `backend` / `attempts` / `serviceStartMs` / `isOwnVideo` 等诊断字段。无关视频直接 block 时同样落审计
（`rewriter="disabled"`）。默认不写评论正文与昵称（`audit.includeText=true` 可开，截断到
`maxBodyChars`）；写失败不影响判定。

## 与任务清单第四节的对应

| 清单约定 | 本实现 |
| --- | --- |
| `classify.{档}.keywords` / `rules` | 支持；`rules` 与 `patterns` 等价（正则源串） |
| `rewriter.enabled` 默认 false | 一致 |
| `rewriter.backend` 只支持 compressed | `resolveBackend()` 单一判据；非法值 → 二创判定 `block(rewriter_error)` |
| 判定输出 `{action, category, reason, rewritten?, latencyMs}` | 一致（另附 `videoCategory` / `bucket` / `matched` / `attempts` / `auditWritten`） |
| 两次判断（视频两类 → 评论三档） | 新增：清单第四节是旧三判口径，第一判与无关视频策略按零点拍板实现 |
| 审计每行 JSON：时间/类别/动作/理由码/改写器状态 | 一致（`time/category/action/reason/rewriter/latencyMs`）；默认不写正文 |
| 理由码七个 | 全部实现，另加 `internal_error` 兜底 |

## 与 SKILL.md 的契约对齐

`skills/feiyu-etiquette/SKILL.md`（规则鱼产出）是规则与调用姿态的权威描述，本实现已按它对齐：

| SKILL.md 约定 | 本实现 |
| --- | --- |
| 入参 `comment` + `context.{videoTitle,videoDescription,author,isOwnVideo}` | 一致；`text`/`source` 为兼容别名 |
| 第 4 节「无关视频路径不产出三档」 | 一致：无关 + `block` 路径不产出三档；无关 + `allow` 按 2026-12-11 新矩阵仍跑三档（技术/二创 block、无关改写），SKILL 已同步 |
| 第 1 节视频两类（relevant / unrelated） | 一致：`lib/video.js` 纯规则判定；context 缺失按 unrelated（缺信息=不可信） |
| 输出 `action/category/reason/rewritten?/latencyMs` | 一致；`rewritten` 只在 `rewrite` 时出现 |
| 超时「含重试在内超过 timeoutMs」 | 总预算语义：deadline 覆盖重试与退避 |
| 非 2xx / 非 JSON 响应 → `rewriter_error` | 一致（`bad_response` 归 `rewriter_error`） |
| 长度异常 < 原文×0.5 或 > 原文×1.6 → `rewriter_invalid_output` | `validation.minRatio/maxRatio` 默认 0.5/1.6 |
| 审计不写评论正文与昵称 | `audit.includeText` 默认 `false` |
| 第 7 节审计 `rewriter` 状态枚举 | `disabled/ok/timeout/error/invalid_output` |
| 第 6 节 `rules` = 正则源串（字符串或字符串数组，编译失败跳过并记 warning） | 一致 |

## 与 SKILL.md 的关系

- 本包负责**机制**：分类、改写客户端、状态机、理由码、审计；
- `skills/feiyu-etiquette/SKILL.md`（规则鱼产出）负责**规则**：什么算强相关技术、什么算二创、
  什么时候必须调用工具、调用后该说什么。两者通过同一套理由码和 `config.json` 字段对齐；
- SKILL.md 只描述「必须调用 + fail-closed 后果」，不重复实现判定逻辑；规则调整改 `config.json`，
  不改代码。

## 边界

- 不自动评论、不碰 B 站 API：本插件只回答「这条能不能发、要怎么发」；
- 无第三方运行时依赖，HTTP 走 `node:http` / `node:https`；
- 未在真实 DSH 宿主里装载验证（开发环境只做了模块级与 mock 服务级验证）。

## License

插件本体 MIT。第三方组件与模型许可（llama.cpp MIT、改写器模型 HuggingFace 标注 MIT、Qwen3 基座 Apache-2.0）见仓库内 `NOTICE`。
