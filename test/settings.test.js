import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  DEFAULT_SETTINGS,
  mergeSettings,
  normalizeSettings,
  validateSettings,
  loadSettings,
  resolveBackend,
  dshHome,
  settingsPath,
  auditPath,
  CATEGORY_KEYS,
} from '../lib/settings.js'

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'feiyu-etiquette-settings-'))
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test('默认设置：rewriter.enabled=false，backend=compressed，audit 正文上限 200', () => {
  assert.equal(DEFAULT_SETTINGS.rewriter.enabled, false)
  assert.equal(DEFAULT_SETTINGS.rewriter.backend, 'compressed')
  assert.equal(DEFAULT_SETTINGS.audit.maxBodyChars, 200)
  assert.equal(DEFAULT_SETTINGS.audit.includeText, false)
  assert.equal(DEFAULT_SETTINGS.classify.strongTech.rules, '')
  assert.equal(DEFAULT_SETTINGS.rewriter.validation.minRatio, 0.5)
  assert.equal(DEFAULT_SETTINGS.rewriter.validation.maxRatio, 1.6)
  assert.deepEqual(DEFAULT_SETTINGS.classify.order, ['strongTech', 'fanwork', 'unrelated'])
  assert.deepEqual(DEFAULT_SETTINGS.classify.order, [...CATEGORY_KEYS])
  assert.ok(Object.isFrozen(DEFAULT_SETTINGS))
  assert.ok(Object.isFrozen(DEFAULT_SETTINGS.rewriter))
})

test('深合并：未知键保留，数组整体替换，对象递归合并', () => {
  const merged = mergeSettings(DEFAULT_SETTINGS, {
    classify: { fanwork: { keywords: ['自定义鱼梗'] } },
    rewriter: { enabled: true },
    myNote: { why: '规则鱼备注' },
  })
  assert.deepEqual(merged.classify.fanwork.keywords, ['自定义鱼梗'])
  // 未覆盖的档位关键词仍在
  assert.ok(merged.classify.strongTech.keywords.includes('DeepSeek'))
  assert.equal(merged.rewriter.enabled, true)
  assert.equal(merged.rewriter.timeoutMs, DEFAULT_SETTINGS.rewriter.timeoutMs)
  assert.deepEqual(merged.myNote, { why: '规则鱼备注' })
  // 不污染默认值
  assert.equal(DEFAULT_SETTINGS.rewriter.enabled, false)
})

test('校验：backend 只允许 compressed（original 已弃用）', () => {
  assert.deepEqual(validateSettings({ rewriter: { backend: 'compressed' } }).errors, [])
  const legacy = validateSettings({ rewriter: { backend: 'original' } })
  assert.equal(legacy.errors.length, 1)
  assert.match(legacy.errors[0], /必须是 compressed/)
  for (const bad of ['both', 'compressed+original', '', 'auto']) {
    const { errors } = validateSettings({ rewriter: { backend: bad } })
    assert.equal(errors.length, 1, `backend=${bad} 应报错`)
    assert.match(errors[0], /必须是 compressed/)
  }
})

test('校验：baseUrl 必须是合法 http(s)，超时/重试/阈值有范围', () => {
  assert.equal(validateSettings({ rewriter: { compressed: { baseUrl: 'ftp://127.0.0.1' } } }).errors.length, 1)
  assert.equal(validateSettings({ rewriter: { compressed: { baseUrl: '不是地址' } } }).errors.length, 1)
  assert.equal(validateSettings({ rewriter: { compressed: { baseUrl: 'https://example.com/v1' } } }).errors.length, 0)
  assert.equal(validateSettings({ rewriter: { timeoutMs: 10 } }).errors.length, 1)
  assert.equal(validateSettings({ rewriter: { timeoutMs: 100 } }).errors.length, 0)
  assert.equal(validateSettings({ rewriter: { timeoutMs: 600001 } }).errors.length, 1)
  assert.equal(validateSettings({ rewriter: { maxRetries: 9 } }).errors.length, 1)
  assert.equal(validateSettings({ rewriter: { validation: { maxCopyRatio: 1.5 } } }).errors.length, 1)
  assert.equal(validateSettings({ rewriter: { validation: { minChars: 100, maxChars: 10 } } }).errors.length, 1)
  assert.equal(validateSettings({ rewriter: { validation: { minRatio: 2, maxRatio: 1.6 } } }).errors.length, 1)
  assert.equal(validateSettings({ rewriter: { validation: { minRatio: 0.5, maxRatio: 1.6 } } }).errors.length, 0)
})

