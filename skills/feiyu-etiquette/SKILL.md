---
name: feiyu-etiquette
description: 准备在 B 站评论区发评论、回复别人的评论、或判断一条待发评论该不该说时使用——按两判（先判视频、再判评论）决定说不说与怎么说：三档判定（强相关技术／肥鱼二创／不相关）的顺序与边界例子、fail-closed 改写器约定、feiyu_etiquette_decide 调用契约、config.json 设置项对应表。
---

# 肥鱼社交礼仪（feiyu-etiquette）

一条待发评论，**判两遍再说话**：**第一判**看视频属于肥鱼相关还是无关，**第二判**看评论该怎么处置。说不说、怎么说，只由 `feiyu_etiquette_decide` 的返回值决定（见第 4 节），本文件是它的判据说明书。

分两判配合 1.0 的前置禁令，是为了省 token：视频与肥鱼无关时你根本不会生成评论，也根本不会去调本地小模型（改写器）。

第 1.1 节的视频判定与第 2 节的例子，都是**出厂设置（`config.json` 默认值）下的结果**。用户改过 `video.*` 或 `classify.*` 的 keywords、patterns、rules 之后，判定以设置里的为准；本文件不另外冻结一份词表（见第 6 节）。

## 1 两判流程

### 1.0 先记住禁令（省 token 的关键）

在 B 站巡游鱼工作区（bili-mode）下，你**事先就被告知**这片区域哪里能写、哪里不能写：

- **视频无关 → 一律不写评论。** 不要生成、不要尝试，连「先问问工具能不能发」都不必——工具是违背时的兜底，不是每一步都要过的关卡。
- **视频相关 →** 只有两类能写：技术（可直接写原文）和二创（必须先调 `feiyu_etiquette_decide` 改写后放行）。其他意图不写。
- 如果你违背了上面的规则、硬要发，工具会 `block` 你。

这就是「不放」的真实含义：**前置告知该区域禁写，违背时才拦截**——不是「每步先判一遍再拦」。省 token 省在两处：不该发的评论根本不生成，也不必为它跑一次分类；改写器也只在真要改写时才拉起（见第 8 节）。

两判看的输入不同，顺序不能换，也不能跳。

### 1.1 第一判：视频属于哪一类（只看 context）

只读 `context.videoTitle` 与 `context.videoDescription`，拿它们去命中设置里的视频词表（`video.relevantKeywords` / `video.patterns`）：

- 命中 → `videoCategory: "relevant"`（肥鱼相关视频）。
- 没命中 → `videoCategory: "unrelated"`（无关视频）。

第一判只回答「视频属于哪一类」，不负责处置——处置看 1.2 的矩阵。

**无关视频下要不要判三类，看 `video.unrelatedPolicy`**：默认 `"block"` 不判类、直接打回（省 token）；配成 `"allow"` 才要先判三类再分别处置。见 1.3。

### 1.2 第二判：评论怎么处置（只看 comment）

两种视频下都要判。判档只读 `comment` 正文——`author`、`isOwnVideo` 不参与定档（分类只吃正文，防止「技术视频标题 + 任意评论」被误放行）；`context` 只用于 1.1 与审计日志。

1. **判档**——按第 2 节三档定档，只依据 `comment` 正文。
2. **两档都像时判据仍在正文**——用 3.3 的「能否抽出具体的、有答案的技术问题」裁决；判不出按 3.6 落 default 档。
3. **按档处置**——具体看下面的矩阵。

**处置矩阵（写死）**：

| 视频 / 评论 | 技术 | 二创 | 无关 |
|---|---|---|---|
| 相关视频 · `relevantPolicy="allow"`（默认） | 直接发 | 改写后发 | 打回 |
| 相关视频 · `relevantPolicy="block"` | 打回 | 打回 | 打回 |
| 无关视频 · `unrelatedPolicy="block"`（默认） | 打回 | 打回 | 打回（**不调模型**，省 token） |
| 无关视频 · `unrelatedPolicy="allow"` | 打回 | 打回 | 改写后发（必须过改写器，没开 / 失败 → 打回） |

矩阵每一格的理由码见 5.4 表。两处容易读错：**相关视频被配成 block 时，连技术评论也打回**；**无关视频放开时，只有「无关」这一类评论才可能改写后发，技术和二创照样打回**。

**技术词优先**：判档先看评论里有没有具体技术词（插件、代码、模型、DeepSeek 等，词表见第 6 节 `classify.strongTech`）——命中就进 strong-tech、直接发，**即使同时提到肥鱼**；没命中技术词，再看是否关于肥鱼，是 → fanwork（**二创要求不含技术词**）；都不沾 → unrelated、打回。

