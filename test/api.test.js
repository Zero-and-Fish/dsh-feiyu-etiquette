import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createApiHandler, API_PREFIX } from '../index.js'

function fakeReq(method, url, body) {
  const req = new EventEmitter()
  req.method = method
  req.url = url
  req.destroy = () => {}
  setImmediate(() => {
    if (body !== undefined) {
      const raw = typeof body === 'string' ? body : JSON.stringify(body)
      req.emit('data', Buffer.from(raw))
    }
    req.emit('end')
  })
  return req
}

function fakeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: '',
    ended: false,
    setHeader(key, value) {
      this.headers[key.toLowerCase()] = value
    },
    end(chunk) {
      this.body = chunk ? String(chunk) : ''
      this.ended = true
    },
  }
}

async function call(handler, method, path, body) {
  const req = fakeReq(method, `${API_PREFIX}${path}`, body)
  const res = fakeRes()
  let nextCalled = false
  await handler(req, res, () => { nextCalled = true })
  return {
    status: res.statusCode,
    headers: res.headers,
    json: res.body ? JSON.parse(res.body) : null,
    nextCalled,
  }
}

function tempHome() {
  const dir = mkdtempSync(join(tmpdir(), 'feiyu-etiquette-api-'))
  return {
    dir,
    env: { DSH_HOME: dir },
    configFile: join(dir, 'feiyu-etiquette', 'config.json'),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}

const fakeService = {
  async status() {
    return { state: 'ready', elapsedMs: 1234, model: 'qwen3.gguf', error: '' }
  },
  startInBackground() {
    return { ok: true, state: 'starting' }
  },
  async stop() {
    return { ok: true, state: 'stopped' }
  },
}

test('GET /settings：返回完整设置与路径', async () => {
  const home = tempHome()
  try {
    const handler = createApiHandler({ service: fakeService, env: home.env })
    const { status, json } = await call(handler, 'GET', '/settings')
    assert.equal(status, 200)
    assert.equal(json.ok, true)
    assert.equal(json.settings.video.relevantPolicy, 'allow')
    assert.equal(json.settings.rewriter.enabled, false)
    assert.equal(json.path, home.configFile)
    assert.equal(json.exists, false)
  } finally {
    home.cleanup()
  }
})

test('POST /settings：合法 patch → 持久化到 config.json', async () => {
  const home = tempHome()
  try {
    const handler = createApiHandler({ service: fakeService, env: home.env })
    const { status, json } = await call(handler, 'POST', '/settings', {
      rewriter: { enabled: true },
      video: { unrelatedPolicy: 'allow' },
    })
    assert.equal(status, 200)
    assert.equal(json.ok, true)
    assert.equal(json.settings.rewriter.enabled, true)
    assert.equal(json.settings.video.unrelatedPolicy, 'allow')

    assert.equal(existsSync(home.configFile), true)
    const saved = JSON.parse(readFileSync(home.configFile, 'utf8'))
    assert.equal(saved.rewriter.enabled, true)
    assert.equal(saved.video.unrelatedPolicy, 'allow')
    // 未知键与默认值都在（完整设置）
    assert.ok(saved.classify.strongTech.keywords.includes('DeepSeek'))
  } finally {
    home.cleanup()
  }
})

test('POST /settings：非法 backend → 400 且不写文件', async () => {
  const home = tempHome()
  try {
    const handler = createApiHandler({ service: fakeService, env: home.env })
    const { status, json } = await call(handler, 'POST', '/settings', {
      rewriter: { backend: 'original' },
    })
    assert.equal(status, 400)
    assert.equal(json.ok, false)
    assert.match(json.error, /compressed/)
    assert.equal(existsSync(home.configFile), false)
  } finally {
    home.cleanup()
  }
})

test('GET /service/status：透传 service 状态', async () => {
  const home = tempHome()
  try {
    const handler = createApiHandler({ service: fakeService, env: home.env })
    const { status, json } = await call(handler, 'GET', '/service/status')
    assert.equal(status, 200)
    assert.equal(json.ok, true)
    assert.equal(json.state, 'ready')
    assert.equal(json.elapsedMs, 1234)
  } finally {
    home.cleanup()
  }
})

test('POST /service/start：立即返回 starting（非阻塞）', async () => {
  const home = tempHome()
  try {
    const handler = createApiHandler({ service: fakeService, env: home.env })
    const { status, json } = await call(handler, 'POST', '/service/start', {})
    assert.equal(status, 200)
    assert.equal(json.ok, true)
    assert.equal(json.state, 'starting')
  } finally {
    home.cleanup()
  }
})

test('POST /service/stop：返回 stopped', async () => {
  const home = tempHome()
  try {
    const handler = createApiHandler({ service: fakeService, env: home.env })
    const { status, json } = await call(handler, 'POST', '/service/stop', {})
    assert.equal(status, 200)
    assert.equal(json.ok, true)
    assert.equal(json.state, 'stopped')
  } finally {
    home.cleanup()
  }
})

test('非 API 前缀交给 next；API 内未知路由 404', async () => {
  const home = tempHome()
  try {
    const handler = createApiHandler({ service: fakeService, env: home.env })

    const outside = await call(handler, 'GET', 'x')
    // 直接构造不在前缀下的请求
    const req = fakeReq('GET', '/somewhere-else')
    const res = fakeRes()
    let nextCalled = false
    await handler(req, res, () => { nextCalled = true })
    assert.equal(nextCalled, true)

    const missing = await call(handler, 'GET', '/nope')
    assert.equal(missing.status, 404)
    assert.equal(outside.status, 404) // call() 拼的前缀外路径会落到 404 分支
  } finally {
    home.cleanup()
  }
})

test('service 不可用时 service 路由返回 503，settings 仍可用', async () => {
  const home = tempHome()
  try {
    const handler = createApiHandler({ env: home.env })
    const settings = await call(handler, 'GET', '/settings')
    assert.equal(settings.status, 200)

    const status = await call(handler, 'GET', '/service/status')
    assert.equal(status.status, 503)
    assert.equal(status.json.ok, false)
  } finally {
    home.cleanup()
  }
})
