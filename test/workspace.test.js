import test from 'node:test'
import assert from 'node:assert/strict'

import { apply, isBiliMode, BILI_PRESET, BILI_WORKSPACE } from '../index.js'

/** 造一个带 restrict 的假 agent。onRestrict 可模拟「restrict 内部同步触发 tools/change」。 */
function fakeAgent({ cwd = '', onRestrict } = {}) {
  const restricts = []
  const agent = {
    session: { header: { cwd } },
    ctx: {
      tools: {
        restrict: (options) => {
          const lift = () => restricts.push('lift')
          restricts.push({ deny: options.deny, lift })
          onRestrict?.()
          return lift
        },
      },
    },
  }
  agent.restricts = restricts
  return agent
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

function fakeCtx({ agents = [], presetOf = () => null } = {}) {
  const handlers = new Map()
  const effects = []
  const registered = []
  const toolsService = {
    register: (def) => {
      registered.push(def)
      return () => {}
    },
    restrict: () => () => {},
  }
  let currentAgents = agents
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    on(event, fn) {
      if (!handlers.has(event)) handlers.set(event, [])
      handlers.get(event).push(fn)
    },
    emit(event, payload) {
      for (const fn of handlers.get(event) ?? []) fn(payload)
    },
    get(name) {
      if (name === 'tools') return toolsService
      if (name === 'agents') return { list: () => currentAgents }
      if (name === 'agentPresets') return { presetForSession: (session) => presetOf(session) }
      if (name === 'webServer') return undefined
      return undefined
    },
    effect(fn) {
      effects.push(fn)
    },
  }
  return {
    ctx,
    registered,
    effects,
    setAgents(next) {
      currentAgents = next
    },
  }
}

test('B 站判据：预设 id === bili-mode 即放行', () => {
  const agent = fakeAgent({ cwd: 'C:\\Users\\18025\\Desktop\\肥鱼重工' })
  const presets = { presetForSession: () => BILI_PRESET }
  const { ctx } = fakeCtx({ presetOf: () => BILI_PRESET })
  assert.equal(isBiliMode({ get: () => presets }, agent), true)
})

test('B 站判据：工作区路径（反斜杠、正斜杠、大小写、子目录）都命中', () => {
  const ctx = { get: () => null }
  for (const cwd of [
    'C:\\Users\\18025\\Desktop\\B站巡游鱼',
    'c:/users/18025/desktop/b站巡游鱼',
    'C:\\Users\\18025\\Desktop\\b站巡游鱼\\',
    'C:\\Users\\18025\\Desktop\\B站巡游鱼\\sub\\dir',
  ]) {
    assert.equal(isBiliMode(ctx, { session: { header: { cwd } } }), true, cwd)
  }
})

test('B 站判据：其他工作区不是 B 站模式', () => {
  const ctx = { get: () => null }
  for (const cwd of [
    'C:\\Users\\18025\\Desktop\\肥鱼重工',
    'C:\\Users\\18025\\Desktop\\B站巡游鱼2',
    '',
  ]) {
    assert.equal(isBiliMode(ctx, { session: { header: { cwd } } }), false, cwd)
  }
})

test('B 站判据：session.header.cwd 优先，session.cwd 仅作兼容兜底', () => {
  const ctx = { get: () => null }
  assert.equal(isBiliMode(ctx, { session: { header: { cwd: BILI_WORKSPACE }, cwd: 'C:\\elsewhere' } }), true)
  assert.equal(isBiliMode(ctx, { session: { cwd: BILI_WORKSPACE } }), true)
})

test('restrict：非 B 站会话被 deny 本工具；B 站会话放行', () => {
  const other = fakeAgent({ cwd: 'C:\\Users\\18025\\Desktop\\肥鱼重工' })
  const bili = fakeAgent({ cwd: 'C:\\Users\\18025\\Desktop\\B站巡游鱼' })
  const { ctx } = fakeCtx({ agents: [other, bili] })
  apply(ctx)

  assert.equal(other.restricts.length, 1)
  assert.deepEqual(other.restricts[0].deny, ['feiyu_etiquette_decide'])
  assert.equal(bili.restricts.length, 0)
})

