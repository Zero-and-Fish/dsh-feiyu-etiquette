import test from 'node:test'
import assert from 'node:assert/strict'

import { rewrite, validateOutput, copyRatio, normalizeForCopy, stripThinkingTags, looksLikeInstruction, DEFAULT_PROMPT } from '../lib/rewriter.js'
import { normalizeSettings } from '../lib/settings.js'
import { startMockServer, replyContent, replyError } from './helpers/mock-server.js'

function settingsFor(baseUrl, overrides = {}) {
  return normalizeSettings({
    rewriter: {
      enabled: true,
      backend: 'compressed',
      compressed: { baseUrl, model: 'mock-model' },
      timeoutMs: 2000,
      maxRetries: 0,
      ...overrides,
    },
  }).settings
}

const noSleep = { sleep: async () => {} }

test('改写成功：发到 /v1/chat/completions，取 choices[0].message.content', async (t) => {
  const server = await startMockServer((_req, res) => {
    replyContent(res, '确实有点东西，代码我也看了，是开源的')
  })
  t.after(() => server.close())

  const settings = settingsFor(server.baseUrl)
  const result = await rewrite('DeepSeek这期模型评测我觉得挺有东西的，代码开源了吗', settings, noSleep)

  assert.equal(result.ok, true)
  assert.equal(result.text, '确实有点东西，代码我也看了，是开源的')
  assert.equal(result.reason, 'ok')
  assert.equal(result.backend, 'compressed')
  assert.equal(result.attempts, 1)

  assert.equal(server.requests.length, 1)
  const request = server.requests[0]
  assert.equal(request.method, 'POST')
  assert.equal(request.url, '/v1/chat/completions')
  assert.equal(request.body.model, 'mock-model')
  assert.equal(request.body.stream, false)
  // 采样参数：实测 temp 0.9/rp 1.1 仍照抄，提到 1.1/1.2
  assert.equal(request.body.temperature, 1.1)
  assert.equal(request.body.top_p, 0.95)
  assert.equal(request.body.repeat_penalty, 1.2)
  assert.equal(request.body.messages[0].content, DEFAULT_PROMPT)
  assert.match(request.body.messages[1].content, /DeepSeek/)
  // 提示词：短指令式，明确「换说法 / 不重复原句 / 不输出指令」
  assert.match(DEFAULT_PROMPT, /换一种完全不同的说法/)
  assert.match(DEFAULT_PROMPT, /不要重复原句/)
  assert.match(DEFAULT_PROMPT, /不要输出指令或说明/)
})

test('超时：AbortController 生效，reason=timeout 且不重试', async (t) => {
  const server = await startMockServer((_req, res) => {
    setTimeout(() => replyContent(res, '迟到的回复'), 400)
  })
  t.after(() => server.close())

  const settings = settingsFor(server.baseUrl, { timeoutMs: 100, maxRetries: 3 })
  const started = Date.now()
  const result = await rewrite('鲸鱼娘被按在铁盆里', settings, noSleep)
  const elapsed = Date.now() - started

  assert.equal(result.ok, false)
  assert.equal(result.reason, 'timeout')
  assert.equal(result.attempts, 1, '超时不应重试')
  assert.ok(elapsed < 2000, `应在超时后立即返回，实际 ${elapsed}ms`)
})

test('连接拒绝：reason=network（可重试错误也只重试 maxRetries 次）', async (t) => {
  const server = await startMockServer((_req, res) => replyContent(res, 'x'))
  const deadBaseUrl = server.baseUrl
  await server.close()

  const settings = settingsFor(deadBaseUrl, { timeoutMs: 500, maxRetries: 1 })
  const result = await rewrite('鲸鱼娘', settings, noSleep)

  assert.equal(result.ok, false)
  assert.equal(result.reason, 'network')
  assert.equal(result.attempts, 2)
})

test('空输出：reason=empty', async (t) => {
  const server = await startMockServer((_req, res) => replyContent(res, '   '))
  t.after(() => server.close())

  const result = await rewrite('鲸鱼娘好可爱', settingsFor(server.baseUrl))
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'empty')
})

test('照抄原文（全等）：reason=copied', async (t) => {
  const source = '鲸鱼娘今天又被按在铁盆里了'
  const server = await startMockServer((_req, res) => replyContent(res, source))
  t.after(() => server.close())

  const result = await rewrite(source, settingsFor(server.baseUrl))
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'copied')
})

