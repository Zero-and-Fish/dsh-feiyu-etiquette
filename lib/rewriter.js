/**
 * rewriter.js — OpenAI 兼容改写客户端（零依赖，只用 node:http / node:https）。
 *
 * 请求：POST `{baseUrl}/v1/chat/completions`
 *   { model, messages, temperature, max_tokens, stream: false }
 * 响应：兼容 `choices[0].message.content` 与 `choices[0].text`。
 *
 * 三道闸，缺一不可：
 *   1) 超时：AbortController + setTimeout，单次请求 timeoutMs；
 *   2) 重试：仅对连接失败 / 429 / 5xx 重试 maxRetries 次（超时不重试，避免 await 翻倍）；
 *   3) 输出校验：非空 / 长度范围 / 照抄检测（n-gram 覆盖率 + 归一化全等 + 整段包含）。
 *
 * 失败一律返回 `{ ok:false, reason }`，由 gate 映射成理由码并 block（fail-closed）。
 */

import http from 'node:http'
import https from 'node:https'

import { resolveBackend } from './settings.js'

/** 单次响应体上限，防止模型服务抽风吐 GB 级内容撑爆内存。 */
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024

/**
 * 内置默认提示词（设置里 rewriter.validation.prompt 非空时整体替换）。
 * 短指令式：实测长提示词（分点列表）会带偏 qwen3 系模型——它会把指令本身复述出来，
 * 或干脆照抄原句。一句话把「换说法 + 只输出正文」说清最稳。
 */
export const DEFAULT_PROMPT =
  '先理解这句话的意思，换一种完全不同的说法说出来。只输出改写后的句子：不要解释，不要重复原句，不要输出指令或说明。'

/**
 * 改写入口。
 *
 * @param {string|{ text: string }} input 待改写评论正文
 * @param {object} settings 归一化后的设置
 * @param {{ fetchImpl?: Function, sleep?: Function, now?: Function }} [deps] 测试注入点
 * @returns {Promise<{
 *   ok: boolean, reason: string, text?: string, status?: number,
 *   attempts: number, latencyMs: number, backend: string|null, error?: string
 * }>}
 */
export async function rewrite(input, settings, deps = {}) {
  const source = typeof input === 'string' ? input : String(input?.text ?? '')
  const startedAt = (deps.now ?? Date.now)()
  const target = resolveBackend(settings)
  const base = {
    ok: false,
    reason: 'backend_invalid',
    attempts: 0,
    latencyMs: 0,
    backend: target.name ?? null,
  }

  if (target.error) {
    return { ...base, latencyMs: (deps.now ?? Date.now)() - startedAt, error: target.error }
  }

  const rewriter = settings?.rewriter ?? {}
  const maxRetries = clampInt(rewriter.maxRetries, 0, 5, 1)
  const timeoutMs = clampInt(rewriter.timeoutMs, 100, 600000, 30000)
  const validation = {
    minChars: clampInt(rewriter.validation?.minChars, 0, 100000, 1),
    maxChars: clampInt(rewriter.validation?.maxChars, 1, 100000, 2000),
    minRatio: clampNumber(rewriter.validation?.minRatio, 0, 10, 0.5),
    maxRatio: clampNumber(rewriter.validation?.maxRatio, 0, 10, 1.6),
    ngram: clampInt(rewriter.validation?.ngram, 2, 12, 4),
    maxCopyRatio: clampNumber(rewriter.validation?.maxCopyRatio, 0, 1, 0.8),
  }
  const prompt = typeof rewriter.validation?.prompt === 'string' && rewriter.validation.prompt.trim()
    ? rewriter.validation.prompt
    : DEFAULT_PROMPT

  // 总预算：timeoutMs 覆盖「重试 + 退避」全程（SKILL 5.4「含重试在内」）。
  const clock = deps.now ?? Date.now
  const deadline = startedAt + timeoutMs
  let last = null
  let attempts = 0

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (attempt > 0) await (deps.sleep ?? sleep)(100 * attempt)

    const remaining = deadline - clock()
    if (remaining <= 0) {
      return {
        ok: false,
        reason: 'timeout',
        attempts,
        latencyMs: clock() - startedAt,
        backend: target.name,
        error: `总耗时超过 ${timeoutMs}ms 预算`,
      }
    }
    attempts += 1

    const response = await (deps.fetchImpl ?? requestChatCompletion)({
      baseUrl: target.baseUrl,
      apiKey: target.apiKey,
      model: target.model,
      prompt,
      source,
      timeoutMs: remaining,
    })

    last = response
    if (response.ok) {
      const checked = validateOutput(source, response.text, validation)
      if (checked.ok) {
        return {
          ok: true,
          reason: 'ok',
          text: checked.text,
          status: response.status,
          attempts,
          latencyMs: clock() - startedAt,
          backend: target.name,
        }
      }
      // 输出不合格属于确定性失败，重试意义不大，直接返回。
      return {
        ok: false,
        reason: checked.reason,
        status: response.status,
        attempts,
        latencyMs: clock() - startedAt,
        backend: target.name,
        error: checked.detail,
      }
    }

    if (!isRetriable(response)) break
  }

  const final = last ?? { ok: false, reason: 'network', status: undefined, error: '未发出请求' }
  return {
    ok: false,
    reason: final.reason,
    status: final.status,
    attempts,
    latencyMs: clock() - startedAt,
    backend: target.name,
    error: final.error,
  }
}

