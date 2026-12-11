/**
 * dsh-feiyu-etiquette — 肥鱼社交礼仪（DSH 插件入口）。
 *
 * 注册一个工具 `feiyu_etiquette_decide`：评论发出去之前先问它。
 * 设置从 `<DSH_HOME>/feiyu-etiquette/config.json` 读（不存在用默认值，默认闭嘴）。
 *
 * 装载约定与参考实现一致（dsh-bili-gate / bili-fenshen）：
 *   - 具名导出 `name` / `inject` / `apply`；
 *   - 工具由 `ctx.get('tools').register(def)` 注册，def 必须带 `output: { schema, render }`；
 *   - 返回值必须是无损 JSON。
 */

import { decide } from './lib/gate.js'
import {
  loadSettings,
  saveSettings,
  normalizeSettings,
  mergeSettings,
  settingsPath,
  auditPath,
  dshHome,
} from './lib/settings.js'
import { createService } from './lib/service.js'

export const name = 'dsh-feiyu-etiquette'

/** 依赖 tools 与 webServer 服务；webServer 用于设置页 API（缺它会报 without inject）。 */
export const inject = ['tools', 'webServer']

/** 读一次设置（每次调用重新读文件，改配置不用重启）。导出让其他模块/诊断复用。 */
export function readSettings(options = {}) {
  return loadSettings(options)
}

/** 当前设置文件与审计文件路径，便于诊断与文档对齐。 */
export function paths(env = process.env) {
  return { dshHome: dshHome(env), settings: settingsPath(env), audit: auditPath(env) }
}

/** 设置页 API 前缀。 */
export const API_PREFIX = '/dsh-feiyu-etiquette/api'

function json(res, status, value) {
  const body = JSON.stringify(value)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.setHeader('content-length', Buffer.byteLength(body))
  res.end(body)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > 64 * 1024) {
        reject(new Error('请求体太大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      if (!raw) return resolve({})
      try {
        resolve(JSON.parse(raw))
      } catch {
        reject(new Error('请求不是合法 JSON'))
      }
    })
    req.on('error', reject)
  })
}

/**
 * 设置页 API：settings 读写 + 小模型服务控制。
 * 抽成工厂便于单测（注入 service / 临时设置文件）。
 */
export function createApiHandler(options = {}) {
  const service = options.service
  const env = options.env ?? process.env
  const file = options.file
  const readSettingsFn = options.readSettingsFn ?? loadSettings
  const saveSettingsFn = options.saveSettingsFn ?? saveSettings

  return async function apiHandler(req, res, next) {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (!url.pathname.startsWith(API_PREFIX)) {
      if (typeof next === 'function') return next()
      return json(res, 404, { ok: false, error: 'not found' })
    }
    const route = url.pathname.slice(API_PREFIX.length) || '/'
    if (req.method === 'OPTIONS') {
      res.statusCode = 204
      return res.end()
    }

    try {
      if (req.method === 'GET' && route === '/settings') {
        const loaded = readSettingsFn({ env, file })
        return json(res, 200, {
          ok: true,
          settings: loaded.settings,
          path: loaded.path,
          exists: loaded.exists,
          errors: loaded.errors,
          warnings: loaded.warnings,
        })
      }

      if (req.method === 'POST' && route === '/settings') {
        const body = await readBody(req)
        const current = readSettingsFn({ env, file }).settings
        // body 可以是完整设置，也可以只是 patch；未知键保留。
        const normalized = normalizeSettings(mergeSettings(current, body))
        if (normalized.errors.length) {
          return json(res, 400, {
            ok: false,
            error: normalized.errors.join('；'),
            errors: normalized.errors,
          })
        }
        saveSettingsFn(normalized.settings, { env, file })
        return json(res, 200, { ok: true, settings: normalized.settings, warnings: normalized.warnings })
      }

      if (!service) return json(res, 503, { ok: false, error: '小模型服务控制器不可用' })

      if (req.method === 'GET' && route === '/service/status') {
        const status = await service.status()
        return json(res, 200, { ok: true, ...status })
      }

      if (req.method === 'POST' && route === '/service/start') {
        // 非阻塞：立即返回 starting，进度看 status。
        return json(res, 200, service.startInBackground())
      }

      if (req.method === 'POST' && route === '/service/stop') {
        return json(res, 200, await service.stop())
      }

      return json(res, 404, { ok: false, error: 'not found' })
    } catch (error) {
      return json(res, 500, { ok: false, error: String(error?.message ?? error) })
    }
  }
}