test('restrict：先被隐藏、后判定为 B 站 → 撤销旧 restrict', async () => {
  const agent = fakeAgent({ cwd: 'C:\\Users\\18025\\Desktop\\肥鱼重工' })
  const { ctx, setAgents } = fakeCtx({ agents: [agent] })
  apply(ctx)
  assert.equal(agent.restricts.length, 1)

  // 换成 B 站 agent（当前列表里只有它）
  const biliAgent = fakeAgent({ cwd: 'C:\\Users\\18025\\Desktop\\B站巡游鱼' })
  setAgents([biliAgent])
  ctx.emit('tools/change', {})
  await flush()
  assert.equal(biliAgent.restricts.length, 0)

  // 同一个 agent 从非 B 站变 B 站：旧 restrict 应被 lift
  const sameAgent = agent
  sameAgent.session.header.cwd = 'C:\\Users\\18025\\Desktop\\B站巡游鱼'
  setAgents([sameAgent])
  ctx.emit('tools/change', {})
  await flush()
  assert.equal(sameAgent.restricts.some((item) => item === 'lift'), true, '旧 restrict 应被撤销')
})

test('restrict 幂等：同一 agent 连续两次 rescan 只 restrict 一次', async () => {
  const agent = fakeAgent({ cwd: 'C:\\Users\\18025\\Desktop\\肥鱼重工' })
  const { ctx } = fakeCtx({ agents: [agent] })
  apply(ctx)

  ctx.emit('tools/change', {})
  ctx.emit('tools/change', {})
  await flush()

  assert.equal(agent.restricts.filter((item) => item !== 'lift').length, 1, '只应 restrict 一次')
  assert.equal(agent.restricts.filter((item) => item === 'lift').length, 0, '不应重复 lift')
})

test('restrict 同步触发 tools/change 不会无限递归（调用次数有界）', async () => {
  let ctx
  const agent = fakeAgent({
    cwd: 'C:\\Users\\18025\\Desktop\\肥鱼重工',
    onRestrict: () => {
      // 模拟 dsh-tools：restrict() 自身 emit tools/change
      if (ctx) ctx.emit('tools/change', {})
    },
  })
  const harness = fakeCtx({ agents: [agent] })
  ctx = harness.ctx

  // 若没有防重入/幂等，这里会同步递归到爆栈或无限循环
  apply(ctx)
  await flush()

  assert.equal(agent.restricts.filter((item) => item !== 'lift').length, 1, 'restrict 只应调用 1 次')
  assert.equal(agent.restricts.filter((item) => item === 'lift').length, 0, '不应重复 lift')
})

test('restrict：agent/disposed 时撤销，agent 没有 ctx 时不崩', () => {
  const agent = fakeAgent({ cwd: 'C:\\Users\\18025\\Desktop\\肥鱼重工' })
  const { ctx } = fakeCtx({ agents: [agent] })
  apply(ctx)

  ctx.emit('agent/disposed', { agent })
  assert.equal(agent.restricts.includes('lift'), true)

  assert.doesNotThrow(() => ctx.emit('agent/created', { agent: {} }))
  assert.doesNotThrow(() => ctx.emit('agent/created', {}))
})

test('restrict：biliMode 切换后再次切换回非 B 站 → 重新 restrict 一次', async () => {
  const agent = fakeAgent({ cwd: 'C:\\Users\\18025\\Desktop\\肥鱼重工' })
  const { ctx, setAgents } = fakeCtx({ agents: [agent] })
  apply(ctx)
  assert.equal(agent.restricts.filter((item) => item !== 'lift').length, 1)

  // 切到 B 站 → lift
  agent.session.header.cwd = 'C:\\Users\\18025\\Desktop\\B站巡游鱼'
  ctx.emit('tools/change', {})
  await flush()
  assert.equal(agent.restricts.filter((item) => item === 'lift').length, 1)

  // 再切回非 B 站 → 重新 restrict
  agent.session.header.cwd = 'C:\\Users\\18025\\Desktop\\肥鱼重工'
  ctx.emit('tools/change', {})
  await flush()
  assert.equal(agent.restricts.filter((item) => item !== 'lift').length, 2)
})