/**
 * 剥离模型输出里的思考标签（Qwen3 系 llama-server 即使 `--reasoning off` 也可能
 * 返回 `<think>\n\n</think>\n\n正文`）。
 *
 * 返回 `{ ok, text }`：
 *   ok=true  → 闭合标签已剥掉（可多个）；
 *   ok=false → 仍有 `<think>` / `</think>` 残留（未闭合），调用方必须 fail-closed。
 */
export function stripThinkingTags(output) {
  const raw = typeof output === 'string' ? output : ''
  const stripped = raw.replace(/<think>[\s\S]*?<\/think>/g, '')
  // 剥完仍见标签 = 未闭合；不能把半截标签发出去。
  if (/<\/?think>/i.test(stripped)) return { ok: false, text: stripped }
  return { ok: true, text: stripped }
}

/**
 * 指令/说明类词：模型复述提示词时会出现，正常评论里罕见。
 * 命中即视为「输出不是评论正文」——fail-closed，别让指令废话进评论区。
 */
const INSTRUCTION_MARKERS = [
  '改写', '原句', '换一种', '说法', '输入', '输出', '复述', '指令', '下文中', '重新表述',
]

/** 输出里是否夹带指令/说明（而不是评论正文）。 */
export function looksLikeInstruction(text) {
  const value = String(text ?? '')
  return INSTRUCTION_MARKERS.some((marker) => value.includes(marker))
}

