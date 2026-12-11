/**
 * video.js — 第一判：视频两类（只看 context 的标题/简介，纯规则，不调任何模型）。
 *
 * 分类结果：
 *   relevant   视频与肥鱼相关（命中 video.relevantKeywords / patterns）
 *   unrelated  视频无关（没命中，或 context 缺标题）
 *
 * context 缺失视为 unrelated：信息不足时保守闭嘴（fail-closed），与 gate 的默认
 * unrelatedPolicy="block" 配合——没传视频标题不会误放行。
 *
 * 输出：`{ category, matched, reason }`
 *   category: 'relevant' | 'unrelated'
 *   matched:  { type: 'keyword' | 'pattern', value: string } | null
 *   reason:   'keyword:<值>' | 'pattern:<源串>' | 'no_context' | 'default'
 */

import { VIDEO_CATEGORY } from './settings.js'

/**
 * @param {{ videoTitle?: string, videoDescription?: string }} context
 * @param {object} settings 归一化后的设置
 * @param {{ warnings?: string[] }} [options]
 */
export function classifyVideo(context, settings, options = {}) {
  const cfg = settings?.video ?? {}
  const warnings = options.warnings ?? []

  const haystack = [context?.videoTitle, context?.videoDescription]
    .filter((value) => typeof value === 'string' && value.trim())
    .join('\n')
    .toLowerCase()

  if (!haystack) {
    return { category: VIDEO_CATEGORY.UNRELATED, matched: null, reason: 'no_context' }
  }

  const keywords = Array.isArray(cfg.relevantKeywords) ? cfg.relevantKeywords : []
  for (const keyword of keywords) {
    if (typeof keyword !== 'string' || !keyword) continue
    if (haystack.includes(keyword.toLowerCase())) {
      return {
        category: VIDEO_CATEGORY.RELEVANT,
        matched: { type: 'keyword', value: keyword },
        reason: `keyword:${keyword}`,
      }
    }
  }

  const patterns = Array.isArray(cfg.patterns) ? cfg.patterns : []
  for (const source of patterns) {
    if (typeof source !== 'string' || !source) continue
    try {
      if (new RegExp(source, 'i').test(haystack)) {
        return {
          category: VIDEO_CATEGORY.RELEVANT,
          matched: { type: 'pattern', value: source },
          reason: `pattern:${source}`,
        }
      }
    } catch (error) {
      // 坏正则跳过并记 warning，与 classify.js 保持一致。
      warnings.push(`video.patterns 里「${source}」编译失败，已跳过：${error?.message ?? error}`)
    }
  }

  return { category: VIDEO_CATEGORY.UNRELATED, matched: null, reason: 'default' }
}