test('校验：classify.default / order 必须是三档', () => {
  assert.equal(validateSettings({ classify: { default: 'nope' } }).errors.length, 1)
  assert.equal(validateSettings({ classify: { order: ['fanwork', 'strongTech'] } }).errors.length, 0)
  assert.equal(validateSettings({ classify: { order: ['fanwork', 'fanwork'] } }).errors.length, 1)
  assert.equal(validateSettings({ classify: { order: ['fanwork', 'nope'] } }).errors.length, 1)
})

test('校验：每档 rules 只接受字符串或字符串数组（清单草案字段名）', () => {
  assert.deepEqual(validateSettings({ classify: { fanwork: { rules: '鱼.娘' } } }).errors, [])
  assert.deepEqual(validateSettings({ classify: { fanwork: { rules: ['鱼.娘', '铁盆'] } } }).errors, [])
  assert.equal(validateSettings({ classify: { fanwork: { rules: 42 } } }).errors.length, 1)
  assert.equal(validateSettings({ classify: { fanwork: { rules: ['ok', 1] } } }).errors.length, 1)
  const { warnings } = validateSettings({ classify: { fanwork: { rules: '[坏' } } })
  assert.equal(warnings.length, 1)
})

test('校验：video 段（词表数组、patterns 正则、两个 policy 二选一）', () => {
  assert.deepEqual(validateSettings({ video: { unrelatedPolicy: 'block' } }).errors, [])
  assert.deepEqual(validateSettings({ video: { unrelatedPolicy: 'allow' } }).errors, [])
  assert.equal(validateSettings({ video: { unrelatedPolicy: 'skip' } }).errors.length, 1)
  assert.deepEqual(validateSettings({ video: { relevantPolicy: 'allow' } }).errors, [])
  assert.deepEqual(validateSettings({ video: { relevantPolicy: 'block' } }).errors, [])
  assert.equal(validateSettings({ video: { relevantPolicy: 'skip' } }).errors.length, 1)
  assert.equal(validateSettings({ video: { relevantKeywords: '肥鱼' } }).errors.length, 1)
  assert.equal(validateSettings({ video: { patterns: [1] } }).errors.length, 1)
  const { warnings } = validateSettings({ video: { patterns: ['[坏'] } })
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /video\.patterns/)
})

test('默认设置包含 video 段：出厂 relevantPolicy=allow、unrelatedPolicy=block', () => {
  assert.equal(DEFAULT_SETTINGS.video.relevantPolicy, 'allow')
  assert.equal(DEFAULT_SETTINGS.video.unrelatedPolicy, 'block')
  assert.ok(DEFAULT_SETTINGS.video.relevantKeywords.includes('肥鱼'))
  assert.ok(DEFAULT_SETTINGS.video.relevantKeywords.includes('DeepSeek'))
})

test('校验：service 段（port / startupTimeoutMs / modelFile / autoStart / idleStopAfterMs）', () => {
  assert.deepEqual(validateSettings({ service: { port: 8181, startupTimeoutMs: 60000 } }).errors, [])
  assert.equal(validateSettings({ service: { port: 0 } }).errors.length, 1)
  assert.equal(validateSettings({ service: { port: 70000 } }).errors.length, 1)
  assert.equal(validateSettings({ service: { startupTimeoutMs: 100 } }).errors.length, 1)
  assert.equal(validateSettings({ service: { modelFile: '' } }).errors.length, 1)
  assert.equal(validateSettings({ service: { autoStart: 'yes' } }).errors.length, 1)
  assert.equal(validateSettings({ service: { idleStopAfterMs: -1 } }).errors.length, 1)
  assert.equal(validateSettings({ service: { idleStopAfterMs: 5000 } }).errors.length, 0)
  assert.equal(DEFAULT_SETTINGS.service.port, 8181)
  assert.equal(DEFAULT_SETTINGS.service.startupTimeoutMs, 60000)
  assert.equal(DEFAULT_SETTINGS.service.autoStart, true)
  assert.equal(DEFAULT_SETTINGS.service.idleStopAfterMs, 0)
})

test('校验：audit.includeText 必须是布尔值', () => {
  assert.deepEqual(validateSettings({ audit: { includeText: false } }).errors, [])
  assert.equal(validateSettings({ audit: { includeText: 'no' } }).errors.length, 1)
})