/** 输出校验：剥思考标签 → 非空 → 绝对长度 → 相对原文长度（SKILL 5.4）→ 指令废话 → 照抄。 */
export function validateOutput(source, output, rule = {}) {
  const minChars = clampInt(rule.minChars, 0, 100000, 1)
  const maxChars = clampInt(rule.maxChars, 1, 100000, 2000)
  const minRatio = clampNumber(rule.minRatio, 0, 10, 0.5)
  const maxRatio = clampNumber(rule.maxRatio, 0, 10, 1.6)
  const ngram = clampInt(rule.ngram, 2, 12, 4)
  const maxCopyRatio = clampNumber(rule.maxCopyRatio, 0, 1, 0.8)

  const cleaned = stripThinkingTags(output)
  if (!cleaned.ok) {
    // 内部 reason 用 empty（= 取不出可发正文），gate 会映射成 rewriter_invalid_output。
    return {
      ok: false,
      reason: 'empty',
      detail: '输出残留未闭合的 <think> 标签（思考过程不是正文）',
    }
  }

  const text = cleaned.text.trim()
  if (!text) return { ok: false, reason: 'empty', detail: '改写器返回空正文' }

  const length = [...text].length
  if (length < minChars) return { ok: false, reason: 'too_short', detail: `输出 ${length} 字，低于下限 ${minChars}` }
  if (length > maxChars) return { ok: false, reason: 'too_long', detail: `输出 ${length} 字，超过上限 ${maxChars}` }

  // 相对原文长度：改写不该把一句话压成半个词，也不该膨胀成小作文。
  const sourceLength = [...String(source ?? '').trim()].length
  if (sourceLength > 0) {
    if (length < sourceLength * minRatio) {
      return {
        ok: false,
        reason: 'too_short',
        detail: `输出 ${length} 字 < 原文 ${sourceLength} × ${minRatio}`,
      }
    }
    if (length > sourceLength * maxRatio) {
      return {
        ok: false,
        reason: 'too_long',
        detail: `输出 ${length} 字 > 原文 ${sourceLength} × ${maxRatio}`,
      }
    }
  }

  // 指令废话：模型把「改写/原句/换一种说法」这类指令复述进正文，不能发。
  // 内部 reason 用 empty（= 取不出可发正文），gate 会映射成 rewriter_invalid_output。
  if (looksLikeInstruction(text)) {
    return { ok: false, reason: 'empty', detail: '输出夹带指令/说明，不是评论正文' }
  }

  const ratio = copyRatio(source, text, ngram)
  if (ratio >= maxCopyRatio) {
    return {
      ok: false,
      reason: 'copied',
      detail: `与原文 n-gram 重合率 ${ratio.toFixed(3)} ≥ 阈值 ${maxCopyRatio}（疑似照抄）`,
    }
  }

  return { ok: true, text }
}

/**
 * 照抄程度：0..1。算法：
 *   1) 归一化（去空白/标点、小写）后全等 → 1；
 *   2) 原文长度 ≥ 8 且被输出整段包含 → 1；
 *   3) 原文的 n-gram 中有多少出现在输出里 → 覆盖率。
 */
export function copyRatio(source, output, ngram = 4) {
  const a = normalizeForCopy(source)
  const b = normalizeForCopy(output)
  if (!a || !b) return 0
  if (a === b) return 1
  if (a.length >= 8 && b.includes(a)) return 1

  const size = Math.min(Math.max(2, ngram), a.length)
  if (a.length < 2) return a === b ? 1 : 0
  const gramsA = ngrams(a, size)
  const gramsB = new Set(ngrams(b, size))
  if (!gramsA.size) return 0

  let hit = 0
  for (const gram of gramsA) if (gramsB.has(gram)) hit += 1
  return hit / gramsA.size
}

/** 只保留字母/数字/汉字，去掉空白与全部标点，转小写。 */
export function normalizeForCopy(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
}

function ngrams(text, size) {
  const chars = [...text]
  const grams = new Set()
  for (let i = 0; i + size <= chars.length; i += 1) {
    grams.add(chars.slice(i, i + size).join(''))
  }
  return grams
}

function isRetriable(response) {
  if (response.reason === 'network') return true
  if (response.reason === 'http_error') {
    const status = Number(response.status)
    return status === 429 || (status >= 500 && status <= 599)
  }
  return false
}

/**
 * 最底层的一次 POST。返回 `{ ok, reason, text?, status?, error? }`。
 * 单独导出便于单测（也可通过 rewrite 的 deps.fetchImpl 注入假实现）。
 */