定档只看「在聊什么」，不看「说得对不对」：夸肥鱼、骂肥鱼、阴阳肥鱼，档位一样。

**完成判据**：能说出「视频属于哪一类、评论属于哪档、依据本文件第几节第几条」。说不出来就是没判出来，按 3.6 条落 default 档。（无关视频走默认策略时不判档，只看 `unrelatedPolicy`。）

### 1.3 无关视频下怎么处置（写死）

先看 `video.unrelatedPolicy`，两条路完全不同：

**`"block"`（出厂值）——不判类，一律打回。** 不看评论属于三档里的哪一档，`action: "block"`、`reason: "unrelated_video_block"`，`category` 兜底填 `unrelated`，**不调小模型**——省 token 就是两判架构的目的。

**`"allow"`——判三档，按类分别处置：**

- **技术评论 → 打回**，`reason: "unrelated_video_tech_block"`。在无关视频里聊肥鱼的技术，等于在别人家客厅聊自家装修。
- **二创评论 → 打回**，`reason: "unrelated_video_fanwork_block"`。
- **无关评论 → 必须过改写器**：改写器开启且输出合格 → `action: "rewrite"`、`reason: "unrelated_video_rewritten"`，发 `rewritten` 里的文本；改写器没开、连接失败、超时、输出不合格 → 打回，理由码按 5.4 逐条替换（`rewriter_disabled`、`rewriter_error`、`rewriter_timeout`、`rewriter_invalid_output`、`internal_error`）。

`"allow"` 只在用户明确想让肥鱼在无关视频下也说话时才开，而且必须先把改写器拉起来，否则无关评论那一格全是 block。

## 2 第二判：三档定义与例子

本节在这些情形下用：肥鱼相关视频（`relevantPolicy="allow"`），以及无关视频放开后的 `unrelatedPolicy="allow"` 路径。无关视频走默认策略时不判类、直接打回，用不到本节（见 1.3）。

### 2.1 强相关技术（strong-tech）

**判定**：评论在谈 AI、DeepSeek、模型、推理、插件、编程、技术评测、开源，**并且讨论对象是肥鱼的技术身份或它的技术产物**（DeepSeek 模型、肥鱼系插件、这条视频里的技术方案）。

**技术词优先**：只要命中具体技术词，就归本档、直接发，**即使这条评论同时提到肥鱼**（「肥鱼这个插件写得不错」也是本档，不是二创）。反过来，生活类词不在技术词表里——「键盘型号」「剪辑软件」「BGM 叫什么」都不算技术词，别往本档塞。

**处置**：`action: "pass"`，原文发出去——不改写，不套鱼八股。理由码 `strong_tech_pass`。

**可执行判据**：词表命中即本档（硬条件）；词表没覆盖到的时候，看能不能抽出**具体的、有答案的技术问题或技术判断**——能也算本档。两条都不满足，才不是本档。

| # | 评论 | 为什么算本档 | 处置 |
|---|---|---|---|
| 1 | 「这个插件是挂在 DSH 的 pre-step 钩子上吧？我也想接一个」 | 具体到钩子名的技术实现提问 | `pass` / `strong_tech_pass` |
| 2 | 「Q4_K_M 压在 1.1 GB，做中文降 AI 味够用吗，会不会掉意思」 | 量化版本对比推理效果，是技术判断 | `pass` / `strong_tech_pass` |
| 3 | 「DeepSeek 这版上下文到底是 128K 还是 1M，文档和实测对不上」 | 模型能力参数求证 | `pass` / `strong_tech_pass` |
| 4 | 「llama-server 起完报 400，是 params 哪项写错了吗」 | 可回答的部署报错提问 | `pass` / `strong_tech_pass` |
| 5 | 「UP 这个『先判断再说话』的思路，跟我之前做的路由其实是同一套」 | 技术方案层面的评价 | `pass` / `strong_tech_pass` |
| 6 | 「有没有 npm 包，想直接引到项目里」 | 插件分发形态的技术需求 | `pass` / `strong_tech_pass` |

反例——最容易被错归本档的评论：

