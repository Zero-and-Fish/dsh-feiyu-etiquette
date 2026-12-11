/**
 * gate.js — 主状态机（两次判断，2026-12-11 零点定稿的处置矩阵）。
 *
 * 第一判：视频两类（lib/video.js，只看 context 的标题/简介，纯规则、不调模型）
 * 第二判：评论三档（lib/classify.js，技术 / 二创 / 无关）
 *
 * 处置矩阵：
 *   视频相关 + video.relevantPolicy="allow"（默认）
 *     技术 → pass(strong_tech_pass)
 *     二创 → 改写器：成功 rewrite(fanwork_rewritten)；未开/失败/超时/空/照抄 → block
 *     无关 → block(unrelated_default_block)
 *   视频相关 + relevantPolicy="block"
 *     全部 → block(relevant_video_block)，不分类、不调改写器
 *   视频无关 + video.unrelatedPolicy="block"（默认）
 *     全部 → block(unrelated_video_block)，不分类、不调改写器（省 token）
 *   视频无关 + unrelatedPolicy="allow"
 *     仍跑评论分类：
 *       技术 → block(unrelated_video_tech_block)
 *       二创 → block(unrelated_video_fanwork_block)
 *       无关 → 强制改写：成功 rewrite(unrelated_video_rewritten)；未开/失败 → block
 *
 * 二创定义 = 关于肥鱼 + 无关技术（技术词优先，由 classify 的 order 保证），不加拟人口吻。
 * context 缺失 → 第一判视为无关（缺信息 = 不可信 = 闭嘴）。
 *
 * 审计：每次判定往 `<DSH_HOME>/feiyu-etiquette/audit.jsonl` 追一行 JSON，
 * 含 videoCategory；默认不写评论正文。审计写失败不影响判定。
 */

import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

import { classify } from './classify.js'
import { classifyVideo } from './video.js'
import { rewrite as defaultRewrite } from './rewriter.js'
import { auditPath } from './settings.js'

/** 理由码（与任务清单第四节对齐；SKILL.md 里引用的就是这套字符串）。 */
export const REASONS = Object.freeze({
  STRONG_TECH_PASS: 'strong_tech_pass',
  UNRELATED_DEFAULT_BLOCK: 'unrelated_default_block',
  RELEVANT_VIDEO_BLOCK: 'relevant_video_block',
  UNRELATED_VIDEO_BLOCK: 'unrelated_video_block',
  UNRELATED_VIDEO_TECH_BLOCK: 'unrelated_video_tech_block',
  UNRELATED_VIDEO_FANWORK_BLOCK: 'unrelated_video_fanwork_block',
  UNRELATED_VIDEO_REWRITTEN: 'unrelated_video_rewritten',
  REWRITER_DISABLED: 'rewriter_disabled',
  REWRITER_TIMEOUT: 'rewriter_timeout',
  REWRITER_INVALID_OUTPUT: 'rewriter_invalid_output',
  REWRITER_ERROR: 'rewriter_error',
  FANWORK_REWRITTEN: 'fanwork_rewritten',
  INTERNAL_ERROR: 'internal_error',
})

/** 结果附带的处置建议（省调用方的 token：不用自己推该不该发）。 */
const ADVICE = Object.freeze({
  [REASONS.STRONG_TECH_PASS]: '技术评论可以直接写。',
  [REASONS.UNRELATED_DEFAULT_BLOCK]: '评论与视频无关：不要写。',
  [REASONS.UNRELATED_VIDEO_BLOCK]: '视频与肥鱼无关：一律不写评论，不要调用工具尝试绕过。',
  [REASONS.RELEVANT_VIDEO_BLOCK]: '当前策略要求相关视频也不写评论：不要写。',
  [REASONS.UNRELATED_VIDEO_TECH_BLOCK]: '视频无关：技术评论也不要写。',
  [REASONS.UNRELATED_VIDEO_FANWORK_BLOCK]: '视频无关：二创评论也不要写。',
  [REASONS.REWRITER_DISABLED]: '改写器未开启：二创不要发原文，也不要自行改写绕过。',
  [REASONS.REWRITER_TIMEOUT]: '小模型改写超时：这条不要发。',
  [REASONS.REWRITER_INVALID_OUTPUT]: '小模型输出不合格：这条不要发。',
  [REASONS.REWRITER_ERROR]: '小模型服务不可用：这条不要发。',
  [REASONS.FANWORK_REWRITTEN]: '只发 rewritten 字段里的正文。',
  [REASONS.UNRELATED_VIDEO_REWRITTEN]: '只发 rewritten 字段里的正文。',
  [REASONS.INTERNAL_ERROR]: '判定异常：这条不要发。',
})

