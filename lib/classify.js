/**
 * classify.js — 三档分类（规则全部来自设置，代码里没有业务词表）。
 *
 * 判定顺序由 `settings.classify.order` 决定（默认 strongTech → fanwork → unrelated），
 * 第一档命中即返回；全部未命中则落到 `settings.classify.default`（默认 unrelated）。
 * 每档支持：
 *   - keywords: 子串匹配（英文不区分大小写）
 *   - patterns: 正则源串（编译时带 i 标志；编译失败的条目跳过并记 warning）
 *
 * 输出：`{ category, bucket, matched, reason }`
 *   category: 'strong-tech' | 'fanwork' | 'unrelated'
 *   matched:  { type: 'keyword' | 'pattern', value: string } | null
 *   reason:   'keyword:<值>' | 'pattern:<源串>' | 'default'
 */

import { CATEGORY_KEYS, CATEGORY_OF } from './settings.js'

/**
 * @param {string} text 待判定文本（评论正文，可拼上视频标题等上下文）
 * @param {object} settings 归一化后的设置
 * @param {{ warnings?: string[] }} [options]
 */
export function classify(text, settings, options = {}) {
  const raw = typeof text === 'string' ? text : String(text ?? '')
  const cfg = settings?.classify ?? {}
  const warnings = options.warnings ?? []

  const order = Array.isArray(cfg.order) && cfg.order.length ? cfg.order : [...CATEGORY_KEYS]
  const haystack = raw.toLowerCase()

  for (const bucket of order) {
    if (!CATEGORY_KEYS.includes(bucket)) continue
    const hit = matchBucket(haystack, cfg[bucket], warnings)
    if (hit) {
      return {
        category: CATEGORY_OF[bucket],
        bucket,
        matched: { type: hit.type, value: hit.value },
        reason: `${hit.type}:${hit.value}`,
      }
    }
  }

  const fallback = CATEGORY_KEYS.includes(cfg.default) ? cfg.default : 'unrelated'
  return {
    category: CATEGORY_OF[fallback],
    bucket: fallback,
    matched: null,
    reason: 'default',
  }
}

/** 在一个档位里找第一条命中的规则。 */
function matchBucket(haystack, rule, warnings) {
  if (!rule || typeof rule !== 'object') return null

  const keywords = Array.isArray(rule.keywords) ? rule.keywords : []
  for (const keyword of keywords) {
    if (typeof keyword !== 'string' || !keyword) continue
    if (haystack.includes(keyword.toLowerCase())) return { type: 'keyword', value: keyword }
  }

  const patterns = Array.isArray(rule.patterns) ? rule.patterns : []
  // rules 与 patterns 等价（兼容清单草案字段名）：字符串或字符串数组。
  const rules = typeof rule.rules === 'string'
    ? (rule.rules ? [rule.rules] : [])
    : (Array.isArray(rule.rules) ? rule.rules : [])
  for (const source of [...patterns, ...rules]) {
    if (typeof source !== 'string' || !source) continue
    try {
      if (new RegExp(source, 'i').test(haystack)) return { type: 'pattern', value: source }
    } catch (error) {
      // 坏正则不该让整个分类崩掉：跳过这一条，记一次 warning。
      warnings.push(`正则「${source}」编译失败，已跳过：${error?.message ?? error}`)
    }
  }

  return null
}

/** 供测试/调试：把一次分类结果压成一行中文。 */
export function describeDecision(result) {
  const label = {
    'strong-tech': '强相关技术',
    fanwork: '肥鱼二创',
    unrelated: '不相关',
  }[result?.category] ?? String(result?.category)
  const matched = result?.matched ? `（命中 ${result.matched.type}:${result.matched.value}）` : ''
  return `${label}${matched}`
}