| # | 评论 | 实际归哪档 | 处置 | 差在哪 |
|---|---|---|---|---|
| 1 | 「这期 BGM 挺上头，求歌名」 | unrelated | `block` / `unrelated_default_block` | 提到视频，但没有任何技术内容 |
| 2 | 「主播键盘什么型号」 | unrelated | `block` / `unrelated_default_block` | 硬件闲聊，不是肥鱼的技术产物 |
| 3 | 「UP 应该是科班程序员吧」 | unrelated | `block` / `unrelated_default_block` | 对作者身份的猜测，不含技术内容 |
| 4 | 「求 up 主剪辑软件」 | unrelated | `block` / `unrelated_default_block` | 生活软件不在技术词表里，不算技术话题 |
| 5 | 「UP 的视频剪辑得真细」 | unrelated | `block` / `unrelated_default_block` | 夸剪辑手法，不是肥鱼的技术身份 |
| 6 | 「鲸鱼娘今天状态真好」 | fanwork | 改写后放行 | 拟人互动 + 肥鱼 IP + 无技术词 |

**技术词优先的后果（写死）**：评论里只要出现技术词，哪怕口吻是玩梗、吹捧或吐槽，也归本档、原文直发：

- 「DeepSeek 就是最强，肥鱼无敌」→ strong-tech（命中「DeepSeek」）
- 「鱼八股又来了，这段一眼就是模型写的」→ strong-tech（命中「模型」）
- 「鲸鱼娘那张图是用什么 prompt 出的」→ strong-tech（命中「prompt」）

这几条在旧口径下会被当成二创；新口径下**一律走技术档**。这是刻意的取舍：宁可让带技术词的评论原样落地，也不让玩梗混进改写通道。

### 2.2 肥鱼二创（fanwork）

**判定**：二创 = **关于肥鱼 + 无关技术**，两条**同时**满足才算。不要求拟人句式——是不是「把肥鱼当人说话」不影响判定。

1. **关于肥鱼**——评论对象是肥鱼本人或肥鱼 IP：鲸鱼娘、鱼娘、鱼八股、肥鱼重工、鱼灾、铁盆、二创作品与二创图。连「肥鱼是哪个 up，我搜不到」这种打听身份的也算，因为对象就是肥鱼。
2. **无关技术**——评论内容不涉及具体技术话题。

只要评论里有具体技术词，「无关技术」这一条就不满足，它就不是二创，按 2.1 的 strong-tech 走。

**处置**：档位处置是「改写后放行」。改写器开启且输出合格 → `action: "rewrite"` 并给出 `rewritten`，理由码 `fanwork_rewritten`；改写器未开启或调用失败 → `block`，理由码按 5.4 的清单逐条替换。**没有第三条路：不允许跳过改写直接发原文。**

| # | 评论 | 为什么算本档 | 处置 |
|---|---|---|---|
| 1 | 「鲸鱼娘这条裙子的画师是谁，求出处」 | 围绕二创形象 | `rewrite` / `fanwork_rewritten` |
| 2 | 「蓝色大肥鱼这个梗已经传到美食区了，笑死」 | 鱼梗扩散 | `rewrite` / `fanwork_rewritten` |
| 3 | 「UP 能不能把鱼灾那张表情包做成贴纸」 | 二创衍生品 | `rewrite` / `fanwork_rewritten` |
| 4 | 「鱼八股警告，这文案我三秒认出是肥鱼写的」 | 谈肥鱼的话术形象 | `rewrite` / `fanwork_rewritten` |
| 5 | 「二创里那只 Q 版鲸鱼娘有周边吗，想买」 | 二创形象衍生 | `rewrite` / `fanwork_rewritten` |
| 6 | 「肥鱼今天视频不错」 | 对象是肥鱼，一个技术词都没有 | `rewrite` / `fanwork_rewritten` |
| 7 | 「鲸鱼娘好可爱」 | 对象是肥鱼 IP，无技术词 | `rewrite` / `fanwork_rewritten` |
| 8 | 「你们说的肥鱼是哪个 up，我搜不到」 | 对象就是肥鱼，不含技术词——不要求拟人句式 | `rewrite` / `fanwork_rewritten` |

反例——看着像二创、其实不是：

