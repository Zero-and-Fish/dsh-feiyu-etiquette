/**
 * settings.js — 默认设置、深合并、校验、路径解析。
 *
 * 设计要点：
 * - 设置全部来自 `<DSH_HOME>/feiyu-etiquette/config.json`，代码里没有「必须回复」类硬编码；
 * - 深合并时**保留未知键**（用户额外记的备注、规则鱼将来的扩展字段不会被吞）；
 * - 校验只报告、不静默改值：非法字段原样留在 settings 里，由下游（gate/rewriter）
 *   按 fail-closed 处理——这样「配置错」表现为「闭嘴」而不是「意外放行」；
 * - 读取失败（文件不存在 / JSON 坏）→ 用默认值。默认 rewriter.enabled=false，天然闭嘴。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** 三档在设置里的键名 → 对外类别名。 */
export const CATEGORY_OF = Object.freeze({
  strongTech: 'strong-tech',
  fanwork: 'fanwork',
  unrelated: 'unrelated',
})

/** 合法档位键（顺序即默认判定优先级：强相关技术 → 肥鱼二创 → 不相关兜底）。 */
export const CATEGORY_KEYS = Object.freeze(['strongTech', 'fanwork', 'unrelated'])

/** 第一判「视频两类」的取值。 */
export const VIDEO_CATEGORY = Object.freeze({
  RELEVANT: 'relevant',
  UNRELATED: 'unrelated',
})

/** 视频无关时对评论的处置策略。 */
export const UNRELATED_POLICIES = Object.freeze(['block', 'allow'])