/**
 * rewriter.enabled 时确保小模型服务就绪（按需启动）。
 * 没注入 service（纯库/测试）时返回 ok，保持原有改写路径。
 */
async function ensureRewriterService(settings, deps) {
  const rewriter = settings?.rewriter ?? {}
  if (rewriter.enabled !== true) return { ok: true }

  const service = deps.service
  if (!service || typeof service.ensureRunning !== 'function') return { ok: true }

  const autoStart = settings?.service?.autoStart !== false
  if (!autoStart) {
    const status = await service.status()
    if (status.state === 'ready') return { ok: true }
    return {
      ok: false,
      reason: REASONS.REWRITER_ERROR,
      error: '改写器服务未运行（service.autoStart=false，请先在设置页启动）',
      serviceStartMs: 0,
    }
  }

  const timeoutMs = Number(settings?.service?.startupTimeoutMs) || undefined
  const started = await service.ensureRunning({ timeoutMs })
  if (started.ok) {
    return { ok: true, serviceStartMs: started.alreadyRunning ? 0 : (started.elapsedMs || 0) }
  }
  return {
    ok: false,
    reason: started.reason === 'timeout' ? REASONS.REWRITER_TIMEOUT : REASONS.REWRITER_ERROR,
    error: started.error || '小模型服务启动失败',
    serviceStartMs: 0,
  }
}

/** 改写器失败 reason → 对外理由码（对齐 SKILL.md 5.4）。 */
const REWRITE_REASON_MAP = Object.freeze({
  timeout: REASONS.REWRITER_TIMEOUT,
  empty: REASONS.REWRITER_INVALID_OUTPUT,
  too_short: REASONS.REWRITER_INVALID_OUTPUT,
  too_long: REASONS.REWRITER_INVALID_OUTPUT,
  copied: REASONS.REWRITER_INVALID_OUTPUT,
  // SKILL 5.4：响应不是合法 JSON 归「连接失败」→ rewriter_error（不是 invalid_output）。
  bad_response: REASONS.REWRITER_ERROR,
  network: REASONS.REWRITER_ERROR,
  http_error: REASONS.REWRITER_ERROR,
  backend_invalid: REASONS.REWRITER_ERROR,
})

/**
 * @param {string|{ text: string, source?: string }} input
 * @param {object} settings 归一化后的设置
 * @param {{
 *   rewrite?: Function,
 *   appendAudit?: Function,
 *   audit?: boolean,
 *   auditPath?: string,
 *   now?: () => number,
 * }} [deps]
 */
export async function decide(input, settings, deps = {}) {
  const startedAt = (deps.now ?? Date.now)()
  const normalized = normalizeInput(input)
  const text = normalized.text
  const now = deps.now ?? Date.now

  let result
  try {
    result = await decideInner(text, normalized.source, normalized.context, settings, deps)
  } catch (error) {
    // 兜底：任何没预料到的异常都闭嘴，绝不默认放行。
    result = {
      action: 'block',
      category: 'unrelated',
      videoCategory: 'unrelated',
      reason: REASONS.INTERNAL_ERROR,
      bucket: null,
      matched: null,
      classifyReason: 'error',
      error: String(error?.message ?? error),
    }
  }

  const decision = {
    action: result.action,
    category: result.category,
    videoCategory: result.videoCategory,
    videoMatched: result.videoMatched ?? null,
    reason: result.reason,
    bucket: result.bucket,
    matched: result.matched,
    classifyReason: result.classifyReason,
    advice: ADVICE[result.reason] ?? '',
    ...(result.rewritten !== undefined ? { rewritten: result.rewritten } : {}),
    ...(result.backend !== undefined ? { backend: result.backend } : {}),
    ...(result.attempts !== undefined ? { attempts: result.attempts } : {}),
    ...(result.serviceStartMs !== undefined ? { serviceStartMs: result.serviceStartMs } : {}),
    ...(result.error !== undefined ? { error: result.error } : {}),
    latencyMs: now() - startedAt,
  }

  // 审计：失败不抛，记录在 auditWritten 里。
  const audit = recordDecision(decision, {
    text,
    source: normalized.source,
    context: normalized.context,
    settings,
    deps,
    now,
  })
  decision.auditWritten = audit.ok
  if (!audit.ok && audit.error) decision.auditError = audit.error

  return decision
}