| # | 评论 | 实际归哪档 | 处置 | 差在哪 |
|---|---|---|---|---|
| 1 | 「这包子馅到底为什么汤汁多」 | unrelated | `block` / `unrelated_default_block` | 美食公共内容 |
| 2 | 「第 3 分钟那个结论，DeepSeek 给的依据站不住」 | strong-tech | `pass` / `strong_tech_pass` | 技术质疑，对象是技术判断 |
| 3 | 「求 up 主剪辑软件」 | unrelated | `block` / `unrelated_default_block` | 公共求资源 |
| 4 | 「这个 DeepSeek 是不是偷偷改过系统提示」 | strong-tech | `pass` / `strong_tech_pass` | 对模型行为的技术猜测 |
| 5 | 「推荐算法天天把我推来推去」 | unrelated | `block` / `unrelated_default_block` | 平台吐槽，与肥鱼无关 |
| 6 | 「肥鱼这个插件写得不错」 | strong-tech | `pass` / `strong_tech_pass` | 含技术词「插件」→ 技术词优先，哪怕它同时在夸肥鱼 |
| 7 | 「今天摸鱼」 | unrelated | `block` / `unrelated_default_block` | 「摸鱼」只是谐音词，对象不是肥鱼 |
| 8 | 「这期 bgm 叫什么」 | unrelated | `block` / `unrelated_default_block` | 与肥鱼无关的公共提问，也不是技术词 |

### 2.3 不相关（unrelated）

**判定**：既不谈肥鱼的技术，也不围绕肥鱼形象——美食、游戏、搞笑、生活、求资源、纯互动。

**处置**：`action: "block"`，不说话。理由码 `unrelated_default_block`。这是默认档，也是判不出情形时的兜底。

| # | 评论 | 为什么算本档 | 处置 |
|---|---|---|---|
| 1 | 「这包子馅到底为什么汤汁多」 | 美食 | `block` / `unrelated_default_block` |
| 2 | 「王者新英雄这个被动太离谱」 | 游戏 | `block` / `unrelated_default_block` |
| 3 | 「笑死，最后那下摔得真自然」 | 搞笑 | `block` / `unrelated_default_block` |
| 4 | 「求 up 主剪辑软件」 | 公共求资源 | `block` / `unrelated_default_block` |
| 5 | 「今天几点更新」 | 催更互动 | `block` / `unrelated_default_block` |
| 6 | 「已三连，蹲下期」 | 纯互动 | `block` / `unrelated_default_block` |
| 7 | 「本鱼报到，先蹲一个」 | 不含肥鱼词表的词，只是随口报到 | `block` / `unrelated_default_block` |

反例——看着像公共内容、其实是肥鱼的事：

| # | 评论 | 实际归哪档 | 处置 | 差在哪 |
|---|---|---|---|---|
| 1 | 「这个插件在 0.2.2 上还能用吗」 | strong-tech | `pass` / `strong_tech_pass` | 问的是肥鱼系插件的兼容性 |
| 2 | 「鲸鱼娘眼睛画歪了」 | fanwork | 改写后放行 | 围绕二创形象 |
| 3 | 「7B 模型跑在什么卡上」 | strong-tech | `pass` / `strong_tech_pass` | 模型部署条件 |
| 4 | 「鱼灾是真事还是玩梗」 | fanwork | 改写后放行 | 谈的是围绕肥鱼的现象本身 |
| 5 | 「这条是在骂肥鱼还是夸肥鱼」 | fanwork | 改写后放行 | 讨论针对肥鱼的评价 |
| 6 | 「视频里那个开源项目叫啥」 | strong-tech | `pass` / `strong_tech_pass` | 技术信息询问 |

## 3 边界（写死，不许临场商量）

**3.1 技术视频 + 二创评论 → 改写后发。**
例：讲 llama.cpp 的视频下，「鲸鱼娘要是有这么强的上下文就好了」→ 第一判是相关视频，进第二判；评论本身是玩梗 → fanwork，走改写后发。视频是技术视频不改变评论的档位。

**3.2 二创视频 + 技术评论 → 直接发。**
例：鲸鱼娘二创视频下，「你这图画的时候用的是哪版模型，我也想复现」→ 第一判是相关视频，进第二判；评论本身是技术提问 → strong-tech，原文直接发。视频是二创不改变评论的档位。

**3.3 两档都像 → 以内容为准。**
先过 2.1 的技术词硬条件：命中技术词就是 strong-tech（见 2.1 末尾的后果说明）。没命中技术词时，看能不能抽出**具体的、有答案的技术问题或技术判断**——能也归 strong-tech；不能就按形象归 fanwork、按公共内容归 unrelated。
例：「鲸鱼娘今天尾巴翘得老高，可爱」——没有技术词，也抽不出技术问题 → fanwork。

3.1 和 3.2 说的是同一件事：**第一判只决定「进不进第二判」，第二判的档位只由评论内容决定**。视频属于哪一类，不会把 fanwork 变成 strong-tech，也不会反过来。

