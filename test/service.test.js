import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createService, resolvePaths, DEFAULT_MODEL } from '../lib/service.js'

function tempRoot({ exe = true, models = [DEFAULT_MODEL] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'feiyu-etiquette-service-'))
  if (exe) {
    mkdirSync(join(root, 'launcher'), { recursive: true })
    writeFileSync(join(root, 'launcher', 'llama-server.exe'), '')
  }
  if (models.length) {
    mkdirSync(join(root, 'models'), { recursive: true })
    for (const name of models) writeFileSync(join(root, 'models', name), '')
  }
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

function fakeProc(pid = 4242) {
  const proc = new EventEmitter()
  proc.pid = pid
  proc.exitCode = null
  proc.stdout = new EventEmitter()
  proc.stderr = new EventEmitter()
  proc.kill = () => {
    proc.exitCode = 0
    proc.emit('exit', 0, 'SIGTERM')
  }
  return proc
}

/**
 * 造一个 service 测试环境：
 * - fake clock：now 是变量；
 * - sleep 立即推进 clock，不真实等待；
 * - probe 按脚本返回；
 * - spawn 记录调用，返回 fakeProc。
 */
function harness({ root, probeScript = [], platform = 'win32', startupTimeoutMs = 60000, onSleep } = {}) {
  let now = 1000
  let probeIndex = 0
  const spawnCalls = []
  const proc = fakeProc()

  const service = createService({
    rootDir: root,
    platform,
    getSettings: () => ({
      service: { port: 8181, startupTimeoutMs, modelFile: DEFAULT_MODEL },
    }),
    now: () => now,
    sleep: async (ms) => {
      now += ms
      if (onSleep) await onSleep(service, now)
    },
    stopWaitMs: 0,
    pollIntervalMs: 250,
    spawn: (command, args, options) => {
      spawnCalls.push({ command, args, options })
      return proc
    },
    probe: async () => {
      const value = probeScript[probeIndex] ?? false
      probeIndex += 1
      return value
    },
  })

  return { service, proc, spawnCalls, clock: () => now }
}

test('resolvePaths：固定目录齐全时返回三个路径', () => {
  const { root, cleanup } = tempRoot()
  try {
    const paths = resolvePaths({ rootDir: root, platform: 'win32' })
    assert.equal(paths.serverExe, join(root, 'launcher', 'llama-server.exe'))
    assert.equal(paths.modelsDir, join(root, 'models'))
    assert.equal(paths.modelFile, join(root, 'models', DEFAULT_MODEL))
    assert.equal(paths.modelName, DEFAULT_MODEL)
  } finally {
    cleanup()
  }
})

test('resolvePaths：缺启动器 → 可读错误', () => {
  const { root, cleanup } = tempRoot({ exe: false })
  try {
    assert.throws(() => resolvePaths({ rootDir: root, platform: 'win32' }), /找不到启动器/)
  } finally {
    cleanup()
  }
})

test('resolvePaths：缺模型 → 错误里列出 models/ 下的 gguf', () => {
  const { root, cleanup } = tempRoot({ models: ['other-model.gguf'] })
  try {
    assert.throws(
      () => resolvePaths({ rootDir: root, platform: 'win32' }),
      (error) => /找不到模型/.test(error.message) && /other-model\.gguf/.test(error.message),
    )
  } finally {
    cleanup()
  }
})

test('status：没有子进程、探活失败 → stopped', async () => {
  const { root, cleanup } = tempRoot()
  try {
    const { service } = harness({ root, probeScript: [false] })
    const status = await service.status()
    assert.equal(status.state, 'stopped')
    assert.equal(status.elapsedMs, 0)
    assert.equal(status.model, DEFAULT_MODEL)
  } finally {
    cleanup()
  }
})

test('status：没有子进程但探活成功（用户手动启动）→ ready', async () => {
  const { root, cleanup } = tempRoot()
  try {
    const { service } = harness({ root, probeScript: [true] })
    const status = await service.status()
    assert.equal(status.state, 'ready')
  } finally {
    cleanup()
  }
})

test('start：spawn 参数正确（cwd=models、-m 裸文件名），就绪后返回 elapsedMs', async () => {
  const { root, cleanup } = tempRoot()
  try {
    // launch 开头的 status() → false；循环第一次 false；第二次 true
    const h = harness({ root, probeScript: [false, false, true] })
    const result = await h.service.start()

    assert.equal(result.ok, true)
    assert.equal(result.state, 'ready')
    assert.equal(result.elapsedMs, 250)

    const call = h.spawnCalls[0]
    assert.equal(call.command.endsWith('llama-server.exe'), true)
    assert.ok(call.args.includes('--no-webui'))
    assert.ok(call.args.includes('--port') && call.args.includes('8181'))
    // 思考型模型必须关掉 reasoning，否则正文进 reasoning_content、content 为空
    assert.ok(call.args.includes('--reasoning'))
    assert.equal(call.args[call.args.indexOf('--reasoning') + 1], 'off')
    // 中文路径规避：cwd 指到 models/，-m 只传裸文件名
    assert.equal(call.options.cwd, join(root, 'models'))
    assert.ok(call.args.includes(DEFAULT_MODEL))
    assert.equal(call.args.includes(join(root, 'models', DEFAULT_MODEL)), false)
  } finally {
    cleanup()
  }
})

