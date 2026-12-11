import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { decide, REASONS, truncateBody } from '../lib/gate.js'
import { classifyVideo } from '../lib/video.js'
import { normalizeSettings } from '../lib/settings.js'
import { startMockServer, replyContent } from './helpers/mock-server.js'

function tempAudit() {
  const dir = mkdtempSync(join(tmpdir(), 'feiyu-etiquette-gate-'))
  return {
    dir,
    file: join(dir, 'audit.jsonl'),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}

function settingsFor(overrides = {}) {
  return normalizeSettings(overrides).settings
}

function readAudit(file) {
  return readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

/** 视频相关的默认上下文：让三档用例继续走「第二判」。 */
const RELEVANT_VIDEO = { videoTitle: '【肥鱼】DeepSeek 插件评测' }

async function decideWithRelevantVideo(input, settings, deps = {}) {
  const payload = typeof input === 'string' ? { comment: input } : { ...input }
  return decide(
    { ...payload, context: { ...RELEVANT_VIDEO, ...(payload.context ?? {}) } },
    settings,
    deps,
  )
}

test('默认关闭：fanwork → block(rewriter_disabled)，不调改写器', async () => {
  const audit = tempAudit()
  try {
    let called = false
    const result = await decideWithRelevantVideo(
      { text: '鲸鱼娘今天又被按在铁盆里了' },
      settingsFor({}),
      { auditPath: audit.file, rewrite: async () => { called = true; return { ok: true, text: 'x' } } },
    )
    assert.equal(called, false)
    assert.equal(result.action, 'block')
    assert.equal(result.reason, REASONS.REWRITER_DISABLED)
    assert.equal(result.category, 'fanwork')

    const records = readAudit(audit.file)
    assert.equal(records.length, 1)
    assert.equal(records[0].reason, 'rewriter_disabled')
    assert.equal(records[0].rewriter, 'disabled')
    assert.ok(records[0].time)
    // 默认不写正文（清单第四节 + SKILL 第 7 节）
    assert.equal(records[0].text, undefined)
  } finally {
    audit.cleanup()
  }
})

test('unrelated → block(unrelated_default_block)', async () => {
  const audit = tempAudit()
  try {
    const result = await decideWithRelevantVideo('这家火锅店排队两小时，值了', settingsFor({}), { auditPath: audit.file })
    assert.equal(result.action, 'block')
    assert.equal(result.reason, REASONS.UNRELATED_DEFAULT_BLOCK)
    assert.equal(result.category, 'unrelated')
    assert.equal(result.matched, null)
  } finally {
    audit.cleanup()
  }
})

test('strong-tech → pass(strong_tech_pass)，不改写', async () => {
  const audit = tempAudit()
  try {
    let called = false
    const result = await decideWithRelevantVideo(
      'DeepSeek 这期模型评测讲得不错，代码开源了吗',
      settingsFor({}),
      { auditPath: audit.file, rewrite: async () => { called = true; return { ok: true, text: 'x' } } },
    )
    assert.equal(called, false)
    assert.equal(result.action, 'pass')
    assert.equal(result.reason, REASONS.STRONG_TECH_PASS)
    assert.equal(result.category, 'strong-tech')
    assert.equal(result.rewritten, undefined)
  } finally {
    audit.cleanup()
  }
})

test('fanwork 改写链路（mock 服务）：enabled + 成功 → action=rewrite，审计一行', async (t) => {
  const server = await startMockServer((_req, res) => {
    replyContent(res, '确实有点东西，代码也放出来了')
  })
  t.after(() => server.close())

  const audit = tempAudit()
  t.after(() => audit.cleanup())

  const settings = settingsFor({
    rewriter: {
      enabled: true,
      backend: 'compressed',
      compressed: { baseUrl: server.baseUrl },
      timeoutMs: 2000,
      maxRetries: 0,
    },
    audit: { includeText: true },
  })

  const result = await decideWithRelevantVideo(
    { comment: '鲸鱼娘这期二创我觉得挺不错的，鱼八股收尾也很灵性', context: { videoTitle: '【肥鱼】二创合集' } },
    settings,
    { auditPath: audit.file },
  )

  assert.equal(result.action, 'rewrite', JSON.stringify(result))
  assert.equal(result.reason, REASONS.FANWORK_REWRITTEN)
  assert.equal(result.rewritten, '确实有点东西，代码也放出来了')
  assert.equal(result.backend, 'compressed')
  assert.equal(result.auditWritten, true)

  const records = readAudit(audit.file)
  assert.equal(records.length, 1)
  assert.equal(records[0].action, 'rewrite')
  assert.equal(records[0].reason, 'fanwork_rewritten')
  assert.equal(records[0].backend, 'compressed')
  assert.equal(records[0].rewriter, 'ok')
  assert.ok(records[0].time)
  assert.equal(records[0].isOwnVideo, false)
  assert.equal(records[0].source, '【肥鱼】二创合集')
})

test('改写超时 → block(rewriter_timeout)', async (t) => {
  const server = await startMockServer((_req, res) => {
    setTimeout(() => replyContent(res, '迟到'), 500)
  })
  t.after(() => server.close())

  const audit = tempAudit()
  t.after(() => audit.cleanup())

  const settings = settingsFor({
    rewriter: {
      enabled: true,
      backend: 'compressed',
      compressed: { baseUrl: server.baseUrl },
      timeoutMs: 100,
      maxRetries: 0,
    },
  })
  const result = await decideWithRelevantVideo('鲸鱼娘被按在铁盆里', settings, { auditPath: audit.file })
  assert.equal(result.action, 'block')
  assert.equal(result.reason, REASONS.REWRITER_TIMEOUT)
})

test('改写输出为空 → block(rewriter_invalid_output)', async (t) => {
  const server = await startMockServer((_req, res) => replyContent(res, '  '))
  t.after(() => server.close())

  const audit = tempAudit()
  t.after(() => audit.cleanup())

  const settings = settingsFor({
    rewriter: { enabled: true, backend: 'compressed', compressed: { baseUrl: server.baseUrl }, maxRetries: 0 },
  })
  const result = await decideWithRelevantVideo('鲸鱼娘好可爱', settings, { auditPath: audit.file })
  assert.equal(result.action, 'block')
  assert.equal(result.reason, REASONS.REWRITER_INVALID_OUTPUT)
})

test('改写照抄原文 → block(rewriter_invalid_output)', async (t) => {
  const source = '鲸鱼娘今天又被按在铁盆里了'
  const server = await startMockServer((_req, res) => replyContent(res, source))
  t.after(() => server.close())

  const audit = tempAudit()
  t.after(() => audit.cleanup())

  const settings = settingsFor({
    rewriter: { enabled: true, backend: 'compressed', compressed: { baseUrl: server.baseUrl }, maxRetries: 0 },
  })
  const result = await decideWithRelevantVideo(source, settings, { auditPath: audit.file })
  assert.equal(result.action, 'block')
  assert.equal(result.reason, REASONS.REWRITER_INVALID_OUTPUT)
})

test('改写器连不上 → block(rewriter_error)', async (t) => {
  const server = await startMockServer((_req, res) => replyContent(res, 'x'))
  const dead = server.baseUrl
  await server.close()

  const audit = tempAudit()
  t.after(() => audit.cleanup())

  const settings = settingsFor({
    rewriter: { enabled: true, backend: 'compressed', compressed: { baseUrl: dead }, timeoutMs: 500, maxRetries: 0 },
  })
  const result = await decideWithRelevantVideo('鲸鱼娘好可爱', settings, { auditPath: audit.file })
  assert.equal(result.action, 'block')
  assert.equal(result.reason, REASONS.REWRITER_ERROR)
})

test('backend 非法（二选一被破坏）→ block(rewriter_error)，fail-closed', async () => {
  const audit = tempAudit()
  try {
    const settings = settingsFor({ rewriter: { enabled: true, backend: 'both' } })
    const result = await decideWithRelevantVideo('鲸鱼娘好可爱', settings, { auditPath: audit.file })
    assert.equal(result.action, 'block')
    assert.equal(result.reason, REASONS.REWRITER_ERROR)
    assert.match(result.error, /必须是 compressed/)
  } finally {
    audit.cleanup()
  }
})

test('改写器抛异常 → block(internal_error)，仍写审计', async () => {
  const audit = tempAudit()
  try {
    const settings = settingsFor({ rewriter: { enabled: true, backend: 'compressed' } })
    const result = await decideWithRelevantVideo('鲸鱼娘好可爱', settings, {
      auditPath: audit.file,
      rewrite: async () => {
        throw new Error('模拟改写器爆炸')
      },
    })
    assert.equal(result.action, 'block')
    assert.equal(result.reason, REASONS.INTERNAL_ERROR)
    const records = readAudit(audit.file)
    assert.equal(records.length, 1)
    assert.equal(records[0].reason, 'internal_error')
  } finally {
    audit.cleanup()
  }
})

test('审计正文截断 ≤200 字（includeText=true 时）', async () => {
  const audit = tempAudit()
  try {
    const longText = `鲸鱼娘${'啊'.repeat(500)}`
    const result = await decideWithRelevantVideo(longText, settingsFor({ audit: { includeText: true } }), { auditPath: audit.file })
    assert.equal(result.action, 'block')
    const [record] = readAudit(audit.file)
    assert.equal([...record.text].length, 200)
    assert.equal(record.textTruncated, true)
  } finally {
    audit.cleanup()
  }
})

test('audit.enabled=false → 不写审计文件', async () => {
  const audit = tempAudit()
  try {
    const settings = settingsFor({ audit: { enabled: false } })
    const result = await decideWithRelevantVideo('火锅店排队两小时', settings, { auditPath: audit.file })
    assert.equal(result.action, 'block')
    assert.equal(result.auditWritten, true)
    assert.equal(existsSync(audit.file), false)
  } finally {
    audit.cleanup()
  }
})

test('默认审计不写正文（清单第四节 + SKILL 第 7 节）', async () => {
  const audit = tempAudit()
  try {
    const result = await decideWithRelevantVideo({ comment: '鲸鱼娘今天又被按在铁盆里了', context: { videoTitle: '二创合集', isOwnVideo: true } }, settingsFor({}), { auditPath: audit.file })
    assert.equal(result.action, 'block')
    const [record] = readAudit(audit.file)
    assert.equal(record.text, undefined)
    assert.equal(record.source, undefined)
    assert.equal(record.isOwnVideo, true)
    assert.equal(record.category, 'fanwork')
    assert.equal(record.reason, 'rewriter_disabled')
  } finally {
    audit.cleanup()
  }
})

test('视频相关时，评论分类只看评论正文（技术标题不直接放行评论）', async () => {
  const audit = tempAudit()
  try {
    const result = await decideWithRelevantVideo(
      { comment: '这家火锅店排队两小时，值了', source: 'DeepSeek V4 模型评测' },
      settingsFor({}),
      { auditPath: audit.file },
    )
    assert.equal(result.videoCategory, 'relevant')
    assert.equal(result.category, 'unrelated')
    assert.equal(result.action, 'block')
    assert.equal(result.reason, REASONS.UNRELATED_DEFAULT_BLOCK)
  } finally {
    audit.cleanup()
  }
})

test('审计：includeText=false 时改写后正文也不写（rewritten 同样算正文）', async (t) => {
  const server = await startMockServer((_req, res) => {
    replyContent(res, '确实有点东西，代码也放出来了')
  })
  t.after(() => server.close())

  const audit = tempAudit()
  t.after(() => audit.cleanup())

  const settings = settingsFor({
    rewriter: {
      enabled: true,
      backend: 'compressed',
      compressed: { baseUrl: server.baseUrl },
      timeoutMs: 2000,
      maxRetries: 0,
    },
    // audit.includeText 默认 false
  })
  const result = await decideWithRelevantVideo('鲸鱼娘这期二创我觉得挺不错的，鱼八股收尾也很灵性', settings, { auditPath: audit.file })
  assert.equal(result.action, 'rewrite')
  assert.ok(result.rewritten)

  const [record] = readAudit(audit.file)
  assert.equal(record.text, undefined)
  assert.equal(record.rewritten, undefined)
  assert.equal(record.rewriter, 'ok')
})

test('truncateBody 按码点截断，不劈开代理对', () => {
  assert.deepEqual(truncateBody('鲸鱼娘', 10), { text: '鲸鱼娘', truncated: false })
  assert.deepEqual(truncateBody('鲸鱼娘好可爱', 3), { text: '鲸鱼娘', truncated: true })
  const emoji = '🐟鱼'
  assert.deepEqual(truncateBody(emoji, 1), { text: '🐟', truncated: true })
})

test('回归：出厂词表不含「摸鱼」「鱼头」，改写器关闭/开启两种设置下都判 unrelated + block', async () => {
  const audit = tempAudit()
  try {
    const settingsList = [
      settingsFor({}), // 改写器关闭（默认）
      settingsFor({ rewriter: { enabled: true, backend: 'compressed' } }), // 改写器开启
    ]
    for (const text of ['今天摸鱼', '鱼头汤真鲜']) {
      for (const settings of settingsList) {
        const result = await decideWithRelevantVideo(text, settings, { auditPath: audit.file })
        assert.equal(result.category, 'unrelated', `「${text}」应判 unrelated，实际 ${result.category}`)
        assert.equal(result.action, 'block')
        assert.equal(result.reason, REASONS.UNRELATED_DEFAULT_BLOCK)
      }
    }
    // 四次判定各写一行审计，rewriter 一律 disabled（改写器没参与 unrelated 判定）
    const records = readAudit(audit.file)
    assert.equal(records.length, 4)
    for (const record of records) assert.equal(record.rewriter, 'disabled')
  } finally {
    audit.cleanup()
  }
})

// ── 两次判断：第一判「视频两类」 ──

test('视频无关 + 默认 policy=block → block(unrelated_video_block)，改写器调用 0 次', async () => {
  const audit = tempAudit()
  try {
    let rewriteCalls = 0
    const settings = settingsFor({
      rewriter: { enabled: true, backend: 'compressed', compressed: { baseUrl: 'http://127.0.0.1:1' } },
    })
    const result = await decide(
      { comment: '鲸鱼娘好可爱', context: { videoTitle: '周末火锅探店' } },
      settings,
      {
        auditPath: audit.file,
        rewrite: async () => {
          rewriteCalls += 1
          return { ok: true, text: '不该被调用' }
        },
      },
    )
    assert.equal(rewriteCalls, 0, '视频无关直接 block，不许调改写器')
    assert.equal(result.action, 'block')
    assert.equal(result.reason, REASONS.UNRELATED_VIDEO_BLOCK)
    assert.equal(result.videoCategory, 'unrelated')
    assert.equal(result.category, 'unrelated')

    const [record] = readAudit(audit.file)
    assert.equal(record.videoCategory, 'unrelated')
    assert.equal(record.rewriter, 'disabled')
    assert.equal(record.reason, 'unrelated_video_block')
  } finally {
    audit.cleanup()
  }
})

test('视频无关 + allow + 技术评论 → block(unrelated_video_tech_block)，不调改写器', async () => {
  const audit = tempAudit()
  try {
    let rewriteCalls = 0
    const settings = settingsFor({
      video: { unrelatedPolicy: 'allow' },
      rewriter: { enabled: true, backend: 'compressed', compressed: { baseUrl: 'http://127.0.0.1:1' } },
    })
    const result = await decide(
      { comment: '这期讲的是 DeepSeek 模型评测吧', context: { videoTitle: '周末火锅探店' } },
      settings,
      { auditPath: audit.file, rewrite: async () => { rewriteCalls += 1; return { ok: true, text: 'x' } } },
    )
    assert.equal(rewriteCalls, 0)
    assert.equal(result.action, 'block')
    assert.equal(result.reason, REASONS.UNRELATED_VIDEO_TECH_BLOCK)
    assert.equal(result.category, 'strong-tech')
    assert.equal(result.videoCategory, 'unrelated')
  } finally {
    audit.cleanup()
  }
})

test('视频无关 + allow + 二创评论 → block(unrelated_video_fanwork_block)，不调改写器', async () => {
  const audit = tempAudit()
  try {
    let rewriteCalls = 0
    const settings = settingsFor({
      video: { unrelatedPolicy: 'allow' },
      rewriter: { enabled: true, backend: 'compressed', compressed: { baseUrl: 'http://127.0.0.1:1' } },
    })
    const result = await decide(
      { comment: '鲸鱼娘好可爱', context: { videoTitle: '周末火锅探店' } },
      settings,
      { auditPath: audit.file, rewrite: async () => { rewriteCalls += 1; return { ok: true, text: 'x' } } },
    )
    assert.equal(rewriteCalls, 0)
    assert.equal(result.action, 'block')
    assert.equal(result.reason, REASONS.UNRELATED_VIDEO_FANWORK_BLOCK)
    assert.equal(result.category, 'fanwork')
  } finally {
    audit.cleanup()
  }
})

test('视频无关 + allow + 无关评论 + 改写器关闭 → block(rewriter_disabled)', async () => {
  const audit = tempAudit()
  try {
    const settings = settingsFor({ video: { unrelatedPolicy: 'allow' } })
    const result = await decide(
      { comment: '这家火锅店排队两小时，值了', context: { videoTitle: '周末火锅探店' } },
      settings,
      { auditPath: audit.file },
    )
    assert.equal(result.action, 'block')
    assert.equal(result.reason, REASONS.REWRITER_DISABLED)
    assert.equal(result.category, 'unrelated')
    assert.equal(result.videoCategory, 'unrelated')
  } finally {
    audit.cleanup()
  }
})

test('视频无关 + allow + 无关评论 + 改写成功 → rewrite(unrelated_video_rewritten)', async (t) => {
  const server = await startMockServer((_req, res) => {
    replyContent(res, '排队两小时终于吃上了，这顿值')
  })
  t.after(() => server.close())

  const audit = tempAudit()
  t.after(() => audit.cleanup())

  const settings = settingsFor({
    video: { unrelatedPolicy: 'allow' },
    rewriter: {
      enabled: true,
      backend: 'compressed',
      compressed: { baseUrl: server.baseUrl },
      timeoutMs: 2000,
      maxRetries: 0,
    },
  })
  const result = await decide(
    { comment: '这家火锅店排队两小时，值了', context: { videoTitle: '周末火锅探店' } },
    settings,
    { auditPath: audit.file },
  )

  assert.equal(result.action, 'rewrite', JSON.stringify(result))
  assert.equal(result.reason, REASONS.UNRELATED_VIDEO_REWRITTEN)
  assert.equal(result.rewritten, '排队两小时终于吃上了，这顿值')
  assert.equal(result.category, 'unrelated')
  assert.equal(result.videoCategory, 'unrelated')
  assert.equal(server.requests.length, 1)

  const [record] = readAudit(audit.file)
  assert.equal(record.videoCategory, 'unrelated')
  assert.equal(record.rewriter, 'ok')
})

test('视频无关 + allow + 无关评论 + 改写超时 → block(rewriter_timeout)', async (t) => {
  const server = await startMockServer((_req, res) => {
    setTimeout(() => replyContent(res, '迟到'), 500)
  })
  t.after(() => server.close())

  const audit = tempAudit()
  t.after(() => audit.cleanup())

  const settings = settingsFor({
    video: { unrelatedPolicy: 'allow' },
    rewriter: {
      enabled: true,
      backend: 'compressed',
      compressed: { baseUrl: server.baseUrl },
      timeoutMs: 100,
      maxRetries: 0,
    },
  })
  const result = await decide(
    { comment: '这家火锅店排队两小时，值了', context: { videoTitle: '周末火锅探店' } },
    settings,
    { auditPath: audit.file },
  )
  assert.equal(result.action, 'block')
  assert.equal(result.reason, REASONS.REWRITER_TIMEOUT)
})

test('视频无关 + allow + 无关评论 + 空输出 → block(rewriter_invalid_output)', async (t) => {
  const server = await startMockServer((_req, res) => replyContent(res, '   '))
  t.after(() => server.close())

  const audit = tempAudit()
  t.after(() => audit.cleanup())

  const settings = settingsFor({
    video: { unrelatedPolicy: 'allow' },
    rewriter: {
      enabled: true,
      backend: 'compressed',
      compressed: { baseUrl: server.baseUrl },
      timeoutMs: 2000,
      maxRetries: 0,
    },
  })
  const result = await decide(
    { comment: '这家火锅店排队两小时，值了', context: { videoTitle: '周末火锅探店' } },
    settings,
    { auditPath: audit.file },
  )
  assert.equal(result.action, 'block')
  assert.equal(result.reason, REASONS.REWRITER_INVALID_OUTPUT)
})

test('视频相关 + relevantPolicy=block → 全部 block(relevant_video_block)，不分类不调改写器', async () => {
  const audit = tempAudit()
  try {
    let rewriteCalls = 0
    const settings = settingsFor({
      video: { relevantPolicy: 'block' },
      rewriter: { enabled: true, backend: 'compressed', compressed: { baseUrl: 'http://127.0.0.1:1' } },
    })
    for (const comment of ['这期 DeepSeek 讲得不错', '鲸鱼娘好可爱', '火锅店排队两小时']) {
      const result = await decide(
        { comment, context: { videoTitle: '【肥鱼】DeepSeek 插件评测' } },
        settings,
        { auditPath: audit.file, rewrite: async () => { rewriteCalls += 1; return { ok: true, text: 'x' } } },
      )
      assert.equal(result.action, 'block', comment)
      assert.equal(result.reason, REASONS.RELEVANT_VIDEO_BLOCK, comment)
      assert.equal(result.videoCategory, 'relevant')
      assert.equal(result.category, 'unrelated')
      assert.equal(result.bucket, null)
    }
    assert.equal(rewriteCalls, 0)
  } finally {
    audit.cleanup()
  }
})

test('视频词表可配置：替换 relevantKeywords 后按新词判定', () => {
  const custom = settingsFor({ video: { relevantKeywords: ['我的频道'], patterns: [] } })
  assert.equal(classifyVideo({ videoTitle: '欢迎来到我的频道' }, custom).category, 'relevant')
  // 出厂词被整体替换后不再生效
  assert.equal(classifyVideo({ videoTitle: '肥鱼今天直播' }, custom).category, 'unrelated')
  assert.equal(classifyVideo({ videoTitle: '欢迎来到我的频道' }, settingsFor({})).category, 'unrelated')
})

test('视频判定：context 缺失视为无关，标题/简介都参与，comment 不参与', () => {
  const settings = settingsFor({})
  assert.equal(classifyVideo({}, settings).category, 'unrelated')
  assert.equal(classifyVideo({}, settings).reason, 'no_context')
  assert.equal(classifyVideo({ videoDescription: '本期聊 DeepSeek 插件' }, settings).category, 'relevant')
  // 评论正文（comment）不是 video.js 的输入，传进去也不该影响视频判定
  assert.equal(classifyVideo({ videoTitle: '火锅探店', comment: 'DeepSeek 真强' }, settings).category, 'unrelated')
})

test('context 缺失（缺信息=不可信）：默认 → block(unrelated_video_block)', async () => {
  const audit = tempAudit()
  try {
    const result = await decide('鲸鱼娘好可爱', settingsFor({}), { auditPath: audit.file })
    assert.equal(result.videoCategory, 'unrelated')
    assert.equal(result.action, 'block')
    assert.equal(result.reason, REASONS.UNRELATED_VIDEO_BLOCK)
    assert.equal(result.category, 'unrelated')
  } finally {
    audit.cleanup()
  }
})

test('context 缺失 + allow + 二创评论 → block(unrelated_video_fanwork_block)，不退回三档处置', async () => {
  const audit = tempAudit()
  try {
    const result = await decide(
      '鲸鱼娘好可爱',
      settingsFor({ video: { unrelatedPolicy: 'allow' } }),
      { auditPath: audit.file },
    )
    assert.equal(result.videoCategory, 'unrelated')
    assert.equal(result.action, 'block')
    assert.equal(result.reason, REASONS.UNRELATED_VIDEO_FANWORK_BLOCK)
    assert.equal(result.category, 'fanwork')
  } finally {
    audit.cleanup()
  }
})

test('context 缺失 + allow + 无关评论 + 改写器关闭 → block(rewriter_disabled)', async () => {
  const audit = tempAudit()
  try {
    const result = await decide(
      '这家火锅店排队两小时，值了',
      settingsFor({ video: { unrelatedPolicy: 'allow' } }),
      { auditPath: audit.file },
    )
    assert.equal(result.videoCategory, 'unrelated')
    assert.equal(result.action, 'block')
    assert.equal(result.reason, REASONS.REWRITER_DISABLED)
    assert.equal(result.category, 'unrelated')
  } finally {
    audit.cleanup()
  }
})

test('context 缺失 + allow + 无关评论 + 改写成功 → rewrite(unrelated_video_rewritten)', async (t) => {
  const server = await startMockServer((_req, res) => {
    replyContent(res, '排队两小时终于吃上了，这顿值')
  })
  t.after(() => server.close())

  const audit = tempAudit()
  t.after(() => audit.cleanup())

  const settings = settingsFor({
    video: { unrelatedPolicy: 'allow' },
    rewriter: {
      enabled: true,
      backend: 'compressed',
      compressed: { baseUrl: server.baseUrl },
      timeoutMs: 2000,
      maxRetries: 0,
    },
  })
  const result = await decide('这家火锅店排队两小时，值了', settings, { auditPath: audit.file })
  assert.equal(result.action, 'rewrite')
  assert.equal(result.reason, REASONS.UNRELATED_VIDEO_REWRITTEN)
  assert.equal(result.videoCategory, 'unrelated')
})

// ── 按需启动小模型（service 注入）──

function fakeService(overrides = {}) {
  const calls = []
  return {
    calls,
    async status() {
      calls.push('status')
      return overrides.status ?? { state: 'stopped' }
    },
    async ensureRunning(options) {
      calls.push(['ensureRunning', options])
      return overrides.ensure ?? { ok: true, alreadyRunning: false, elapsedMs: 1200 }
    },
    async noteRewrite() {
      calls.push('noteRewrite')
      return { ok: true }
    },
    async stop() {
      calls.push('stop')
      return { ok: true }
    },
  }
}

test('按需启动：ensureRunning 成功 → 改写继续，返回 serviceStartMs 并登记 idleStop', async () => {
  const audit = tempAudit()
  try {
    const service = fakeService()
    const settings = settingsFor({
      rewriter: { enabled: true, backend: 'compressed' },
    })
    const result = await decideWithRelevantVideo(
      '鲸鱼娘这期二创挺灵性的',
      settings,
      {
        auditPath: audit.file,
        service,
        rewrite: async () => ({ ok: true, text: '确实有点东西，代码也放出来了', backend: 'compressed', attempts: 1 }),
      },
    )

    assert.equal(result.action, 'rewrite')
    assert.equal(result.serviceStartMs, 1200)
    assert.equal(service.calls.some((item) => Array.isArray(item) && item[0] === 'ensureRunning'), true)
    assert.equal(service.calls.includes('noteRewrite'), true)

    const [record] = readAudit(audit.file)
    assert.equal(record.serviceStartMs, 1200)
  } finally {
    audit.cleanup()
  }
})

test('按需启动：service.autoStart=false 且服务未就绪 → block(rewriter_error)，不自动起', async () => {
  const audit = tempAudit()
  try {
    const service = fakeService({ status: { state: 'stopped' } })
    let rewriteCalled = false
    const settings = settingsFor({
      rewriter: { enabled: true, backend: 'compressed' },
      service: { autoStart: false },
    })
    const result = await decideWithRelevantVideo('鲸鱼娘这期二创挺灵性的', settings, {
      auditPath: audit.file,
      service,
      rewrite: async () => {
        rewriteCalled = true
        return { ok: true, text: 'x' }
      },
    })

    assert.equal(rewriteCalled, false)
    assert.equal(result.action, 'block')
    assert.equal(result.reason, REASONS.REWRITER_ERROR)
    assert.match(result.error, /autoStart=false/)
    // 不应调 ensureRunning（不自动起）
    assert.equal(service.calls.some((item) => Array.isArray(item) && item[0] === 'ensureRunning'), false)
  } finally {
    audit.cleanup()
  }
})

test('按需启动：autoStart=false 但服务已就绪 → 正常改写', async () => {
  const audit = tempAudit()
  try {
    const service = fakeService({ status: { state: 'ready' } })
    const settings = settingsFor({
      rewriter: { enabled: true, backend: 'compressed' },
      service: { autoStart: false },
    })
    const result = await decideWithRelevantVideo('鲸鱼娘这期二创挺灵性的', settings, {
      auditPath: audit.file,
      service,
      rewrite: async () => ({ ok: true, text: '确实有点东西，代码也放出来了' }),
    })
    assert.equal(result.action, 'rewrite')
  } finally {
    audit.cleanup()
  }
})

test('按需启动：ensureRunning 失败 → block(rewriter_error)', async () => {
  const audit = tempAudit()
  try {
    const service = fakeService({ ensure: { ok: false, reason: 'failed', error: '找不到启动器' } })
    const settings = settingsFor({ rewriter: { enabled: true, backend: 'compressed' } })
    const result = await decideWithRelevantVideo('鲸鱼娘这期二创挺灵性的', settings, {
      auditPath: audit.file,
      service,
      rewrite: async () => ({ ok: true, text: 'x' }),
    })
    assert.equal(result.action, 'block')
    assert.equal(result.reason, REASONS.REWRITER_ERROR)
    assert.match(result.error, /找不到启动器/)
  } finally {
    audit.cleanup()
  }
})

test('按需启动：ensureRunning 超时 → block(rewriter_timeout)', async () => {
  const audit = tempAudit()
  try {
    const service = fakeService({ ensure: { ok: false, reason: 'timeout', error: '服务在 60000ms 内没有就绪' } })
    const settings = settingsFor({ rewriter: { enabled: true, backend: 'compressed' } })
    const result = await decideWithRelevantVideo('鲸鱼娘这期二创挺灵性的', settings, {
      auditPath: audit.file,
      service,
    })
    assert.equal(result.action, 'block')
    assert.equal(result.reason, REASONS.REWRITER_TIMEOUT)
  } finally {
    audit.cleanup()
  }
})

test('按需启动：未注入 service 时行为不变（纯库调用）', async () => {
  const audit = tempAudit()
  try {
    const settings = settingsFor({ rewriter: { enabled: true, backend: 'compressed' } })
    const result = await decideWithRelevantVideo('鲸鱼娘这期二创挺灵性的', settings, {
      auditPath: audit.file,
      rewrite: async () => ({ ok: true, text: '确实有点东西，代码也放出来了' }),
    })
    assert.equal(result.action, 'rewrite')
    assert.equal(result.serviceStartMs, undefined)
  } finally {
    audit.cleanup()
  }
})