**3.4 鱼八股与文风吐槽 → fanwork**（前提是不含技术词）。谈的是肥鱼的话术形象，不是技术方案，所以不是 strong-tech；也不是 unrelated。一旦句子里出现技术词（「模型」「prompt」这类），按 2.1 走技术档——见 2.1 末尾的后果说明。

**3.5 情绪不改档。** 夸、骂、阴阳、复读，判档完全一样；档位只回答「在聊什么」。

**3.6 判不出 → default 档。** 第 2、3 节都判不出时，按 `classify.default` 处理（出厂值 `unrelated`，即闭嘴）。宁可不说话。

**3.7 视频信息缺失。** `videoTitle` 与 `videoDescription` 都拿不到时，视频词表命中不了 → 第一判判成 `videoCategory: "unrelated"`，按 1.3 处置：默认策略直接打回；`unrelatedPolicy = "allow"` 时才判类，无关类评论改写后发。**这是刻意的：判不出相关就不放开。**

**3.8 术语。** 鱼八股指被识别成 AI 生成感的写法——每个字都有用、每句都收在点上、对偶加金句收尾。它不是本插件的判定依据，只是 fanwork 例子里最常见的对象。

## 4 调用契约

工具名：`feiyu_etiquette_decide`。

输入：

```json
{
  "comment": "待发评论文本（必填，原样传入，不要先清洗、不要先改写）",
  "context": {
    "videoTitle": "视频标题（必填）",
    "videoDescription": "视频简介（可选）",
    "author": "视频作者或被回复对象的昵称（可选）",
    "isOwnVideo": false
  }
}
```

输出（按矩阵逐格举例）：

```json
{"action":"pass",    "videoCategory":"relevant",  "category":"strong-tech","reason":"strong_tech_pass",           "latencyMs":12}
{"action":"rewrite", "videoCategory":"relevant",  "category":"fanwork",    "reason":"fanwork_rewritten",          "rewritten":"……","latencyMs":4210}
{"action":"block",   "videoCategory":"relevant",  "category":"unrelated",  "reason":"unrelated_default_block",    "latencyMs":3}
{"action":"block",   "videoCategory":"relevant",  "category":"strong-tech","reason":"relevant_video_block",       "latencyMs":2}
{"action":"block",   "videoCategory":"unrelated", "category":"strong-tech","reason":"unrelated_video_tech_block", "latencyMs":2}
{"action":"block",   "videoCategory":"unrelated", "category":"fanwork",    "reason":"unrelated_video_fanwork_block","latencyMs":2}
{"action":"block",   "videoCategory":"unrelated", "category":"unrelated",  "reason":"unrelated_video_block",      "latencyMs":1}
{"action":"rewrite", "videoCategory":"unrelated", "category":"unrelated",  "reason":"unrelated_video_rewritten",  "rewritten":"……","latencyMs":3900}
```

字段约定：

| 字段 | 取值 | 说明 |
|---|---|---|
| `action` | `pass`、`rewrite`、`block` | 调用方唯一的行动依据 |
| `videoCategory` | `relevant`、`unrelated` | 第一判的结果；配合 `reason` 说明这条走的是矩阵哪一格 |
| `category` | `strong-tech`、`fanwork`、`unrelated` | 第二判的评论类别。**无关视频默认路径**（`unrelatedPolicy="block"`）不产出三档，`reason` 固定是 `unrelated_video_block`；**`unrelatedPolicy="allow"` 时产出实际三档**，对应理由码 `unrelated_video_tech_block` / `unrelated_video_fanwork_block` / `unrelated_video_rewritten` |
| `reason` | 第 2 节、第 1.3 节与第 5.4 节出现的理由码之一 | 不许自造新码 |
| `rewritten` | 文本 | **只在 `action` 为 `rewrite` 时出现**，其余回执不得带 |
| `latencyMs` | 数字 | 可选，写审计日志用，不影响判定 |

**`rewrite` 的语义写死**：只在改写成功**且**输出合格时返回。改写一旦失败，返回 `block` 加对应失败理由码，绝不返回「请你自己去改写」。调用方拿到 `rewrite`，发出的是 `rewritten` 里的文本，不是原文。1.3 的 `unrelated_video_rewritten` 走同一条语义。

## 5 改写器约定

### 5.1 默认关闭

`rewriter.enabled` 出厂值为 `false`。此时任何需要改写的评论（相关视频的二创、无关视频放开后的无关评论）都是 `block` 加理由码 `rewriter_disabled`。没有人手动打开之前，这个开关不会自己变——模型文件已经下好了也不算打开。

