import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { name, inject, buildTool, apply, readSettings, paths } from '../index.js'
import { startMockServer, replyContent } from './helpers/mock-server.js'

const MODULE_DIR = join(import.meta.dirname, '..')

function tempHome() {
  const dir = mkdtempSync(join(tmpdir(), 'feiyu-etiquette-plugin-'))
  return {
    dir,
    env: { DSH_HOME: dir },
    auditFile: join(dir, 'feiyu-etiquette', 'audit.jsonl'),
    configFile: join(dir, 'feiyu-etiquette', 'config.json'),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}

test('入口导出：name / inject / buildTool / apply', () => {
  assert.equal(name, 'dsh-feiyu-etiquette')
  assert.deepEqual(inject, ['tools', 'webServer'])
  assert.equal(typeof apply, 'function')
  assert.equal(typeof buildTool, 'function')
  assert.equal(typeof readSettings, 'function')
})

test('工具定义：名称、必填 comment、output.schema 与 render 都在', () => {
  const tool = buildTool()
  assert.equal(tool.name, 'feiyu_etiquette_decide')
  assert.match(tool.description, /必须调用/)
  assert.match(tool.description, /fail-closed/)
  assert.equal(tool.parameters.required[0], 'comment')
  assert.equal(tool.parameters.properties.comment.type, 'string')
  assert.ok(tool.output.schema)
  assert.equal(typeof tool.output.render, 'function')

  const rendered = tool.output.render({}, { action: 'block' })
  assert.equal(rendered[0].type, 'text')
  assert.match(rendered[0].text, /block/)
})

test('apply：注册工具；拿不到 tools 服务时不抛异常', () => {
  const registered = []
  const ctx = {
    get: (service) => (service === 'tools'
      ? { register: (def) => { registered.push(def); return () => {} } }
      : undefined),
    logger: { info() {}, warn() {}, error() {} },
  }
  apply(ctx)
  assert.equal(registered.length, 1)
  assert.equal(registered[0].name, 'feiyu_etiquette_decide')

  assert.doesNotThrow(() => apply({ logger: { warn() {}, info() {}, error() {} } }))
})

test('execute（无配置文件）：fanwork 默认关闭 → block(rewriter_disabled)', async () => {
  const home = tempHome()
  try {
    const tool = buildTool({ env: home.env, auditFile: home.auditFile })
    const result = await tool.execute({ comment: '鲸鱼娘今天又被按在铁盆里了', context: { videoTitle: '【肥鱼】二创合集' } })
    assert.equal(result.action, 'block')
    assert.equal(result.reason, 'rewriter_disabled')
    assert.equal(result.category, 'fanwork')
  } finally {
    home.cleanup()
  }
})

test('execute（配置文件开启改写器）：走 mock 服务 → action=rewrite', async (t) => {
  const home = tempHome()
  t.after(() => home.cleanup())

  const server = await startMockServer((_req, res) => replyContent(res, '确实有点东西，代码也放出来了'))
  t.after(() => server.close())

  mkdirSync(join(home.dir, 'feiyu-etiquette'), { recursive: true })
  writeFileSync(
    home.configFile,
    JSON.stringify({
      rewriter: {
        enabled: true,
        backend: 'compressed',
        compressed: { baseUrl: server.baseUrl, model: 'mock-model' },
        timeoutMs: 2000,
        maxRetries: 0,
      },
    }),
    'utf8',
  )

  const tool = buildTool({ env: home.env, auditFile: home.auditFile })
  const result = await tool.execute({ comment: '鲸鱼娘这期二创挺灵性的', context: { videoTitle: '【肥鱼】二创合集' } })

  assert.equal(result.action, 'rewrite', JSON.stringify(result))
  assert.equal(result.rewritten, '确实有点东西，代码也放出来了')
  assert.equal(result.auditWritten, true)
})

test('execute：includeSettings=true 时附带设置快照与校验错误', async () => {
  const home = tempHome()
  try {
    mkdirSync(join(home.dir, 'feiyu-etiquette'), { recursive: true })
    writeFileSync(home.configFile, JSON.stringify({ rewriter: { backend: 'both' } }), 'utf8')

    const tool = buildTool({ env: home.env, auditFile: home.auditFile })
    const result = await tool.execute({ comment: '火锅店排队两小时', context: { videoTitle: '【肥鱼】DeepSeek 插件评测' }, includeSettings: true })

    assert.equal(result.action, 'block')
    assert.equal(result.category, 'unrelated')
    assert.ok(result.settings)
    assert.equal(result.settings.exists, true)
    assert.ok(result.settings.errors.some((message) => /backend/.test(message)))
    assert.equal(result.settings.effective.rewriter.enabled, false)
  } finally {
    home.cleanup()
  }
})

test('paths()：设置与审计路径都在 <DSH_HOME>/feiyu-etiquette/', () => {
  const home = tempHome()
  try {
    const result = paths(home.env)
    assert.equal(result.dshHome, home.dir)
    assert.equal(result.settings, home.configFile)
    assert.equal(result.audit, home.auditFile)
  } finally {
    home.cleanup()
  }
})

test('模块目录里同时有 package.json / cordis.patch.yml / index.js', async () => {
  const { existsSync } = await import('node:fs')
  assert.ok(existsSync(join(MODULE_DIR, 'package.json')))
  assert.ok(existsSync(join(MODULE_DIR, 'cordis.patch.yml')))
  assert.ok(existsSync(join(MODULE_DIR, 'index.js')))
})