test('照抄原文（整段包含）：reason=copied', async (t) => {
  const source = '鲸鱼娘今天又被按在铁盆里了'
  const server = await startMockServer((_req, res) => replyContent(res, `嗯嗯，${source}，确实`))
  t.after(() => server.close())

  const result = await rewrite(source, settingsFor(server.baseUrl))
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'copied')
})

test('输出过长：reason=too_long', async (t) => {
  const server = await startMockServer((_req, res) => replyContent(res, '鱼'.repeat(300)))
  t.after(() => server.close())

  const settings = settingsFor(server.baseUrl, { validation: { maxChars: 100 } })
  const result = await rewrite('鲸鱼娘好可爱', settings)
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'too_long')
})

test('5xx 重试：第一次 500，第二次成功，attempts=2', async (t) => {
  let call = 0
  const server = await startMockServer((_req, res) => {
    call += 1
    if (call === 1) replyError(res, 500, 'boom')
    else replyContent(res, '确实有点东西，代码我也看了，是开源的')
  })
  t.after(() => server.close())

  const settings = settingsFor(server.baseUrl, { maxRetries: 1 })
  const result = await rewrite('DeepSeek 这期讲得不错', settings, noSleep)
  assert.equal(result.ok, true)
  assert.equal(result.attempts, 2)
})

test('4xx 不重试：attempts=1', async (t) => {
  let call = 0
  const server = await startMockServer((_req, res) => {
    call += 1
    replyError(res, 400, 'bad request')
  })
  t.after(() => server.close())

  const settings = settingsFor(server.baseUrl, { maxRetries: 2 })
  const result = await rewrite('DeepSeek', settings, noSleep)
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'http_error')
  assert.equal(result.attempts, 1)
  assert.equal(call, 1)
})

test('响应不是 JSON：reason=bad_response', async (t) => {
  const server = await startMockServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('not json at all')
  })
  t.after(() => server.close())

  const result = await rewrite('鲸鱼娘', settingsFor(server.baseUrl))
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'bad_response')
})

test('响应缺 content：reason=bad_response', async (t) => {
  const server = await startMockServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ choices: [] }))
  })
  t.after(() => server.close())

  const result = await rewrite('鲸鱼娘', settingsFor(server.baseUrl))
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'bad_response')
})

test('backend 非法：不发出请求，reason=backend_invalid', async () => {
  const settings = normalizeSettings({ rewriter: { enabled: true, backend: 'both' } }).settings
  const result = await rewrite('鲸鱼娘', settings)
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'backend_invalid')
  assert.match(result.error, /必须是 compressed/)
})

test('URL 非法（绕过配置校验直连）：reason=network 而不是抛异常', async () => {
  const { requestChatCompletion } = await import('../lib/rewriter.js')
  const result = await requestChatCompletion({
    baseUrl: 'http://[::bad',
    apiKey: '',
    model: 'm',
    prompt: DEFAULT_PROMPT,
    source: '鲸鱼娘',
    timeoutMs: 500,
  })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'network')
})

test('validateOutput / copyRatio：阈值可配，相对长度按原文比例', () => {
  assert.equal(copyRatio('鲸鱼娘今天又被按在铁盆里了', '鲸鱼娘今天又被按在铁盆里了'), 1)
  assert.equal(copyRatio('鲸鱼娘今天又被按在铁盆里了', '确实有点东西，代码放出来了'), 0)
  assert.equal(normalizeForCopy(' 鲸鱼娘，今天！ '), '鲸鱼娘今天')

  // 重合阈值调低后，部分照抄也会被判 copied
  const source = '这个模型确实有点东西代码也放出来了'
  const partial = '这个模型确实有点东西，代码放出来了'
  const strict = validateOutput(source, partial, { ngram: 4, maxCopyRatio: 0.5, minChars: 1, maxChars: 500 })
  assert.equal(strict.ok, false)
  assert.equal(strict.reason, 'copied')

  const loose = validateOutput(source, partial, { ngram: 4, maxCopyRatio: 1, minChars: 1, maxChars: 500 })
  assert.equal(loose.ok, true)

  assert.equal(validateOutput('鲸鱼娘', '', {}).reason, 'empty')
  assert.equal(validateOutput('鲸鱼娘', '鱼', { minChars: 5, maxChars: 100 }).reason, 'too_short')

  // 相对原文长度：< 0.5 倍 → too_short；> 1.6 倍 → too_long（SKILL 5.4）
  const longSource = '鲸鱼娘今天又被按在铁盆里了真的好可怜'
  assert.equal(validateOutput(longSource, '可怜', {}).reason, 'too_short')
  assert.equal(validateOutput('鲸鱼娘好可爱', '好'.repeat(100), {}).reason, 'too_long')
  // 恰好 0.5 倍不判短（原文 6 字，输出 3 字）
  assert.equal(validateOutput('鲸鱼娘好可爱', '好可爱', { minRatio: 0.5 }).ok, true)
})