### 5.2 手动开启

在 DSH 设置 → 肥鱼社交礼仪 里勾「启用改写器」（等价于把 `rewriter.enabled` 改成 `true`）。勾选后服务**按需启动**：需要改写时才拉起，用完按 `service.idleStopAfterMs` 关闭（默认立即关）；也可手动启动/停止。操作细节见第 8 节。

**开启完成的判据**：「启用改写器」已勾选（`rewriter.enabled` 为 `true`），并且服务能按需启动成功（或设置页已显示「已就绪」）。启动失败或超时 → 该条评论照旧 `block`，理由码按 5.4。

### 5.3 只支持压缩版后端

| `backend` 取值 | 版本 | `baseUrl` | `model` |
|---|---|---|---|
| `compressed` | 压缩版（Q4_K_M） | `http://127.0.0.1:8181` | `qwen3-merged-aigc_zhv3-Q4_K_M.gguf` |

项目只保留压缩版，原版（bf16）已放弃、不再提供。`backend` 必须填 `compressed`；填 `original` 或任何其他值都算非法配置 → 按 5.4 走 `block` / `rewriter_error`，fail-closed，不会因为写了别的值就偷偷改用压缩版。

请求方式：`POST {baseUrl}/v1/chat/completions`，`model` 填上表里的值；超过 `timeoutMs`（默认 30000 毫秒）算超时；失败按 `maxRetries`（默认 1）重试，重试后仍失败按 5.4 处理。

### 5.4 失败即闭嘴（fail-closed）清单，逐条

| 情形 | 判定依据 | `action` | `reason` |
|---|---|---|---|
| 相关视频被配置成不放 | `video.relevantPolicy === "block"` | `block` | `relevant_video_block` |
| 无关视频下的技术评论 | 第一判 unrelated、`unrelatedPolicy="allow"`、第二判 strong-tech | `block` | `unrelated_video_tech_block` |
| 无关视频下的二创评论 | 第一判 unrelated、`unrelatedPolicy="allow"`、第二判 fanwork | `block` | `unrelated_video_fanwork_block` |
| 无关视频下的无关评论（默认策略） | 两判都是 unrelated，且 `video.unrelatedPolicy === "block"`（不判类） | `block` | `unrelated_video_block` |
| 改写器未开启 | `rewriter.enabled === false` | `block` | `rewriter_disabled` |
| `backend` 非法 | `rewriter.backend` 不是 `"compressed"`（含 `"original"` 或任何其他值） | `block` | `rewriter_error` |
| 调用超时 | 含重试在内超过 `timeoutMs` 仍未返回 | `block` | `rewriter_timeout` |
| 连接失败 | 连接被拒、端口不通、非 2xx 响应、响应不是合法 JSON | `block` | `rewriter_error` |
| 空输出 | 取回的文本去掉空白后为空 | `block` | `rewriter_invalid_output` |
| 照抄原文 | 去空白、去标点、全角转半角后与原文完全相同 | `block` | `rewriter_invalid_output` |
| 长度异常 | 改写后字符数 < 原文 × 0.5，或 > 原文 × 1.6 | `block` | `rewriter_invalid_output` |
| 未预料异常 | 表里没有一条命中、进程内抛错 | `block` | `internal_error` |

这张表是**唯一出口**：表里每一条都是 `block`，不改用原文、不改用模板、不换个说法再试一次、不问别人「这样可以吗」。前四行是**策略打回**（看 1.2 的矩阵，不碰改写器）；接下来七行是**改写器失败**；最后一行 `internal_error` 是安全网——出了没预料到的异常也一律 `block`，调用方同样当 block 处理，不重试、不兜底。

不该调改写器的情形有四类：评论类别不是 fanwork 的、相关视频被配成 block 的、无关视频放开后判成技术或二创的、以及无关视频走默认策略（`unrelatedPolicy` 为 `"block"`）的。

## 6 设置项（与 `config.json` 逐项对应）

`config.json` 是判定规则的唯一权威位置。本文件的视频判定、处置矩阵与第 2 节的例子，都只在出厂值下成立。