/** 默认设置。全部字段都是「文档里写死、代码里可被文件覆盖」的初值。 */
export const DEFAULT_SETTINGS = deepFreeze({
  /**
   * 第一判：视频两类。只看 context.videoTitle / videoDescription，纯规则、不调模型。
   * 出厂词表 = 肥鱼身份词（技术 + 二创），比评论词表宽——视频维度误判只会多走一次
   * 评论分类，不会把无关评论放出去。
   */
  video: {
    relevantKeywords: [
      '肥鱼', '鱼娘', '鲸鱼娘', '鲸鱼', '鱼八股', '肥鱼重工', '鱼灾', '二创', '铁盆',
      'DeepSeek', '深度求索', '大模型', '人工智能', 'LLM', '开源', '编程', '代码',
      '算法', '插件', '模型', '数据集', '微调', '推理', '显存', '显卡', 'Python', 'GitHub',
    ],
    // 英文短词走词边界，避免命中 email / rapid / digital / trust。
    patterns: ['\\bai\\b', '\\bapi\\b', '\\bgit\\b', '\\brust\\b'],
    /** 视频相关时：allow（默认，按评论三档处置）| block（全部闭嘴，不分类不调模型）。 */
    relevantPolicy: 'allow',
    /**
     * 视频无关时：block（默认，全部闭嘴，不分类不调模型）
     * | allow（仍跑评论分类：技术/二创直接 block，只有无关评论强制改写）。
     */
    unrelatedPolicy: 'block',
  },
  classify: {
    /** 判定顺序；可改成 ["fanwork","strongTech","unrelated"] 让二创优先。 */
    order: ['strongTech', 'fanwork', 'unrelated'],
    /**
     * 每档规则：keywords 为子串匹配（英文不区分大小写），patterns 为正则源串（i 标志）。
     * rules 为兼容清单第四节草案的字段名，语义与 patterns 等价（字符串或字符串数组）。
     * 判定对象 = 待发评论正文。
     */
    strongTech: {
      // 出厂词表按「误伤优先于漏判」收窄过：
      // - 删「模型」「推理」「量化」：手办模型 / 推理小说 / 量化投资在 B 站普通区高频；
      // - AI / API / Git / Rust 是英文短词，子串匹配会误中 email / rapid / digital / trust，
      //   因此移到 patterns 用词边界匹配（对「AI绘画」这类中英相邻写法仍然有效）。
      keywords: [
        'DeepSeek', '深度求索', '大模型', '人工智能', 'LLM',
        '开源', 'GitHub', '插件', '编程', '代码', '算法', '数据集', '训练', '微调',
        '显存', '显卡', '编译', 'Python', 'TypeScript', 'JavaScript',
        'Claude', 'GPT', 'Gemini', 'Cursor', 'Copilot', 'Whisper', 'Sora',
        '视频编码', 'ffmpeg', 'Docker', 'Linux', 'Windows',
      ],
      patterns: ['\\bai\\b', '\\bapi\\b', '\\bgit\\b', '\\brust\\b'],
      rules: '',
    },
    fanwork: {
      // 只保留与「肥鱼形象」直接绑定的词；「摸鱼」「鱼头」「红鱼」「鱼鱼」这类
      // B 站常见词会把「今天摸鱼」「鱼头汤真鲜」误判成二创，已移出出厂词表。
      keywords: [
        '肥鱼', '鱼娘', '鲸鱼娘', '鲸鱼', '鱼八股', '肥鱼重工', '鱼灾', '二创', '铁盆',
      ],
      patterns: [],
      rules: '',
    },
    unrelated: {
      keywords: [],
      patterns: [],
      rules: '',
    },
    /** 全部未命中时的归属；必须是上面三档之一。 */
    default: 'unrelated',
  },
  rewriter: {
    /** 默认关闭：二创评论一律 block(rewriter_disabled)，要手动改成 true 才放行。 */
    enabled: false,
    /** 只保留压缩版（Q4_K_M，8181）。backend 只允许 "compressed"；原版模型已弃用。 */
    backend: 'compressed',
    compressed: {
      baseUrl: 'http://127.0.0.1:8181',
      model: 'qwen3-merged-aigc_zhv3-Q4_K_M.gguf',
      /** 留空表示不带 Authorization。 */
      apiKey: '',
    },
    /** 单次请求超时（毫秒），100..600000。 */
    timeoutMs: 30000,
    /** 可重试错误（连接失败 / 5xx / 429）的重试次数，0..5。超时不重试。 */
    maxRetries: 1,
    /** 输出校验阈值。相对长度按 SKILL 5.4：< 原文×minRatio 或 > 原文×maxRatio 判长度异常。 */
    validation: {
      minChars: 1,
      maxChars: 2000,
      /** 相对原文的比例下限（SKILL 5.4：0.5）。 */
      minRatio: 0.5,
      /** 相对原文的比例上限（SKILL 5.4：1.6）。 */
      maxRatio: 1.6,
      /** 照抄检测的 n-gram 长度，2..12。 */
      ngram: 4,
      /** 原文 n-gram 在输出里的覆盖率 ≥ 该值即判「照抄」，0..1。 */
      maxCopyRatio: 0.8,
      /** 自定义改写提示词；空串用内置默认提示词。 */
      prompt: '',
    },
  },
  audit: {
    enabled: true,
    /**
     * 是否把评论正文写进审计（截断到 maxBodyChars）。
     * 默认 false：清单第四节与 SKILL.md 第 7 节都要求「审计不写评论正文/昵称」。
     * 若确实需要正文（父鱼派活时提过 ≤200 字），把它设成 true 即可。
     */
    includeText: false,
    /** 审计日志里评论正文截断长度（字），1..10000；开启时默认 200。 */
    maxBodyChars: 200,
  },
  /** 设置页「小模型服务」卡片：固定目录约定，只配端口/超时/模型文件名。 */
  service: {
    /** llama-server 监听端口；与 rewriter.compressed.baseUrl 的端口保持一致。 */
    port: 8181,
    /** 启动等待就绪的超时（毫秒）。 */
    startupTimeoutMs: 60000,
    /** models/ 目录下的模型文件名（裸文件名，cwd 指到 models/ 以绕开中文路径）。 */
    modelFile: 'qwen3-merged-aigc_zhv3-Q4_K_M.gguf',
    /** rewriter.enabled 时允许按需自动启动（false = 只用设置页手动预启的服务）。 */
    autoStart: true,
    /** 改写完成后多久停服务：0 = 立即停（省显存），>0 = 空闲 N ms 后停。 */
    idleStopAfterMs: 0,
  },
})

