import test from 'node:test'
import assert from 'node:assert/strict'

import { classifyVideo } from '../lib/video.js'
import { normalizeSettings, DEFAULT_SETTINGS } from '../lib/settings.js'

const defaults = normalizeSettings({}).settings

test('视频相关：命中肥鱼身份词', () => {
  const result = classifyVideo({ videoTitle: '【肥鱼】今天的直播切片' }, defaults)
  assert.equal(result.category, 'relevant')
  assert.equal(result.matched.type, 'keyword')
  assert.equal(result.reason.startsWith('keyword:'), true)
})

test('视频相关：命中技术词', () => {
  const result = classifyVideo({ videoTitle: 'DeepSeek V4 模型评测' }, defaults)
  assert.equal(result.category, 'relevant')
  assert.equal(result.matched.value, 'DeepSeek')
})

test('视频无关：普通生活区视频', () => {
  const result = classifyVideo({ videoTitle: '周末火锅探店 vlog' }, defaults)
  assert.equal(result.category, 'unrelated')
  assert.equal(result.matched, null)
  assert.equal(result.reason, 'default')
})

test('context 缺失（标题和简介都没有）→ 视为无关（fail-closed）', () => {
  const result = classifyVideo({}, defaults)
  assert.equal(result.category, 'unrelated')
  assert.equal(result.reason, 'no_context')
  assert.equal(classifyVideo(undefined, defaults).category, 'unrelated')
  assert.equal(classifyVideo({ videoTitle: '   ' }, defaults).category, 'unrelated')
})

test('简介也参与判定', () => {
  const result = classifyVideo({ videoTitle: '随便聊聊', videoDescription: '这期讲讲开源插件' }, defaults)
  assert.equal(result.category, 'relevant')
})

test('视频 patterns 走词边界：email 不命中，AI 命中', () => {
  assert.equal(classifyVideo({ videoTitle: '这是我的 email 里的内容' }, defaults).category, 'unrelated')
  assert.equal(classifyVideo({ videoTitle: 'AI 绘画入门教程' }, defaults).category, 'relevant')
  assert.equal(classifyVideo({ videoTitle: 'GitHub 上那个项目' }, defaults).category, 'relevant')
})

test('视频词表可配置：整体替换 relevantKeywords 与 patterns', () => {
  const custom = normalizeSettings({
    video: { relevantKeywords: ['我的频道'], patterns: ['\\bvlog\\b'] },
  }).settings
  assert.equal(classifyVideo({ videoTitle: '欢迎来到我的频道' }, custom).category, 'relevant')
  assert.equal(classifyVideo({ videoTitle: '今天的 vlog' }, custom).category, 'relevant')
  assert.equal(classifyVideo({ videoTitle: 'DeepSeek 评测' }, custom).category, 'unrelated')
  // 出厂默认仍然认得 DeepSeek
  assert.equal(classifyVideo({ videoTitle: 'DeepSeek 评测' }, defaults).category, 'relevant')
})

test('video.patterns 坏正则跳过并记 warning，不抛异常', () => {
  const settings = normalizeSettings({ video: { patterns: ['[坏正则'] } }).settings
  const warnings = []
  // 用不命中关键词的标题，确保流程会走到 patterns 那一层
  const result = classifyVideo({ videoTitle: '随便聊聊日常' }, settings, { warnings })
  assert.equal(result.category, 'unrelated')
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /video\.patterns/)
})

test('默认设置包含 video 段：出厂词、patterns、unrelatedPolicy=block', () => {
  assert.equal(DEFAULT_SETTINGS.video.unrelatedPolicy, 'block')
  assert.ok(DEFAULT_SETTINGS.video.relevantKeywords.includes('肥鱼'))
  assert.ok(DEFAULT_SETTINGS.video.relevantKeywords.includes('DeepSeek'))
  assert.ok(Array.isArray(DEFAULT_SETTINGS.video.patterns))
})