export function requestChatCompletion({ baseUrl, apiKey, model, prompt, source, timeoutMs }) {
  return new Promise((resolve) => {
    let settled = false
    // 注意：timer 必须在 finish 之前声明——URL 非法分支会在 setTimeout 之前调用 finish。
    let timer = null
    const finish = (value) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(value)
    }

    let url
    try {
      url = new URL(`${baseUrl}/v1/chat/completions`)
    } catch (error) {
      finish({ ok: false, reason: 'network', error: `URL 非法：${error?.message ?? error}` })
      return
    }

    const body = JSON.stringify({
      model,
      messages: [
        { role: 'system', content: prompt },
        { role: 'user', content: source },
      ],
      // 采样：实测 temp 0.9 / rp 1.1 仍会一字不差复述，提到 1.1 / 1.2 才改得动。
      // repeat_penalty 是 llama.cpp 的扩展字段（OpenAI 兼容层认，其他网关会忽略）。
      temperature: 1.1,
      top_p: 0.95,
      repeat_penalty: 1.2,
      max_tokens: Math.min(2048, Math.max(256, [...source].length * 2)),
      stream: false,
    })

    const headers = {
      'content-type': 'application/json; charset=utf-8',
      accept: 'application/json',
      'content-length': Buffer.byteLength(body),
    }
    if (apiKey) headers.authorization = `Bearer ${apiKey}`

    const transport = url.protocol === 'https:' ? https : http
    const controller = new AbortController()
    let timedOut = false
    timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)

    const req = transport.request(
      url,
      { method: 'POST', headers, signal: controller.signal },
      (res) => {
        const chunks = []
        let bytes = 0
        res.on('data', (chunk) => {
          bytes += chunk.length
          if (bytes > MAX_RESPONSE_BYTES) {
            controller.abort()
            finish({ ok: false, reason: 'http_error', status: res.statusCode, error: '响应体超过上限' })
            return
          }
          chunks.push(chunk)
        })
        res.on('end', () => {
          const status = res.statusCode ?? 0
          const raw = Buffer.concat(chunks).toString('utf8')
          if (status < 200 || status >= 300) {
            finish({ ok: false, reason: 'http_error', status, error: raw.slice(0, 500) })
            return
          }
          let parsed
          try {
            parsed = JSON.parse(raw)
          } catch (error) {
            finish({ ok: false, reason: 'bad_response', status, error: `响应不是 JSON：${error?.message ?? error}` })
            return
          }
          const text = extractContent(parsed)
          if (typeof text !== 'string') {
            finish({ ok: false, reason: 'bad_response', status, error: '响应里没有 choices[0].message.content' })
            return
          }
          finish({ ok: true, reason: 'ok', text, status })
        })
        res.on('error', (error) => {
          finish({ ok: false, reason: 'network', status: res.statusCode, error: String(error?.message ?? error) })
        })
      },
    )

    req.on('error', (error) => {
      if (timedOut) {
        finish({ ok: false, reason: 'timeout', error: `请求超过 ${timeoutMs}ms 未完成` })
        return
      }
      finish({ ok: false, reason: 'network', error: String(error?.message ?? error) })
    })

    req.write(body)
    req.end()
  })
}

function extractContent(parsed) {
  const choice = parsed?.choices?.[0]
  if (!choice) return undefined
  if (typeof choice.message?.content === 'string') return choice.message.content
  if (Array.isArray(choice.message?.content)) {
    // 少数网关返回 content 数组（[{type:'text', text:'...'}]）
    const parts = choice.message.content
      .map((part) => (typeof part === 'string' ? part : part?.text))
      .filter((part) => typeof part === 'string')
    if (parts.length) return parts.join('')
    // content 是空数组：同样没有正文，走 empty
    return ''
  }
  if (typeof choice.text === 'string') return choice.text
  // 思考过程不是改写结果：只有 reasoning_content 时按「正文为空」处理，
  // 绝不拿它顶替正文（后续 validateOutput 判 empty → invalid_output）。
  if (typeof choice.message?.reasoning_content === 'string') return ''
  return undefined
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function clampInt(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

function clampNumber(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}