/** 深冻结，防止调用方（含测试）误改默认值。 */
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const v of Object.values(value)) deepFreeze(v)
  }
  return value
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 深拷贝（数组按值替换，不合并）。 */
function clone(value) {
  if (Array.isArray(value)) return value.map(clone)
  if (isPlainObject(value)) {
    const out = {}
    for (const [k, v] of Object.entries(value)) out[k] = clone(v)
    return out
  }
  return value
}

/**
 * 把 override 合并到 base 上：对象递归合并，数组/标量整体替换。
 * **override 里的未知键原样保留**（这是刻意的：设置文件允许扩展字段）。
 */
export function mergeSettings(base, override) {
  if (!isPlainObject(override)) return override === undefined ? clone(base) : clone(override)
  // 先深拷贝 base：DEFAULT_SETTINGS 是冻结的，浅拷贝会把冻结的嵌套对象带出去，
  // 下游 normalizeSettings 就地收拢数组时会抛 «Cannot assign to read only property»。
  const out = isPlainObject(base) ? clone(base) : {}
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue
    if (isPlainObject(value) && isPlainObject(out[key])) out[key] = mergeSettings(out[key], value)
    else out[key] = clone(value)
  }
  return out
}

/** `<DSH_HOME>`：优先环境变量，兜底 `~/.dsh`（桌面版插件进程里通常已注入）。 */
export function dshHome(env = process.env) {
  const raw = env?.DSH_HOME
  if (typeof raw === 'string' && raw.trim()) return raw.trim()
  return join(homedir(), '.dsh')
}

/** 插件数据目录：`<DSH_HOME>/feiyu-etiquette`。 */
export function settingsDir(env = process.env) {
  return join(dshHome(env), 'feiyu-etiquette')
}

/** 设置文件：`<DSH_HOME>/feiyu-etiquette/config.json`。 */
export function settingsPath(env = process.env) {
  return join(settingsDir(env), 'config.json')
}

/** 审计日志：`<DSH_HOME>/feiyu-etiquette/audit.jsonl`。 */
export function auditPath(env = process.env) {
  return join(settingsDir(env), 'audit.jsonl')
}