| 字段 | 含义 | 出厂值 | 可改 | 改了会怎样 |
|---|---|---|---|---|
| `video.relevantKeywords` | 第一判的视频词表：标题 / 简介命中即判 `videoCategory` 为 `relevant` 的关键词数组 | 发布包提供 | 可改 | 肥鱼的新话题想纳进来就加词；加得越宽，越多视频进第二判 |
| `video.patterns` | 视频词表的**正则源串**（字符串或字符串数组，与 `classify.*.rules` 同义） | 发布包提供 | 可改 | 编译失败跳过该条并在审计里记 warning；写坏 = 少一条命中途径，视频更容易被判无关 |
| `video.relevantPolicy` | 相关视频的处置策略 | `"allow"` | 可改，二选一：`"allow"` / `"block"` | `"allow"` = 相关视频按矩阵正常放行（技术直接发、二创改写后发、无关打回）；`"block"` = 相关视频下三类评论一律打回 |
| `video.unrelatedPolicy` | 无关视频的处置策略 | `"block"` | 可改，二选一：`"block"` / `"allow"` | `"block"` = 无关视频下的无关评论直接打回、不调小模型（省 token）；`"allow"` = 这类评论必须过改写器，见 1.3 |
| `classify.strongTech.keywords` | 命中即倾向判强相关技术的关键词数组 | 发布包提供 | 可改 | 加入「embedding」「量化」等词，对应话题自动进 2.1 档 |
| `classify.strongTech.rules` | **正则源串**（字符串或字符串数组，与 `patterns` 同义），匹配正文即倾向判强相关技术 | 发布包提供 | 可改 | 写自然语言不生效：内容会被当正则编译；编译失败则跳过该条并在审计里记 warning |
| `classify.fanwork.keywords` | 命中即倾向判肥鱼二创的关键词数组 | 发布包提供 | 可改 | 加入用户自己圈的梗词 |
| `classify.fanwork.rules` | **正则源串**（字符串或字符串数组，与 `patterns` 同义），匹配正文即判肥鱼二创 | 发布包提供 | 可改 | 同上；正则写坏 = 这条规则静默失效 |
| `classify.default` | 兜底档，未命中任何规则时用它 | `"unrelated"` | 可改，**只能取三档之一** | 改成 `fanwork` 会让所有判不出的评论进改写路径；改写器没开就成了全 block |
| `service.autoStart` | 勾选「启用改写器」后，需要改写时自动拉起服务 | `true` | 可改 | `false` = 不自动拉，只能在设置页手动「启动服务」 |
| `service.idleStopAfterMs` | 改写完成后多久关闭服务（毫秒） | `0` | 可改 | `0` = 改写完立即关（省显存）；调大 = 空闲这么久再关 |
| `service.startupTimeoutMs` | 从拉起服务到等待就绪的上限（毫秒） | `60000` | 可改 | 超过它仍未就绪 → 设置页显示启动失败；慢机器可调大 |
| `service.port` | 压缩版服务监听的端口，须与 `rewriter.compressed.baseUrl` 一致 | `8181` | 可改 | 改端口要同时改 `rewriter.compressed.baseUrl`，否则判定侧连不上 |
| `rewriter.enabled` | 改写器总开关 | `false` | 可改 | `true` 才会去调改写器；**建议等设置页显示「已就绪」后再勾**（见第 8 节），见 5.1 |
| `rewriter.backend` | 改写器版本，只支持压缩版 | `"compressed"` | 只能填 `"compressed"` | 填 `original` 或任何其他值 → 按 5.4 走 `block` / `rewriter_error` |
| `rewriter.compressed.baseUrl` | 压缩版服务地址 | `http://127.0.0.1:8181` | 可改 | 端口被占用时改这里，同步改启动器 |
| `rewriter.compressed.model` | 压缩版模型名 | `qwen3-merged-aigc_zhv3-Q4_K_M.gguf` | 可改 | 必须与 llama-server 加载的文件名一致 |
| `rewriter.timeoutMs` | 单次调用超时（毫秒） | `30000` | 可改 | 调大能救慢机器；调过大会拖住发送链路 |
| `rewriter.maxRetries` | 失败重试次数 | `1` | 可改 | 0 = 不重试，任何抖动直接 block |

改设置不需要改代码；改完以设置里的值为准，本文件退为背景说明。

## 7 审计日志

每次判定写一行 JSON：七个核心字段 `time`（时间）、`videoCategory`（第一判结果：`relevant` / `unrelated`）、`category`（档位）、`action`（动作）、`reason`（理由码）、`rewriter`（改写器状态，取值 `disabled`、`ok`、`timeout`、`error`、`invalid_output`）、`latencyMs`，外加诊断字段（`bucket`、`matched`、`backend`、`attempts`、`isOwnVideo` 等），排查时用来看命中了哪个桶、哪条规则、走的哪个后端。