test('归一化：order 缺档自动补全、数组过滤非字符串、非法标量保留给下游 fail-closed', () => {
  const { settings } = normalizeSettings({
    classify: { order: ['fanwork'] },
    rewriter: { backend: 'both' },
  })
  assert.deepEqual(settings.classify.order, ['fanwork'])
  // 校验会报错，但归一化不静默改成合法值
  assert.equal(settings.rewriter.backend, 'both')

  const filtered = normalizeSettings({
    classify: { fanwork: { keywords: ['肥鱼', 123, '', null, '鲸鱼娘'], patterns: ['鱼.*', 42] } },
  }).settings
  assert.deepEqual(filtered.classify.fanwork.keywords, ['肥鱼', '鲸鱼娘'])
  assert.deepEqual(filtered.classify.fanwork.patterns, ['鱼.*'])

  const emptyOrder = normalizeSettings({ classify: { order: [] } }).settings
  assert.deepEqual(emptyOrder.classify.order, ['strongTech', 'fanwork', 'unrelated'])

  // video 词表同样过滤非字符串项
  const filteredVideo = normalizeSettings({ video: { relevantKeywords: ['肥鱼', 1, '', null] } }).settings
  assert.deepEqual(filteredVideo.video.relevantKeywords, ['肥鱼'])
})

test('resolveBackend：只支持 compressed，original 等非法值返回 error', () => {
  const base = normalizeSettings({}).settings
  assert.equal(resolveBackend(base).name, 'compressed')
  assert.match(resolveBackend(base).baseUrl, /^http:\/\/127\.0\.0\.1:8181$/)

  // 原版模型已弃用：写了 original 也解析失败（gate 会按 rewriter_error 拦住）
  const legacy = normalizeSettings({ rewriter: { backend: 'original' } }).settings
  const legacyResult = resolveBackend(legacy)
  assert.ok(legacyResult.error)
  assert.match(legacyResult.error, /必须是 compressed/)

  const bad = normalizeSettings({ rewriter: { backend: 'both' } }).settings
  const result = resolveBackend(bad)
  assert.ok(result.error)
  assert.match(result.error, /必须是 compressed/)
})

test('路径：DSH_HOME 优先，兜底 ~/.dsh', () => {
  assert.equal(dshHome({ DSH_HOME: 'D:/dsh' }), 'D:/dsh')
  const fallback = dshHome({})
  assert.ok(fallback.endsWith('.dsh') || fallback.endsWith('.dsh\\'))
  assert.equal(settingsPath({ DSH_HOME: 'D:/dsh' }), join('D:/dsh', 'feiyu-etiquette', 'config.json'))
  assert.equal(auditPath({ DSH_HOME: 'D:/dsh' }), join('D:/dsh', 'feiyu-etiquette', 'audit.jsonl'))
})

test('loadSettings：文件不存在 → 默认值（fail-closed），exists=false', () => {
  const { dir, cleanup } = tempDir()
  try {
    const loaded = loadSettings({ file: join(dir, 'config.json') })
    assert.equal(loaded.exists, false)
    assert.equal(loaded.settings.rewriter.enabled, false)
    assert.deepEqual(loaded.errors, [])
  } finally {
    cleanup()
  }
})

test('loadSettings：合法文件覆盖默认值，未知键保留', () => {
  const { dir, cleanup } = tempDir()
  try {
    const file = join(dir, 'config.json')
    writeFileSync(
      file,
      JSON.stringify({
        rewriter: { enabled: true, backend: 'compressed', timeoutMs: 5000 },
        note: '规则鱼：二创优先',
      }),
      'utf8',
    )
    const loaded = loadSettings({ file })
    assert.equal(loaded.exists, true)
    assert.equal(loaded.settings.rewriter.enabled, true)
    assert.equal(loaded.settings.rewriter.backend, 'compressed')
    assert.equal(loaded.settings.rewriter.timeoutMs, 5000)
    assert.equal(loaded.settings.note, '规则鱼：二创优先')
    assert.deepEqual(loaded.errors, [])
  } finally {
    cleanup()
  }
})

test('loadSettings：坏 JSON / 坏 backend → 回落默认并报 errors', () => {
  const { dir, cleanup } = tempDir()
  try {
    const broken = join(dir, 'broken.json')
    writeFileSync(broken, '{ 这不是 JSON', 'utf8')
    const loaded = loadSettings({ file: broken })
    assert.ok(loaded.errors.length >= 1)
    assert.equal(loaded.settings.rewriter.enabled, false)

    const badBackend = join(dir, 'bad-backend.json')
    writeFileSync(badBackend, JSON.stringify({ rewriter: { enabled: true, backend: 'both' } }), 'utf8')
    const second = loadSettings({ file: badBackend })
    assert.ok(second.errors.some((message) => /backend/.test(message)))
  } finally {
    cleanup()
  }
})

test('loadSettings：合法的非法正则只记 warning，不阻断', () => {
  const { dir, cleanup } = tempDir()
  try {
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'config.json')
    writeFileSync(file, JSON.stringify({ classify: { fanwork: { patterns: ['[未闭合'] } } }), 'utf8')
    const loaded = loadSettings({ file })
    assert.deepEqual(loaded.errors, [])
    assert.equal(loaded.warnings.length, 1)
    assert.match(loaded.warnings[0], /正则/)
  } finally {
    cleanup()
  }
})