function isHttpUrl(value) {
  try {
    const url = new URL(String(value))
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

function isStringArray(value) {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function checkBucket(name, bucket, errors, warnings) {
  if (bucket === undefined) return
  const at = `classify.${name}`
  if (!isPlainObject(bucket)) {
    errors.push(`${at} 必须是对象`)
    return
  }
  if (bucket.keywords !== undefined && !isStringArray(bucket.keywords)) {
    errors.push(`${at}.keywords 必须是字符串数组`)
  }
  if (bucket.patterns !== undefined) {
    if (!isStringArray(bucket.patterns)) {
      errors.push(`${at}.patterns 必须是字符串数组（正则源串）`)
    } else {
      for (const source of bucket.patterns) {
        try {
          // eslint-disable-next-line no-new
          new RegExp(source, 'i')
        } catch (error) {
          warnings.push(`${at}.patterns 里「${source}」不是合法正则，已跳过：${error?.message ?? error}`)
        }
      }
    }
  }
  // rules：兼容清单草案的字段名，字符串或字符串数组，语义同 patterns。
  if (bucket.rules !== undefined) {
    const rules = typeof bucket.rules === 'string'
      ? (bucket.rules ? [bucket.rules] : [])
      : (Array.isArray(bucket.rules) ? bucket.rules : null)
    if (rules === null || rules.some((item) => typeof item !== 'string')) {
      errors.push(`${at}.rules 必须是字符串或字符串数组（正则源串）`)
    } else {
      for (const source of rules) {
        try {
          // eslint-disable-next-line no-new
          new RegExp(source, 'i')
        } catch (error) {
          warnings.push(`${at}.rules 里「${source}」不是合法正则，已跳过：${error?.message ?? error}`)
        }
      }
    }
  }
}

function checkRange(name, value, min, max, errors, { integer = false } = {}) {
  if (value === undefined) return
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    errors.push(`${name} 必须是数字，当前 ${JSON.stringify(value)}`)
    return
  }
  if (integer && !Number.isInteger(value)) errors.push(`${name} 必须是整数，当前 ${value}`)
  if (value < min || value > max) errors.push(`${name} 必须在 ${min}..${max} 之间，当前 ${value}`)
}

/**
 * 纯校验：返回 `{ errors, warnings }`，不改值。
 * errors 非空时下游应按 fail-closed 处理（不要因为配置坏就放行）。
 */
export function validateSettings(raw) {
  const errors = []
  const warnings = []

  if (raw === undefined || raw === null) return { errors, warnings }
  if (!isPlainObject(raw)) {
    errors.push('设置根节点必须是对象')
    return { errors, warnings }
  }

  // ── video（第一判）──
  if (raw.video !== undefined) {
    const v = raw.video
    if (!isPlainObject(v)) {
      errors.push('video 必须是对象')
    } else {
      if (v.relevantKeywords !== undefined && !isStringArray(v.relevantKeywords)) {
        errors.push('video.relevantKeywords 必须是字符串数组')
      }
      if (v.patterns !== undefined) {
        if (!isStringArray(v.patterns)) {
          errors.push('video.patterns 必须是字符串数组（正则源串）')
        } else {
          for (const source of v.patterns) {
            try {
              // eslint-disable-next-line no-new
              new RegExp(source, 'i')
            } catch (error) {
              warnings.push(`video.patterns 里「${source}」不是合法正则，已跳过：${error?.message ?? error}`)
            }
          }
        }
      }
      if (v.unrelatedPolicy !== undefined && !UNRELATED_POLICIES.includes(v.unrelatedPolicy)) {
        errors.push('video.unrelatedPolicy 必须是 block 或 allow')
      }
      if (v.relevantPolicy !== undefined && !UNRELATED_POLICIES.includes(v.relevantPolicy)) {
        errors.push('video.relevantPolicy 必须是 allow 或 block')
      }
    }
  }

  // ── classify ──
  if (raw.classify !== undefined) {
    const c = raw.classify
    if (!isPlainObject(c)) {
      errors.push('classify 必须是对象')
    } else {
      if (c.order !== undefined) {
        if (!Array.isArray(c.order) || c.order.some((key) => !CATEGORY_KEYS.includes(key))) {
          errors.push(`classify.order 必须是 ${CATEGORY_KEYS.join(' / ')} 的子集数组`)
        } else if (new Set(c.order).size !== c.order.length) {
          errors.push('classify.order 不能有重复档位')
        }
      }
      checkBucket('strongTech', c.strongTech, errors, warnings)
      checkBucket('fanwork', c.fanwork, errors, warnings)
      checkBucket('unrelated', c.unrelated, errors, warnings)
      if (c.default !== undefined && !CATEGORY_KEYS.includes(c.default)) {
        errors.push(`classify.default 必须是 ${CATEGORY_KEYS.join(' / ')} 之一`)
      }
    }
  }

  // ── rewriter ──
  if (raw.rewriter !== undefined) {
    const r = raw.rewriter
    if (!isPlainObject(r)) {
      errors.push('rewriter 必须是对象')
    } else {
      if (r.enabled !== undefined && typeof r.enabled !== 'boolean') {
        errors.push('rewriter.enabled 必须是布尔值')
      }
      // 只保留压缩版：original（原版模型）已弃用，写进配置会报错。
      if (r.backend !== undefined && r.backend !== 'compressed') {
        errors.push('rewriter.backend 必须是 compressed（原版模型已弃用）')
      }
      if (r.compressed !== undefined) {
        const backend = r.compressed
        const at = 'rewriter.compressed'
        if (!isPlainObject(backend)) {
          errors.push(`${at} 必须是对象`)
        } else {
          if (!isHttpUrl(backend.baseUrl)) {
            errors.push(`${at}.baseUrl 必须是合法的 http(s) 地址，当前 ${JSON.stringify(backend.baseUrl)}`)
          }
          if (backend.model !== undefined && typeof backend.model !== 'string') {
            errors.push(`${at}.model 必须是字符串`)
          }
          if (backend.apiKey !== undefined && typeof backend.apiKey !== 'string') {
            errors.push(`${at}.apiKey 必须是字符串`)
          }
        }
      }
      checkRange('rewriter.timeoutMs', r.timeoutMs, 100, 600000, errors)
      checkRange('rewriter.maxRetries', r.maxRetries, 0, 5, errors, { integer: true })

      if (r.validation !== undefined) {
        const v = r.validation
        if (!isPlainObject(v)) {
          errors.push('rewriter.validation 必须是对象')
        } else {
          checkRange('rewriter.validation.minChars', v.minChars, 0, 100000, errors, { integer: true })
          checkRange('rewriter.validation.maxChars', v.maxChars, 1, 100000, errors, { integer: true })
          checkRange('rewriter.validation.minRatio', v.minRatio, 0, 10, errors)
          checkRange('rewriter.validation.maxRatio', v.maxRatio, 0, 10, errors)
          checkRange('rewriter.validation.ngram', v.ngram, 2, 12, errors, { integer: true })
          checkRange('rewriter.validation.maxCopyRatio', v.maxCopyRatio, 0, 1, errors)
          if (v.prompt !== undefined && typeof v.prompt !== 'string') {
            errors.push('rewriter.validation.prompt 必须是字符串')
          }
          if (
            typeof v.minRatio === 'number' &&
            typeof v.maxRatio === 'number' &&
            Number.isFinite(v.minRatio) &&
            Number.isFinite(v.maxRatio) &&
            v.maxRatio < v.minRatio
          ) {
            errors.push('rewriter.validation.maxRatio 不能小于 minRatio')
          }
          if (
            typeof v.minChars === 'number' &&
            typeof v.maxChars === 'number' &&
            Number.isFinite(v.minChars) &&
            Number.isFinite(v.maxChars) &&
            v.maxChars < v.minChars
          ) {
            errors.push('rewriter.validation.maxChars 不能小于 minChars')
          }
        }
      }
    }
  }

  // ── audit ──
  if (raw.audit !== undefined) {
    const a = raw.audit
    if (!isPlainObject(a)) {
      errors.push('audit 必须是对象')
    } else {
      if (a.enabled !== undefined && typeof a.enabled !== 'boolean') {
        errors.push('audit.enabled 必须是布尔值')
      }
      if (a.includeText !== undefined && typeof a.includeText !== 'boolean') {
        errors.push('audit.includeText 必须是布尔值')
      }
      checkRange('audit.maxBodyChars', a.maxBodyChars, 1, 10000, errors, { integer: true })
    }
  }

  // ── service（设置页的小模型服务）──
  if (raw.service !== undefined) {
    const s = raw.service
    if (!isPlainObject(s)) {
      errors.push('service 必须是对象')
    } else {
      checkRange('service.port', s.port, 1, 65535, errors, { integer: true })
      checkRange('service.startupTimeoutMs', s.startupTimeoutMs, 1000, 600000, errors, { integer: true })
      if (s.modelFile !== undefined && (typeof s.modelFile !== 'string' || !s.modelFile.trim())) {
        errors.push('service.modelFile 必须是非空字符串（models/ 下的文件名）')
      }
      if (s.autoStart !== undefined && typeof s.autoStart !== 'boolean') {
        errors.push('service.autoStart 必须是布尔值')
      }
      checkRange('service.idleStopAfterMs', s.idleStopAfterMs, 0, 600000, errors, { integer: true })
    }
  }

  return { errors, warnings }
}

/**
 * 归一化：默认值 + 用户值深合并，并对「容器形状」做最小收敛
 * （数组里非字符串项过滤掉；order 补全缺档）。标量非法值**原样保留**，
 * 交给 validateSettings 报告、交给 gate 按 fail-closed 处理。
 */
export function normalizeSettings(raw) {
  const { errors, warnings } = validateSettings(raw)
  const merged = mergeSettings(DEFAULT_SETTINGS, isPlainObject(raw) ? raw : {})

  // video 词表：过滤非字符串项
  if (isPlainObject(merged.video)) {
    if (Array.isArray(merged.video.relevantKeywords)) {
      merged.video.relevantKeywords = merged.video.relevantKeywords
        .filter((item) => typeof item === 'string' && item.length > 0)
    }
    if (Array.isArray(merged.video.patterns)) {
      merged.video.patterns = merged.video.patterns
        .filter((item) => typeof item === 'string' && item.length > 0)
    }
  }

  // classify 各档的 keywords/patterns：过滤非字符串项
  for (const key of CATEGORY_KEYS) {
    const bucket = merged.classify?.[key]
    if (!isPlainObject(bucket)) continue
    if (Array.isArray(bucket.keywords)) {
      bucket.keywords = bucket.keywords.filter((item) => typeof item === 'string' && item.length > 0)
    }
    if (Array.isArray(bucket.patterns)) {
      bucket.patterns = bucket.patterns.filter((item) => typeof item === 'string' && item.length > 0)
    }
  }

  // order：只保留合法、去重；为空则用默认顺序
  const order = Array.isArray(merged.classify?.order)
    ? merged.classify.order.filter((key) => CATEGORY_KEYS.includes(key))
    : []
  merged.classify.order = order.length ? [...new Set(order)] : [...DEFAULT_SETTINGS.classify.order]

  return { settings: merged, errors, warnings }
}

/**
 * 读设置。任何读取/解析失败都回落到默认设置（默认 enabled=false → fail-closed），
 * 错误放进 errors 里让调用方看见。
 *
 * @param {{ env?: Record<string,string>, file?: string }} [options]
 * @returns {{ settings: object, errors: string[], warnings: string[], exists: boolean, path: string }}
 */
export function loadSettings(options = {}) {
  const env = options.env ?? process.env
  const path = options.file ?? settingsPath(env)
  let raw
  let exists = false
  const errors = []

  try {
    if (existsSync(path)) {
      exists = true
      raw = JSON.parse(readFileSync(path, 'utf8'))
    }
  } catch (error) {
    errors.push(`读取设置失败（${path}）：${error?.message ?? error}`)
    raw = undefined
  }

  const normalized = normalizeSettings(raw)
  return {
    settings: normalized.settings,
    errors: [...errors, ...normalized.errors],
    warnings: normalized.warnings,
    exists,
    path,
  }
}

/**
 * 写设置文件（设置页 POST /settings 用）。目录不存在会先建。
 * 写入前调用方应已跑过 validate/normalize。
 */
export function saveSettings(settings, options = {}) {
  const env = options.env ?? process.env
  const path = options.file ?? settingsPath(env)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`, 'utf8')
  return { ok: true, path }
}

/**
 * 解析当前 backend。返回 `{ name, baseUrl, model, apiKey }` 或 `{ error }`。
 * 只支持压缩版（compressed）；original 或其他值一律 fail-closed。
 */
export function resolveBackend(settings) {
  const rewriter = settings?.rewriter
  const name = rewriter?.backend
  if (name !== 'compressed') {
    return { error: 'rewriter.backend 必须是 compressed（原版模型已弃用）' }
  }
  const backend = rewriter.compressed
  if (!isPlainObject(backend)) return { error: '缺少 rewriter.compressed 配置' }
  if (!isHttpUrl(backend.baseUrl)) {
    return { error: `rewriter.compressed.baseUrl 不是合法的 http(s) 地址：${JSON.stringify(backend.baseUrl)}` }
  }
  return {
    name,
    baseUrl: String(backend.baseUrl).replace(/\/+$/, ''),
    model: typeof backend.model === 'string' && backend.model ? backend.model : 'qwen3-merged-aigc_zhv3-Q4_K_M.gguf',
    apiKey: typeof backend.apiKey === 'string' ? backend.apiKey : '',
  }
}