async function decideInner(text, source, context, settings, deps) {
  // ── 第一判：视频两类（纯规则，不调模型）──
  const video = classifyVideo(context, settings)
  const videoCategory = video.category
  const videoBase = {
    videoCategory,
    videoMatched: video.matched,
    videoReason: video.reason,
  }

  const relevantPolicy = settings?.video?.relevantPolicy === 'block' ? 'block' : 'allow'
  const unrelatedPolicy = settings?.video?.unrelatedPolicy === 'allow' ? 'allow' : 'block'

  // ── 视频相关 ──
  if (videoCategory === 'relevant') {
    // relevantPolicy=block：全部闭嘴，不分类、不调模型。
    if (relevantPolicy === 'block') {
      return {
        ...videoBase,
        category: 'unrelated',
        action: 'block',
        reason: REASONS.RELEVANT_VIDEO_BLOCK,
        bucket: null,
        matched: null,
        classifyReason: 'video:relevant',
      }
    }
    return decideByCommentTier(text, source, settings, deps, videoBase)
  }

  // ── 视频无关 + unrelatedPolicy=block（默认）：全部闭嘴，不分类、不调模型 ──
  if (unrelatedPolicy === 'block') {
    return {
      ...videoBase,
      category: 'unrelated',
      action: 'block',
      reason: REASONS.UNRELATED_VIDEO_BLOCK,
      bucket: null,
      matched: null,
      classifyReason: 'video:unrelated',
    }
  }

  // ── 视频无关 + unrelatedPolicy=allow：仍跑评论分类 ──
  // 技术/二创在无关视频下一律 block；只有「无关评论」必须过改写器才准发。
  const classified = classify(text, settings)
  const base = {
    ...videoBase,
    category: classified.category,
    bucket: classified.bucket,
    matched: classified.matched,
    classifyReason: classified.reason,
  }

  if (classified.category === 'strong-tech') {
    return { ...base, action: 'block', reason: REASONS.UNRELATED_VIDEO_TECH_BLOCK }
  }
  if (classified.category === 'fanwork') {
    return { ...base, action: 'block', reason: REASONS.UNRELATED_VIDEO_FANWORK_BLOCK }
  }

  // 无关评论：强制改写（未开/失败一律 block）。
  const rewriter = settings?.rewriter ?? {}
  if (rewriter.enabled !== true) {
    return { ...base, action: 'block', reason: REASONS.REWRITER_DISABLED }
  }
  return runRewriter(text, source, settings, deps, {
    ...base,
    reason: REASONS.UNRELATED_VIDEO_REWRITTEN,
  })
}

/** 相关视频 + relevantPolicy=allow：评论三档。 */
async function decideByCommentTier(text, source, settings, deps, videoBase) {
  const classified = classify(text, settings)
  const base = {
    ...videoBase,
    category: classified.category,
    bucket: classified.bucket,
    matched: classified.matched,
    classifyReason: classified.reason,
  }

  // 1) 不相关：默认闭嘴（不论改写器开没开）。
  if (classified.category === 'unrelated') {
    return { ...base, action: 'block', reason: REASONS.UNRELATED_DEFAULT_BLOCK }
  }

  // 2) 强相关技术：放行原文，不套鱼八股。
  if (classified.category === 'strong-tech') {
    return { ...base, action: 'pass', reason: REASONS.STRONG_TECH_PASS }
  }

  // 3) 肥鱼二创：必须改写。
  const rewriter = settings?.rewriter ?? {}
  if (rewriter.enabled !== true) {
    return { ...base, action: 'block', reason: REASONS.REWRITER_DISABLED }
  }

  return runRewriter(text, source, settings, deps, {
    ...base,
    reason: REASONS.FANWORK_REWRITTEN,
  })
}

/** 调改写器并把结果翻译成 rewrite / block（fanwork 分支与「无关视频 + 无关评论」分支共用）。 */
async function runRewriter(text, source, settings, deps, base) {
  // 按需启动小模型：未运行则 spawn 并等待就绪；启动失败/超时 → fail-closed。
  const started = await ensureRewriterService(settings, deps)
  if (!started.ok) {
    return {
      ...base,
      action: 'block',
      reason: started.reason,
      error: started.error,
      serviceStartMs: started.serviceStartMs,
    }
  }

  const rewrite = typeof deps.rewrite === 'function' ? deps.rewrite : defaultRewrite
  const rewritten = await rewrite({ text, source }, settings)

  // 改写完成（不论成败）后按 service.idleStopAfterMs 停服务；fire-and-forget，不拖慢判定。
  const service = deps.service
  if (service && typeof service.noteRewrite === 'function') {
    try {
      Promise.resolve(service.noteRewrite()).catch(() => {})
    } catch {
      /* 停服务失败不影响判定结果 */
    }
  }

  if (rewritten?.ok) {
    return {
      ...base,
      action: 'rewrite',
      rewritten: rewritten.text,
      backend: rewritten.backend,
      attempts: rewritten.attempts,
      serviceStartMs: started.serviceStartMs,
    }
  }

  return {
    ...base,
    action: 'block',
    reason: REWRITE_REASON_MAP[rewritten?.reason] ?? REASONS.REWRITER_ERROR,
    backend: rewritten?.backend,
    attempts: rewritten?.attempts,
    error: rewritten?.error ? String(rewritten.error) : undefined,
    serviceStartMs: started.serviceStartMs,
  }
}