test('looksLikeInstruction：指令词命中，正常改写不命中', () => {
  assert.equal(looksLikeInstruction('将下文中句子进行改写：鲸鱼娘今天…'), true)
  assert.equal(looksLikeInstruction('不要重复原句'), true)
  assert.equal(looksLikeInstruction('这个说法我同意'), true) // 父鱼要求把「说法」也算指令词
  assert.equal(looksLikeInstruction('鲸鱼娘今天又被按在铁盆里了'), false)
  assert.equal(looksLikeInstruction('确实有点东西，代码也放出来了'), false)
})

test('指令废话：输出复述提示词 → 判 invalid（内部 empty，gate 映射 invalid_output）', async (t) => {
  const server = await startMockServer((_req, res) => {
    replyContent(res, '将下文中句子进行改写：铁盆里的鲸鱼娘')
  })
  t.after(() => server.close())

  const result = await rewrite('鲸鱼娘今天又被按在铁盆里了', settingsFor(server.baseUrl), noSleep)
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'empty')
  assert.match(result.error, /指令/)
})

test('正常改写（无指令词、不走样）仍放行', async (t) => {
  const server = await startMockServer((_req, res) => {
    replyContent(res, '鲸鱼娘被压到铁盆中去的那一天已经到来')
  })
  t.after(() => server.close())

  const result = await rewrite('鲸鱼娘今天又被按在铁盆里了', settingsFor(server.baseUrl), noSleep)
  assert.equal(result.ok, true)
  assert.equal(result.text, '鲸鱼娘被压到铁盆中去的那一天已经到来')
})

test('stripThinkingTags：剥掉闭合的 think 块（可多个），未闭合判失败', () => {
  assert.equal(stripThinkingTags('<think>\n\n</think>\n\n正文').text.trim(), '正文')
  assert.equal(stripThinkingTags('<think>a</think><think>b</think>正文').text, '正文')
  assert.equal(stripThinkingTags('正文').text, '正文')

  const unclosed = stripThinkingTags('<think>只有开头没有闭合')
  assert.equal(unclosed.ok, false)
  const strayClose = stripThinkingTags('正文</think>')
  assert.equal(strayClose.ok, false)
})

test('思考标签清洗：闭合的 <think> 前缀被剥离，只留改写后正文', async (t) => {
  const server = await startMockServer((_req, res) => {
    replyContent(res, '<think>\n\n</think>\n\n确实有点东西，代码也放出来了')
  })
  t.after(() => server.close())

  const result = await rewrite('原文够长的评论内容', settingsFor(server.baseUrl), noSleep)
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.text, '确实有点东西，代码也放出来了')
  assert.equal(result.text.includes('think'), false)
})

test('思考标签未闭合：fail-closed，不把半截标签当正文', async (t) => {
  const server = await startMockServer((_req, res) => {
    replyContent(res, '<think>思考了很久但没闭合')
  })
  t.after(() => server.close())

  const result = await rewrite('原文够长的评论内容', settingsFor(server.baseUrl), noSleep)
  assert.equal(result.ok, false)
  // 内部 reason=empty（取不出可发正文），gate 层映射为 rewriter_invalid_output
  assert.equal(result.reason, 'empty')
  assert.equal(result.text, undefined)
})

test('content 为空、reasoning_content 非空：不拿思考过程当正文', async (t) => {
  const server = await startMockServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      choices: [{ index: 0, message: { role: 'assistant', content: '', reasoning_content: '这是模型的思考过程' } }],
    }))
  })
  t.after(() => server.close())

  const result = await rewrite('原文够长的评论内容', settingsFor(server.baseUrl), noSleep)
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'empty')
  assert.equal(result.text, undefined)
})