默认**不写**评论正文与改写后正文——排查靠理由码，不靠内容。确实要看正文时把 `audit.includeText` 设为 `true`，此时按 `audit.maxBodyChars` 截断后再写。

默认落盘 `~/.dsh/feiyu-etiquette/audit.jsonl`（Windows：`C:\Users\<用户名>\.dsh\feiyu-etiquette\audit.jsonl`），目录由插件自动创建。

排查顺序：某条评论没发出去 → 先搜这条判定的 `reason`。全是 `unrelated_video_block` → 第一判把视频判成无关了，看第 6 节要不要补 `video.relevantKeywords`；全是 `rewriter_*` 开头的码 → 问题在改写器侧，看第 5 节；全是 `unrelated_default_block` → 第二判判成了不相关，看第 6 节要不要补 `classify.*.keywords`。

## 8 设置页（DSH 设置 → 肥鱼社交礼仪）

插件装好后，DSH 设置里会多出「肥鱼社交礼仪」一页，用来管改写器服务。不用命令行，也不用填任何路径。

**工作区限定**：这一页只在 **B 站巡游鱼工作区（bili-mode 预设）** 里出现；换到其他工作区，设置页看不到，`feiyu_etiquette_decide` 工具也被隐藏。

**固定目录**（写死，插件只认这两处）：

- 服务程序：插件根目录下的 `launcher/llama-server.exe`
- 模型文件：插件根目录下的 `models/*.gguf`，默认 `models/qwen3-merged-aigc_zhv3-Q4_K_M.gguf`

把文件放对位置就行；位置或文件名不对，设置页直接显示启动失败原因。

**操作流程（按需启停）**：

1. 勾「启用改写器」= 允许插件在**需要改写时**自动拉起小模型（`service.autoStart = true`，默认开）。
2. 拉起时显示「启动中… 已用 X 秒」，数字每秒刷新；就绪后显示「已就绪，用时 X 秒」。
3. 改写完成默认**立即关闭**服务（`service.idleStopAfterMs = 0`，省显存）。
4. 也可以手动点「启动服务」/「停止服务」，自己把服务控住。
5. 不想让插件自动拉：取消勾选「启用改写器」，或把 `service.autoStart` 改成 `false`。

**启动失败怎么办**：拉起失败，或超过 `service.startupTimeoutMs`（默认 60000 毫秒）仍未就绪 → 该条评论照旧 `block`（`rewriter_error` / `rewriter_timeout`），界面显示失败原因。不会因为你勾了启用，就伪造一个「服务可用」的状态——这是 fail-closed 的一部分（见 5.4）。

## 9 普通用户操作

本节的每一步都只在 **B 站巡游鱼工作区（bili-mode 预设）** 里有意义；换到其他工作区，插件不生效，工具也看不到。

1. **装插件**：按发布包 README 的步骤。装完打开工具表，看到 `feiyu_etiquette_decide` 才算装好——只装包、没注册 bundle 的成功回执不等于插件在跑（实测踩过的坑）。
2. **放好固定目录**：`llama-server.exe` 放进插件根目录的 `launcher/`，模型放进 `models/`。放错位置或文件名不对，设置页会显示失败原因。
3. **勾选启用改写器**：DSH 设置 → 肥鱼社交礼仪 → 勾「启用改写器」（等价于 `rewriter.enabled = true`）。勾上之后服务按需自动启停，见第 8 节。
4. **（可选）手动启动 / 停止服务**：想看服务状态或自己控住它，点「启动服务」/「停止服务」。
5. **使用**：判定照常跑；不想再让插件自动拉服务，取消勾选即可。
6. **改判定规则**：编辑 `config.json`——第一判改 `video.*`（词表与 `unrelatedPolicy`），第二判改 `classify.*` 的 keywords 与 rules。改完不用改代码，一次设置生效到下一次调用。
7. **看日志**：位置与字段见第 7 节；排查先看理由码。

## 10 不许做的事（硬护栏）

- 判出 `block` 之后，换个说法、换个角度、缩短一点再调一次——**不许**。一次判定一次结论。
- 自己觉得「这条其实是强相关技术」，就把 `block` 当 `pass` 用——**不许**。判定权在工具，不在调用方。
- 用私信、动态、转发把评论绕出去——**不许**。闭嘴上在所有出口。
- 手改审计日志、伪造 `reason`——**不许**。
- 改写器失败时「先用原文凑一条」——**不许**，这就是失败即闭嘴（fail-closed）的全部意义。