/** 工具输出统一声明（0.2.1 起 output 必填，且渲染要能处理任意 JSON）。 */
const textOutput = {
  schema: { type: 'object', properties: {}, additionalProperties: true },
  render: (_args, value) => [
    {
      type: 'text',
      text: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
    },
  ],
}

/** 确保返回值是可 JSON 化对象（防上游塞进 class/循环引用）。 */
function toPlain(value) {
  try {
    return JSON.parse(JSON.stringify(value ?? null))
  } catch {
    return { action: 'block', reason: 'internal_error', error: '返回值无法 JSON 化' }
  }
}

/** 生成工具定义。抽成函数便于测试。 */
export function buildTool(defaults = {}) {
  return {
    name: 'feiyu_etiquette_decide',
    description: [
      '【先看规则，再动手】在 bili-mode（B 站巡游鱼工作区）下：视频无关一律不写评论（不要调用本工具尝试绕过）；相关视频里，技术类评论可以直接写、二创必须调用本工具改写；无关评论默认不写。',
      '这些规则已前置告知，违背会被拦截（工具会对违规动作返回 block）。',
      '本工具做的事：两判 + 处置矩阵。第一判看视频（context.videoTitle / videoDescription）是否与肥鱼相关；第二判把评论分成技术 / 二创 / 无关三档。',
      '相关视频 + video.relevantPolicy="allow"（默认）→ 技术 pass、二创必须 rewrite（拿 rewritten 才能发）、无关 block。',
      '相关视频 + relevantPolicy="block" → 全部 block(relevant_video_block)。',
      '无关视频 + video.unrelatedPolicy="block"（默认）→ 全部 block(unrelated_video_block)，不分类不调模型。',
      '无关视频 + unrelatedPolicy="allow" → 技术 block(unrelated_video_tech_block)、二创 block(unrelated_video_fanwork_block)、只有无关评论强制改写（成功 rewrite(unrelated_video_rewritten)，失败 block）。',
      '入参 { comment: 待发评论正文, context: { videoTitle, videoDescription, author, isOwnVideo } }（与 SKILL.md 第 4 节一致；text/source 是兼容别名）。',
      'fail-closed：改写器未开启、服务启动失败/超时、超时、连接失败、空输出、照抄原文、长度异常，一律 action=block，',
      '此时**绝对不要**把原文发出去，也不要自行改写绕过。返回 { action: pass|rewrite|block, category, videoCategory, reason, rewritten?, serviceStartMs?, latencyMs }。',
    ].join(''),
    parameters: {
      type: 'object',
      properties: {
        comment: {
          type: 'string',
          description: '待发评论正文（必填）。原样传入，不要先清洗、不要先改写；判定只看它。',
        },
        context: {
          type: 'object',
          description: '上下文：videoTitle / videoDescription / author / isOwnVideo。只用于补全指代并写审计，不参与定档。',
          properties: {
            videoTitle: { type: 'string', description: '视频标题' },
            videoDescription: { type: 'string', description: '视频简介（可选）' },
            author: { type: 'string', description: '视频作者或被回复对象昵称（可选）' },
            isOwnVideo: { type: 'boolean', description: '是否肥鱼自己的视频；不影响判定，只进审计' },
          },
          additionalProperties: true,
        },
        text: {
          type: 'string',
          description: '兼容别名，等价于 comment（二选一，comment 优先）。',
        },
        source: {
          type: 'string',
          description: '兼容别名，等价于 context.videoTitle。',
        },
        includeSettings: {
          type: 'boolean',
          description: '为 true 时在返回值里附带当前设置快照（路径、是否存在、校验错误/警告）。',
        },
      },
      required: ['comment'],
      additionalProperties: false,
    },
    output: textOutput,
    execute: async (args) => {
      const env = defaults.env ?? process.env
      const loaded = readSettings({ env, file: defaults.settingsFile })
      const context = args?.context && typeof args.context === 'object' ? args.context : {}
      const input = {
        comment: String(args?.comment ?? args?.text ?? ''),
        context,
        source: typeof args?.source === 'string' ? args.source : context.videoTitle,
      }

      const decision = await decide(input, loaded.settings, {
        auditPath: defaults.auditFile ?? auditPath(env),
        audit: defaults.audit,
        // 按需启动小模型（rewriter.enabled 时由 gate 调用 ensureRunning）。
        service: defaults.service,
      })

      const payload = { ...decision }
      if (args?.includeSettings === true) {
        payload.settings = {
          path: loaded.path,
          exists: loaded.exists,
          errors: loaded.errors,
          warnings: loaded.warnings,
          effective: {
            video: {
              relevantPolicy: loaded.settings?.video?.relevantPolicy,
              unrelatedPolicy: loaded.settings?.video?.unrelatedPolicy,
              relevantKeywordCount: Array.isArray(loaded.settings?.video?.relevantKeywords)
                ? loaded.settings.video.relevantKeywords.length
                : 0,
            },
            rewriter: {
              enabled: loaded.settings?.rewriter?.enabled === true,
              backend: loaded.settings?.rewriter?.backend,
            },
            classify: {
              order: loaded.settings?.classify?.order,
              default: loaded.settings?.classify?.default,
            },
          },
        }
      }
      return toPlain(payload)
    },
  }
}

