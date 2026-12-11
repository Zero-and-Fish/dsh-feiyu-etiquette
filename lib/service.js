/**
 * service.js — 设置页的「小模型服务」：固定目录约定，启动/停止/探测 llama-server。
 *
 * 目录约定（插件根目录）：
 *   launcher/llama-server.exe   （Windows；其他平台 llama-server）
 *   models/*.gguf               （默认 qwen3-merged-aigc_zhv3-Q4_K_M.gguf）
 *
 * 中文路径坑：spawn 时 cwd 指到 models/，`-m` 只传裸文件名，避免 llama.cpp 的
 * ANSI 路径处理把中文路径读坏。
 *
 * 状态机：stopped → starting → ready | failed；stop() 回 stopped。
 * 工厂注入 spawn / probe / now / sleep，便于单测（不真的起进程、不真的连网）。
 */

import { spawn as defaultSpawn, spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import http from 'node:http'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 插件根目录（lib/ 的上一级）。 */
export const PLUGIN_ROOT = dirname(dirname(fileURLToPath(import.meta.url)))

export const LAUNCHER_DIR = 'launcher'
export const MODELS_DIR = 'models'
export const DEFAULT_MODEL = 'qwen3-merged-aigc_zhv3-Q4_K_M.gguf'
export const DEFAULT_PORT = 8181
export const DEFAULT_STARTUP_TIMEOUT_MS = 60000

/**
 * 解析固定目录。正常返回 `{ serverExe, modelFile, modelsDir, modelName }`；
 * 缺文件时抛可读错误（start 会捕获并转成 `{ ok:false, error }`）。
 */
export function resolvePaths(options = {}) {
  const rootDir = options.rootDir ?? PLUGIN_ROOT
  const platform = options.platform ?? process.platform
  const launcherDir = join(rootDir, LAUNCHER_DIR)
  const modelsDir = join(rootDir, MODELS_DIR)
  const serverName = platform === 'win32' ? 'llama-server.exe' : 'llama-server'
  const serverExe = join(launcherDir, serverName)
  const modelName = options.modelFile ?? DEFAULT_MODEL
  const modelFile = join(modelsDir, modelName)

  if (!existsSync(serverExe)) {
    throw new Error(`找不到启动器：${serverExe}。请把 ${serverName} 放进插件的 ${LAUNCHER_DIR}/ 目录。`)
  }
  if (!existsSync(modelsDir)) {
    throw new Error(`找不到模型目录：${modelsDir}。请新建 ${MODELS_DIR}/ 并放入 ${modelName}。`)
  }
  if (!existsSync(modelFile)) {
    let available = []
    try {
      available = readdirSync(modelsDir).filter((name) => name.toLowerCase().endsWith('.gguf'))
    } catch {
      /* 读不到目录就按空处理 */
    }
    const hint = available.length
      ? `当前有：${available.join('、')}`
      : '目录里没有 .gguf 文件'
    throw new Error(`找不到模型：${modelFile}。${hint}；把 ${modelName} 放进 ${MODELS_DIR}/，或改 service.modelFile。`)
  }

  return { serverExe, modelFile, modelsDir, modelName }
}

/** 探测 `GET /v1/models`：2xx 即就绪；连接拒绝/超时都算没就绪。 */
export function probe({ port = DEFAULT_PORT, host = '127.0.0.1', timeoutMs = 2000 } = {}) {
  return new Promise((resolve) => {
    let settled = false
    const done = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    const req = http.get({ host, port, path: '/v1/models', timeout: timeoutMs }, (res) => {
      res.resume()
      done(res.statusCode >= 200 && res.statusCode < 300)
    })
    req.on('timeout', () => {
      req.destroy()
      done(false)
    })
    req.on('error', () => done(false))
  })
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * 创建服务控制器。
 *
 * @param {{
 *   rootDir?: string,
 *   platform?: string,
 *   getSettings?: () => object,
 *   spawn?: Function,
 *   probe?: Function,
 *   now?: () => number,
 *   sleep?: (ms: number) => Promise<void>,
 *   pollIntervalMs?: number,
 *   stopWaitMs?: number,
 * }} [options]
 */
export function createService(options = {}) {
  const spawnImpl = options.spawn ?? defaultSpawn
  const probeImpl = options.probe ?? probe
  const clock = options.now ?? Date.now
  const sleepImpl = options.sleep ?? sleep
  const rootDir = options.rootDir ?? PLUGIN_ROOT
  const getSettings = options.getSettings ?? (() => ({}))
  const pollIntervalMs = options.pollIntervalMs ?? 250
  const stopWaitMs = options.stopWaitMs ?? 150

  let child = null
  let startedAt = 0
  let readyAt = 0
  let lastError = ''
  let lastModel = ''
  let stopping = false
  let pending = null

  function config() {
    const value = getSettings() ?? {}
    const service = value?.service ?? {}
    return {
      port: Number(service.port) || DEFAULT_PORT,
      startupTimeoutMs: Number(service.startupTimeoutMs) || DEFAULT_STARTUP_TIMEOUT_MS,
      modelFile: typeof service.modelFile === 'string' && service.modelFile.trim() ? service.modelFile : DEFAULT_MODEL,
      autoStart: service.autoStart !== false,
      idleStopAfterMs: Number.isFinite(Number(service.idleStopAfterMs)) ? Math.max(0, Number(service.idleStopAfterMs)) : 0,
    }
  }

  /** `{ state, elapsedMs, model, error }`；starting 时 elapsedMs 按 startedAt 实时算。 */
  async function status() {
    const cfg = config()
    const model = lastModel || cfg.modelFile

    if (stopping) {
      return { state: 'stopping', elapsedMs: startedAt ? clock() - startedAt : 0, model, error: '' }
    }

    const running = child && child.exitCode === null
    if (running) {
      const ok = await probeImpl({ port: cfg.port, timeoutMs: 2000 })
      if (ok) {
        if (!readyAt) readyAt = clock()
        return { state: 'ready', elapsedMs: readyAt && startedAt ? readyAt - startedAt : 0, model, error: '' }
      }
      return { state: 'starting', elapsedMs: startedAt ? clock() - startedAt : 0, model, error: '' }
    }

    // 没有本插件的子进程：可能没启动，也可能是用户手动启动的。
    const ok = await probeImpl({ port: cfg.port, timeoutMs: 2000 })
    if (ok) return { state: 'ready', elapsedMs: 0, model, error: '' }
    if (lastError) return { state: 'failed', elapsedMs: 0, model, error: lastError }
    return { state: 'stopped', elapsedMs: 0, model, error: '' }
  }

  /** 阻塞启动：已就绪 → alreadyRunning；启动中 → 复用同一个 promise。 */
  async function start(override = {}) {
    if (pending) return pending
    pending = launch(override).finally(() => {
      pending = null
    })
    return pending
  }

  /**
   * 按需启动（gate 用）：已就绪直接返回；否则启动并等待就绪。
   * 并发调用共享同一个启动 promise（幂等，不重复 spawn）。
   * @param {{ timeoutMs?: number }} [options]
   */
  async function ensureRunning(options = {}) {
    const current = await status()
    if (current.state === 'ready') {
      return { ok: true, state: 'ready', alreadyRunning: true, elapsedMs: 0 }
    }
    const result = await start({ startupTimeoutMs: options.timeoutMs || config().startupTimeoutMs })
    if (result.ok) {
      return {
        ok: true,
        state: 'ready',
        alreadyRunning: result.alreadyRunning === true,
        elapsedMs: result.elapsedMs ?? 0,
      }
    }
    return {
      ok: false,
      state: 'failed',
      reason: result.reason === 'timeout' ? 'timeout' : 'failed',
      error: result.error,
    }
  }

  /** 非阻塞启动（API 用）：立即返回 `{ ok:true, state:'starting' }`，进度看 status。 */
  function startInBackground() {
    if (pending) return { ok: true, state: 'starting', alreadyRunning: true }
    try {
      resolvePaths({ rootDir, modelFile: config().modelFile, platform: options.platform })
    } catch (error) {
      lastError = String(error?.message ?? error)
      return { ok: false, state: 'failed', error: lastError }
    }
    pending = launch().finally(() => {
      pending = null
    })
    return { ok: true, state: 'starting' }
  }

  async function launch(override = {}) {
    // 复用：已经在跑就不重复 spawn。
    const current = await status()
    if (current.state === 'ready') {
      return { ok: true, state: 'ready', alreadyRunning: true, elapsedMs: current.elapsedMs }
    }

    const cfg = { ...config(), ...override }
    let paths
    try {
      paths = resolvePaths({ rootDir, modelFile: cfg.modelFile, platform: options.platform })
    } catch (error) {
      lastError = String(error?.message ?? error)
      return { ok: false, state: 'failed', error: lastError }
    }

    lastModel = paths.modelName
    lastError = ''
    startedAt = clock()
    readyAt = 0
    stopping = false

    // cwd=modelsDir + `-m` 裸文件名：绕开中文路径。
    // `--reasoning off`：qwen3 系是思考型模型，不加会把正文塞进 reasoning_content、
    // content 留空（llama-server 的 -rea/--reasoning 支持 on|off|auto）。
    const args = [
      '--host', '127.0.0.1',
      '--port', String(cfg.port),
      '--no-webui',
      '--reasoning', 'off',
      '-ngl', '99',
      '-m', paths.modelName,
    ]

    let proc
    try {
      proc = spawnImpl(paths.serverExe, args, {
        cwd: paths.modelsDir,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      lastError = `启动 llama-server 失败：${error?.message ?? error}`
      return { ok: false, state: 'failed', error: lastError }
    }
    child = proc

    const tail = []
    const remember = (chunk) => {
      tail.push(String(chunk))
      if (tail.length > 40) tail.shift()
    }
    proc.stdout?.on?.('data', remember)
    proc.stderr?.on?.('data', remember)

    let exited = null
    proc.on?.('error', (error) => {
      lastError = `llama-server 进程错误：${error?.message ?? error}`
    })
    proc.on?.('exit', (code, signal) => {
      exited = { code, signal }
      if (!stopping && !readyAt) {
        const recent = tail.slice(-6).join('').trim()
        lastError = `llama-server 提前退出（code=${code}, signal=${signal}）${recent ? `：${recent.slice(-300)}` : ''}`
      }
      child = null
    })

    const deadline = startedAt + cfg.startupTimeoutMs
    while (clock() < deadline) {
      if (exited) return { ok: false, state: 'failed', error: lastError || 'llama-server 提前退出' }
      if (await probeImpl({ port: cfg.port, timeoutMs: 1000 })) {
        readyAt = clock()
        return { ok: true, state: 'ready', elapsedMs: readyAt - startedAt }
      }
      await sleepImpl(pollIntervalMs)
    }

    // 超时：杀进程、释放端口，再记错误（stop 会清 lastError，所以顺序不能反）。
    await stop()
    const recent = tail.slice(-6).join('').trim()
    lastError = `服务在 ${cfg.startupTimeoutMs}ms 内没有就绪${recent ? `；最近输出：${recent.slice(-300)}` : ''}`
    return { ok: false, state: 'failed', reason: 'timeout', error: lastError }
  }

  let idleTimer = null

  /**
   * 改写完成后调用：按 service.idleStopAfterMs 决定何时停服务。
   *   0   → 立即停（默认，省显存）；
   *   >0  → 空闲 N ms 后停（期间再来改写会重置计时）。
   * 返回 Promise，调用方可以 fire-and-forget。
   */
  function noteRewrite() {
    const cfg = config()
    if (idleTimer) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
    if (cfg.idleStopAfterMs > 0) {
      idleTimer = setTimeout(() => {
        idleTimer = null
        stop().catch(() => {})
      }, cfg.idleStopAfterMs)
      idleTimer.unref?.()
      return Promise.resolve({ ok: true, scheduled: cfg.idleStopAfterMs })
    }
    return stop()
  }

  /** 停止：Windows 用 taskkill /T /F 杀进程树兜底；其他平台 SIGTERM。 */
  async function stop() {
    const proc = child
    stopping = true
    child = null
    if (proc && proc.exitCode === null) {
      try {
        if (process.platform === 'win32' && proc.pid) {
          spawnImpl('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true })
        } else {
          proc.kill?.('SIGTERM')
        }
      } catch {
        /* 进程可能已经没了 */
      }
    }
    await sleepImpl(stopWaitMs)
    stopping = false
    startedAt = 0
    readyAt = 0
    lastError = ''
    return { ok: true, state: 'stopped' }
  }

  /** 进程退出钩子用：同步杀（exit 事件里不能 await）。 */
  function killSync() {
    if (idleTimer) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
    const proc = child
    child = null
    if (!proc || proc.exitCode !== null) return
    try {
      if (process.platform === 'win32' && proc.pid) {
        spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true })
      } else {
        proc.kill?.('SIGKILL')
      }
    } catch {
      /* ignore */
    }
  }

  return { resolvePaths, status, start, startInBackground, ensureRunning, noteRewrite, stop, killSync, config }
}