function normalizeInput(input) {
  if (typeof input === 'string') return { text: input, source: '', context: {} }
  const context = input?.context && typeof input?.context === 'object' ? input.context : {}
  // 入参对齐 SKILL.md 第 4 节：comment + context；text/source 为兼容别名。
  const text = input?.comment ?? input?.text ?? ''
  const source = typeof input?.source === 'string'
    ? input.source
    : (typeof context.videoTitle === 'string' ? context.videoTitle : '')
  return { text: String(text), source, context }
}

/** 把评论正文截断到 maxChars 个字（按码点，不劈开代理对）。 */
export function truncateBody(text, maxChars) {
  const value = String(text ?? '')
  const chars = [...value]
  const limit = Number.isFinite(maxChars) ? Math.max(0, Math.trunc(maxChars)) : 200
  if (chars.length <= limit) return { text: value, truncated: false }
  return { text: chars.slice(0, limit).join(''), truncated: true }
}

/** 追加一条审计记录；返回 `{ ok, path?, error? }`。 */
export function appendAudit(record, options = {}) {
  const path = options.auditPath ?? auditPath()
  try {
    mkdirSync(dirname(path), { recursive: true })
    appendFileSync(path, `${JSON.stringify(record)}\n`, 'utf8')
    return { ok: true, path }
  } catch (error) {
    return { ok: false, path, error: String(error?.message ?? error) }
  }
}

/** SKILL 第 7 节的 rewriter 状态枚举：disabled / ok / timeout / error / invalid_output。 */
function rewriterStatus(decision) {
  switch (decision.reason) {
    case REASONS.FANWORK_REWRITTEN:
    case REASONS.UNRELATED_VIDEO_REWRITTEN:
      return 'ok'
    case REASONS.REWRITER_TIMEOUT:
      return 'timeout'
    case REASONS.REWRITER_INVALID_OUTPUT:
      return 'invalid_output'
    case REASONS.REWRITER_ERROR:
      return 'error'
    case REASONS.REWRITER_DISABLED:
    default:
      // 非改写路径（技术放行、各种 block、未开启）时改写器没参与判定。
      return 'disabled'
  }
}

function recordDecision(decision, { text, source, context, settings, deps, now }) {
  if (deps.audit === false) return { ok: true, skipped: true }
  if (settings?.audit?.enabled === false) return { ok: true, skipped: true }

  const maxChars = Number(settings?.audit?.maxBodyChars)
  const body = truncateBody(text, Number.isFinite(maxChars) ? maxChars : 200)
  // 默认不写正文：清单第四节与 SKILL 第 7 节都要求审计不含评论内容。
  const includeText = settings?.audit?.includeText === true
  const target = deps.appendAudit ?? appendAudit
  const record = {
    // SKILL 第 7 节固定六字段
    time: new Date(now()).toISOString(),
    category: decision.category,
    action: decision.action,
    reason: decision.reason,
    rewriter: rewriterStatus(decision),
    latencyMs: decision.latencyMs,
    // 以下为诊断字段（SKILL 1 节要求 isOwnVideo 进审计；其余便于排查）
    videoCategory: decision.videoCategory ?? null,
    videoMatched: decision.videoMatched ?? null,
    bucket: decision.bucket,
    matched: decision.matched,
    backend: decision.backend ?? null,
    attempts: decision.attempts,
    serviceStartMs: decision.serviceStartMs ?? null,
    isOwnVideo: context?.isOwnVideo === true,
    text: includeText ? body.text : undefined,
    textTruncated: includeText ? body.truncated : undefined,
    source: includeText && source ? truncateBody(source, 120).text : undefined,
    // 改写后正文也算正文：includeText=false 时同样不写（SKILL 第 7 节）。
    rewritten: includeText && decision.rewritten !== undefined
      ? truncateBody(decision.rewritten, maxChars || 200).text
      : undefined,
    error: decision.error,
  }
  return target(record, { auditPath: deps.auditPath })
}