/** B 站模式预设 id，与 web/cordis.patch.yml 里 preset-bili 的 config.id 保持一致。 */
export const BILI_PRESET = 'bili-mode'
/** B 站工作区（小写、反斜杠、无尾斜杠，方便前缀比较）。 */
export const BILI_WORKSPACE = 'c:\\users\\18025\\desktop\\b站巡游鱼'
/** 本插件的工具名（restrict 用精确名）。 */
const TOOL_NAME = 'feiyu_etiquette_decide'

const normalizePath = (value) =>
  String(value ?? '')
    .replace(/\//g, '\\')
    .replace(/\\+$/, '')
    .toLowerCase()

/**
 * 会话的工作区路径。
 * DSH 0.2.x 的 Session 类没有 `cwd` 字段，cwd 只在深冻结的会话头里（`session.header.cwd`）；
 * `session.cwd` 是早期写法，留着兼容。
 */
function sessionCwd(session) {
  if (session === undefined || session === null) return ''
  const header = session.header
  if (header !== undefined && header !== null && header.cwd !== undefined) return header.cwd
  return session.cwd ?? ''
}

/**
 * 这个 agent 属于 B 站模式吗？两条判据任一命中即放行：
 *   1. 会话记录的智能体预设 id === 'bili-mode'；
 *   2. 会话工作区（header.cwd / cwd）是 B 站工作区。
 * 非 B 站工作区的会话看不到本工具（组合成工作区隔离）。
 */
export function isBiliMode(ctx, agent) {
  try {
    const presets = ctx.get('agentPresets')
    const session = agent?.session
    if (session !== undefined) {
      const recorded = presets?.presetForSession?.(session)
      if (recorded === BILI_PRESET) return true
    }
  } catch {
    // 预设服务未就绪：退回工作区判断，不因为读不到预设就误伤 B 站会话。
  }
  const cwd = normalizePath(sessionCwd(agent?.session))
  return cwd === BILI_WORKSPACE || cwd.startsWith(`${BILI_WORKSPACE}\\`)
}

export function apply(ctx, config) {
  const logger = ctx?.logger
  const tools = ctx?.get?.('tools') ?? ctx?.tools

  if (!tools || typeof tools.register !== 'function') {
    logger?.warn?.('[dsh-feiyu-etiquette] 未拿到 tools 服务，工具未注册')
    return
  }

  // 设置页的「小模型服务」控制器：getSettings 每次读盘，端口/超时改了即时生效。
  const service = createService({
    getSettings: () => {
      try {
        return loadSettings().settings
      } catch {
        return {}
      }
    },
  })

  const tool = buildTool({ service })

  let dispose
  try {
    dispose = tools.register(tool)
  } catch (error) {
    logger?.error?.(`[dsh-feiyu-etiquette] 注册工具失败：${error?.message ?? error}`)
    return
  }

  // 卸载时注销工具；dispose 不是函数、或宿主没有 effect 契约时都忽略（不影响装载）。
  if (typeof dispose === 'function' && typeof ctx?.effect === 'function') {
    try {
      ctx.effect(() => dispose, 'feiyu-etiquette: feiyu_etiquette_decide')
    } catch {
      /* 忽略 */
    }
  }

  // 启动时打一行状态：设置路径、是否存在、改写器开关与 backend、校验错误。
  try {
    const loaded = readSettings()
    logger?.info?.(
      `[dsh-feiyu-etiquette] 设置 ${loaded.path}（${loaded.exists ? '已加载' : '不存在，用默认值'}）；`
        + `rewriter.enabled=${loaded.settings?.rewriter?.enabled === true}，`
        + `backend=${loaded.settings?.rewriter?.backend}，`
        + `审计=${auditPath()}`
        + (loaded.errors.length ? `；校验错误 ${loaded.errors.length} 条` : ''),
    )
    for (const message of loaded.errors) logger?.warn?.(`[dsh-feiyu-etiquette] 设置错误：${message}`)
  } catch (error) {
    logger?.warn?.(`[dsh-feiyu-etiquette] 读取设置失败：${error?.message ?? error}`)
  }

  // 进程退出时兜底清理子进程（exit 事件里只能同步操作）。
  try {
    process.once('exit', () => service.killSync())
  } catch {
    /* ignore */
  }

  // 设置页 API：webServer 服务存在才挂；没有不影响工具本身。
  const webServer = ctx?.get?.('webServer') ?? ctx?.webServer
  if (webServer && typeof webServer.register === 'function' && typeof ctx?.effect === 'function') {
    try {
      const handler = createApiHandler({ service })
      ctx.effect(
        () => webServer.register({ kind: 'prefix', path: API_PREFIX, handler }),
        'feiyu-etiquette: api',
      )
    } catch (error) {
      logger?.warn?.(`[dsh-feiyu-etiquette] 设置页 API 挂载失败：${error?.message ?? error}`)
    }
  } else {
    logger?.info?.('[dsh-feiyu-etiquette] webServer 不可用：设置页 API 未挂载（工具不受影响）')
  }

  // ── 工作区隔离：非 B 站工作区隐藏本工具（照抄 dsh-bili-gate 的 restrict 机制）──
  //
  // 重要：`tools.restrict()` 自身会 emit `tools/change`（dsh-tools 的 layers.effect）。
  // 如果 rescan → hide → restrict 再同步触发 rescan，就会同步无限递归把主线程占死。
  // 两道防线：rescan 防重入 + hide 幂等（按 agent 记住是否已隐藏）。
  /** agent → { denied, lift }：当前是否被隐藏，以及撤销函数。 */
  const restrictions = new Map()
  let scanning = false
  let warnedRestrict = false

  const hide = (agent) => {
    if (!agent?.ctx) return
    const biliMode = isBiliMode(ctx, agent)
    const current = restrictions.get(agent)

    if (biliMode) {
      // 放行：只有确实挂过 restrict 才撤销。
      if (current === undefined) return
      current.lift()
      restrictions.delete(agent)
      return
    }

    // 非 B 站：已经隐藏过就什么都不做——重复 lift+restrict 正是递归源。
    if (current !== undefined) return

    try {
      const lift = agent.ctx.tools.restrict({ deny: [TOOL_NAME] })
      restrictions.set(agent, { denied: true, lift: typeof lift === 'function' ? lift : () => {} })
    } catch (error) {
      if (!warnedRestrict) {
        warnedRestrict = true
        logger?.warn?.(`[dsh-feiyu-etiquette] 隐藏工具失败，本次放行：${error?.message ?? error}`)
      }
    }
  }

  const rescan = () => {
    if (scanning) return
    scanning = true
    try {
      for (const agent of ctx?.get?.('agents')?.list?.() ?? []) hide(agent)
    } finally {
      scanning = false
    }
  }

  ctx?.on?.('agent/created', ({ agent }) => hide(agent))
  ctx?.on?.('agent/disposed', ({ agent }) => {
    const current = restrictions.get(agent)
    if (current !== undefined) {
      current.lift()
      restrictions.delete(agent)
    }
  })
  // queueMicrotask 合并同轮变更：restrict 引发的 tools/change 不会同步重入 rescan。
  ctx?.on?.('tools/change', () => queueMicrotask(rescan))
  rescan()

  if (typeof ctx?.effect === 'function') {
    try {
      ctx.effect(
        () => () => {
          for (const current of restrictions.values()) current.lift()
          restrictions.clear()
        },
        'feiyu-etiquette: lift tool restrictions',
      )
    } catch {
      /* ignore */
    }
  }

  return () => {
    try {
      service.killSync()
    } catch {
      /* ignore */
    }
  }
}