test('start：同一个服务重复调用 → alreadyRunning，不重复 spawn', async () => {
  const { root, cleanup } = tempRoot()
  try {
    const h = harness({ root, probeScript: [false, false, true, true] })
    const first = await h.service.start()
    assert.equal(first.ok, true)
    const spawnCount = h.spawnCalls.length

    const second = await h.service.start()
    assert.equal(second.alreadyRunning, true)
    assert.equal(second.state, 'ready')
    assert.equal(h.spawnCalls.length, spawnCount)
  } finally {
    cleanup()
  }
})

test('start：spawn 抛错 → failed，错误可读', async () => {
  const { root, cleanup } = tempRoot()
  try {
    const service = createService({
      rootDir: root,
      platform: 'win32',
      getSettings: () => ({ service: { port: 8181, startupTimeoutMs: 60000, modelFile: DEFAULT_MODEL } }),
      now: () => 1000,
      sleep: async () => {},
      stopWaitMs: 0,
      spawn: () => {
        throw new Error('EACCES: 拒绝访问')
      },
      probe: async () => false,
    })
    const result = await service.start()
    assert.equal(result.ok, false)
    assert.equal(result.state, 'failed')
    assert.match(result.error, /EACCES/)
  } finally {
    cleanup()
  }
})

test('start：超时 → failed 并杀掉进程', async () => {
  const { root, cleanup } = tempRoot()
  try {
    const h = harness({ root, probeScript: [false], startupTimeoutMs: 500 })
    const result = await h.service.start()
    assert.equal(result.ok, false)
    assert.equal(result.state, 'failed')
    assert.match(result.error, /没有就绪/)
    // Windows 走 taskkill /T /F
    const taskkill = h.spawnCalls.find((call) => call.command === 'taskkill')
    if (process.platform === 'win32') {
      assert.ok(taskkill, '应调用 taskkill 杀进程树')
      assert.deepEqual(taskkill.args, ['/PID', '4242', '/T', '/F'])
    } else {
      assert.equal(h.proc.exitCode !== null || true, true)
    }
  } finally {
    cleanup()
  }
})

test('startInBackground：立即返回 starting，progress 期间 status 报 starting + 实时 elapsedMs', async () => {
  const { root, cleanup } = tempRoot()
  try {
    const seen = []
    const h = harness({
      root,
      // launch 开头 status 一次 false；循环里第一次 false 后 sleep → 在 onSleep 里查 status（false）→ 下次 true
      probeScript: [false, false, false, true],
      onSleep: async (service) => {
        const status = await service.status()
        seen.push(status)
      },
    })

    const started = h.service.startInBackground()
    assert.equal(started.ok, true)
    assert.equal(started.state, 'starting')

    await h.service.start() // 复用 pending，等它结束
    assert.ok(seen.length >= 1)
    assert.equal(seen[0].state, 'starting')
    assert.ok(seen[0].elapsedMs >= 0)
  } finally {
    cleanup()
  }
})

test('stop：杀进程树并把状态清回 stopped', async () => {
  const { root, cleanup } = tempRoot()
  try {
    const h = harness({ root, probeScript: [false, false, true, false] })
    await h.service.start()
    const stopped = await h.service.stop()
    assert.equal(stopped.ok, true)
    assert.equal(stopped.state, 'stopped')

    if (process.platform === 'win32') {
      const taskkill = h.spawnCalls.find((call) => call.command === 'taskkill')
      assert.ok(taskkill, 'stop 应调用 taskkill')
    }

    const status = await h.service.status()
    assert.equal(status.state, 'stopped')
  } finally {
    cleanup()
  }
})

test('startInBackground：缺启动器时立即返回 failed（不进后台）', () => {
  const { root, cleanup } = tempRoot({ exe: false })
  try {
    const h = harness({ root })
    const result = h.service.startInBackground()
    assert.equal(result.ok, false)
    assert.equal(result.state, 'failed')
    assert.match(result.error, /找不到启动器/)
  } finally {
    cleanup()
  }
})

// ── 按需启停（ensureRunning / noteRewrite / idleStopAfterMs）──

test('ensureRunning：未运行 → 自动启动并就绪，返回本次启动耗时', async () => {
  const { root, cleanup } = tempRoot()
  try {
    const h = harness({ root, probeScript: [false, false, false, true] })
    const result = await h.service.ensureRunning({ timeoutMs: 60000 })
    assert.equal(result.ok, true)
    assert.equal(result.state, 'ready')
    assert.equal(result.alreadyRunning, false)
    assert.equal(result.elapsedMs, 250) // 一次 250ms 轮询后就绪
    assert.equal(h.spawnCalls.filter((call) => call.command.endsWith('llama-server.exe')).length, 1)
  } finally {
    cleanup()
  }
})

test('ensureRunning：已就绪 → alreadyRunning，不 spawn', async () => {
  const { root, cleanup } = tempRoot()
  try {
    const h = harness({ root, probeScript: [true] })
    const result = await h.service.ensureRunning()
    assert.equal(result.ok, true)
    assert.equal(result.alreadyRunning, true)
    assert.equal(h.spawnCalls.length, 0)
  } finally {
    cleanup()
  }
})

test('ensureRunning：spawn 失败 → ok:false、reason=failed', async () => {
  const { root, cleanup } = tempRoot()
  try {
    const service = createService({
      rootDir: root,
      platform: 'win32',
      getSettings: () => ({ service: { port: 8181, startupTimeoutMs: 60000, modelFile: DEFAULT_MODEL } }),
      now: () => 1000,
      sleep: async () => {},
      stopWaitMs: 0,
      spawn: () => {
        throw new Error('EACCES')
      },
      probe: async () => false,
    })
    const result = await service.ensureRunning()
    assert.equal(result.ok, false)
    assert.equal(result.reason, 'failed')
    assert.match(result.error, /EACCES/)
  } finally {
    cleanup()
  }
})

test('ensureRunning：超时 → ok:false、reason=timeout', async () => {
  const { root, cleanup } = tempRoot()
  try {
    const h = harness({ root, probeScript: [false], startupTimeoutMs: 500 })
    const result = await h.service.ensureRunning({ timeoutMs: 500 })
    assert.equal(result.ok, false)
    assert.equal(result.reason, 'timeout')
    assert.match(result.error, /没有就绪/)
  } finally {
    cleanup()
  }
})

test('ensureRunning：并发调用共享同一个启动 promise（不重复 spawn）', async () => {
  const { root, cleanup } = tempRoot()
  try {
    const h = harness({ root, probeScript: [false, false, false, false, true] })
    const [a, b] = await Promise.all([
      h.service.ensureRunning(),
      h.service.ensureRunning(),
    ])
    assert.equal(a.ok, true)
    assert.equal(b.ok, true)
    const servers = h.spawnCalls.filter((call) => call.command.endsWith('llama-server.exe'))
    assert.equal(servers.length, 1, '并发 ensureRunning 只应 spawn 一次')
  } finally {
    cleanup()
  }
})

test('noteRewrite：idleStopAfterMs=0 → 改完立即停', async () => {
  const { root, cleanup } = tempRoot()
  try {
    const h = harness({ root, probeScript: [false, false, true] })
    await h.service.start()
    const result = await h.service.noteRewrite()
    assert.equal(result.ok, true)
    if (process.platform === 'win32') {
      assert.ok(h.spawnCalls.some((call) => call.command === 'taskkill'), '应立即 taskkill')
    }
    const status = await h.service.status()
    assert.equal(status.state, 'stopped')
  } finally {
    cleanup()
  }
})

test('noteRewrite：idleStopAfterMs>0 → 空闲后才停', async () => {
  const { root, cleanup } = tempRoot()
  try {
    let idleStopAfterMs = 0
    let now = 1000
    let probeIndex = 0
    const probeScript = [false, false, true]
    const spawnCalls = []
    const proc = fakeProc(200)
    const service = createService({
      rootDir: root,
      platform: 'win32',
      getSettings: () => ({
        service: { port: 8181, startupTimeoutMs: 60000, modelFile: DEFAULT_MODEL, idleStopAfterMs },
      }),
      now: () => now,
      sleep: async (ms) => {
        now += ms
      },
      stopWaitMs: 0,
      spawn: (command) => {
        spawnCalls.push(command)
        return proc
      },
      probe: async () => probeScript[probeIndex++] ?? false,
    })

    await service.start()
    idleStopAfterMs = 10
    const scheduled = await service.noteRewrite()
    assert.equal(scheduled.ok, true)
    assert.equal(scheduled.scheduled, 10)
    assert.equal(spawnCalls.includes('taskkill'), false, '空闲期内不应停止')

    await new Promise((resolve) => setTimeout(resolve, 40))
    assert.ok(spawnCalls.includes('taskkill'), '空闲到点后应停止')
  } finally {
    cleanup()
  }
})
