// 设置 → 肥鱼社交礼仪：小模型服务（启动/停止/计时）、启用改写器、视频策略。
// 纯手写客户端 chunk，格式与官方客户端插件一致；不需要构建。
window.__ModuleLoader__.load({
  id: 'dsh-feiyu-etiquette',
  factory(require) {
    const React = require('react')
    const { useEffect, useState } = React
    const h = React.createElement

    const API = '/dsh-feiyu-etiquette/api'

    const C = {
      text: 'var(--dsw-alias-label-primary, #e8e8ee)',
      sub: 'var(--dsw-alias-label-secondary, #b8b8c4)',
      faint: 'var(--dsw-alias-label-tertiary, #8d8d9c)',
      border: 'var(--dsw-alias-border-primary, rgba(255,255,255,.12))',
      bg: 'var(--dsw-alias-bg-secondary, #191920)',
      accent: 'var(--dsw-alias-brand-primary, #6aa9ff)',
      danger: 'var(--dsw-alias-state-error-primary, #ff6b6b)',
      ok: 'var(--dsw-alias-state-success-primary, #59d18b)',
      warn: 'var(--dsw-alias-state-warning-primary, #e8b84b)',
    }

    const S = {
      page: { maxWidth: '780px', color: C.text },
      lead: { fontSize: '12px', color: C.sub, lineHeight: 1.8, marginBottom: '14px' },
      card: { border: `1px solid ${C.border}`, borderRadius: '12px', padding: '14px', background: C.bg, marginBottom: '12px' },
      title: { fontSize: '13px', fontWeight: 700, color: C.text, marginBottom: '4px' },
      hint: { fontSize: '11px', color: C.faint, lineHeight: 1.7, marginBottom: '10px' },
      row: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' },
      lamp: (color) => ({ width: '9px', height: '9px', borderRadius: '50%', background: color, boxShadow: `0 0 8px ${color}`, display: 'inline-block' }),
      modeBtn: (on) => ({
        border: `1px solid ${on ? C.accent : C.border}`,
        background: on ? C.accent : 'transparent',
        color: on ? '#08111f' : C.text,
        borderRadius: '8px',
        padding: '6px 11px',
        fontSize: '12px',
        cursor: 'pointer',
        fontWeight: on ? 700 : 400,
      }),
      btn: { border: `1px solid ${C.border}`, background: 'transparent', color: C.text, borderRadius: '8px', padding: '7px 12px', fontSize: '12px', cursor: 'pointer' },
      primary: { border: `1px solid ${C.accent}`, background: C.accent, color: '#08111f', borderRadius: '8px', padding: '7px 14px', fontSize: '12px', cursor: 'pointer', fontWeight: 700 },
      note: { fontSize: '12px', color: C.ok, minHeight: '18px', lineHeight: 1.6 },
      error: { fontSize: '12px', color: C.danger, minHeight: '18px', lineHeight: 1.6 },
      warnText: { fontSize: '12px', color: C.warn, lineHeight: 1.6, marginTop: '6px' },
      status: { fontSize: '12px', color: C.sub, lineHeight: 1.7, marginBottom: '10px' },
      mono: { fontFamily: 'monospace', fontSize: '11px', color: C.faint },
    }

    async function api(path, options = {}) {
      const init = {
        method: options.method || 'GET',
        headers: { 'content-type': 'application/json' },
        cache: 'no-store',
      }
      if (options.body !== undefined) init.body = JSON.stringify(options.body)
      let response
      try {
        response = await fetch(`${API}${path}`, init)
      } catch {
        throw new Error('连不上肥鱼社交礼仪插件（插件可能没加载）')
      }
      const raw = await response.text().catch(() => '')
      let data = null
      try {
        data = raw ? JSON.parse(raw) : null
      } catch {
        throw new Error('后端返回的不是 JSON')
      }
      if (!data?.ok) throw new Error(data?.error || `请求失败 ${response.status}`)
      return data
    }

    const STATE_TEXT = {
      stopped: '未启动',
      starting: '启动中',
      ready: '已就绪',
      failed: '启动失败',
    }

    function seconds(ms) {
      return `${(Math.max(0, Number(ms) || 0) / 1000).toFixed(1)}s`
    }

    function Page() {
      const [settings, setSettings] = useState(null)
      const [service, setService] = useState({ state: 'stopped', elapsedMs: 0, model: '', error: '' })
      const [note, setNote] = useState('')
      const [error, setError] = useState('')
      const [busy, setBusy] = useState(false)

      const load = async () => {
        const data = await api('/settings')
        if (data.settings) setSettings(data.settings)
      }

      const refreshStatus = async () => {
        try {
          const data = await api('/service/status')
          setService(data)
        } catch {
          /* 轮询失败不打断页面，下一次再试 */
        }
      }

      useEffect(() => {
        load().catch((e) => setError(e.message))
        refreshStatus()
      }, [])

      useEffect(() => {
        // 启动中每 500ms 刷一次计时；其余状态低频刷新。
        const interval = service.state === 'starting' ? 500 : 2000
        const id = setInterval(refreshStatus, interval)
        return () => clearInterval(id)
      }, [service.state])

      const updateRewriter = (patch) => setSettings((current) => (current
        ? { ...current, rewriter: { ...current.rewriter, ...patch } }
        : current))
      const updateVideo = (patch) => setSettings((current) => (current
        ? { ...current, video: { ...current.video, ...patch } }
        : current))

      const startService = async () => {
        setError(''); setNote('')
        try {
          const data = await api('/service/start', { method: 'POST', body: {} })
          if (!data.ok) throw new Error(data.error || '启动失败')
          setNote('正在启动小模型……进度见上方状态灯，第一次加载可能要十几秒。')
          refreshStatus()
        } catch (e) {
          setError(e.message)
        }
      }

      const stopService = async () => {
        setError(''); setNote('')
        try {
          await api('/service/stop', { method: 'POST', body: {} })
          setNote('已停止小模型服务。')
          refreshStatus()
        } catch (e) {
          setError(e.message)
        }
      }

      const save = async () => {
        if (!settings) return
        setBusy(true); setError(''); setNote('')
        try {
          const data = await api('/settings', { method: 'POST', body: settings })
          if (data.settings) setSettings(data.settings)
          setNote('已保存并立即生效，不需要重启。')
        } catch (e) {
          setError(e.message)
        } finally {
          setBusy(false)
        }
      }

      if (!settings) {
        return h('div', { style: S.page },
          h('div', { style: S.lead }, error ? `加载失败：${error}` : '正在读取肥鱼社交礼仪设置……'),
          h('button', {
            type: 'button',
            style: S.btn,
            onClick: () => { setError(''); load().catch((e) => setError(e.message)) },
          }, '重试'),
        )
      }

      const state = service.state || 'stopped'
      const ready = state === 'ready'
      const starting = state === 'starting'
      const stopping = state === 'stopping'
      const lampColor = ready ? C.ok : starting || stopping ? C.warn : state === 'failed' ? C.danger : C.faint
      const statusText = ready
        ? `已就绪 ${seconds(service.elapsedMs)}`
        : starting
          ? `启动中 ${seconds(service.elapsedMs)}`
          : stopping
            ? '正在停止…'
            : state === 'failed'
              ? `启动失败：${service.error || '未知错误'}`
              : '未启动'
      const rewriterEnabled = settings.rewriter?.enabled === true
      const relevantPolicy = settings.video?.relevantPolicy || 'allow'
      const unrelatedPolicy = settings.video?.unrelatedPolicy || 'block'
      const autoStart = settings.service?.autoStart !== false
      const idleStopAfterMs = Number(settings.service?.idleStopAfterMs) || 0
      const idleText = !autoStart
        ? '按需自动启动已关闭：需要先在设置页手动启动服务，否则二创评论会被 block。'
        : idleStopAfterMs > 0
          ? `按需自动启停：改写时自动启动，空闲 ${(idleStopAfterMs / 1000).toFixed(0)}s 后停止。`
          : '按需自动启停：改写时自动启动，改完立即停止（默认，省显存）。'

      return h('div', { style: S.page },
        h('div', { style: S.title }, '肥鱼社交礼仪'),
        h('div', { style: S.lead },
          '仅 B 站巡游鱼工作区（bili-mode）生效：其他工作区里工具被隐藏，设置页仍可打开。'),
        h('div', { style: S.lead },
          '评论发出去之前先判断。勾选启用后，改写时自动按需启动小模型、用完自动停（省显存）；也可以先手动启动，看到「已就绪」再勾选。'),

        h('div', { style: S.card },
          h('div', { style: S.title }, '小模型服务'),
          h('div', { style: S.status },
            h('span', { style: { ...S.row, display: 'inline-flex', gap: '7px' } },
              h('span', { style: S.lamp(lampColor) }),
              h('span', null, statusText),
            ),
          ),
          h('div', { style: S.hint },
            '固定目录：launcher/llama-server.exe + models/*.gguf（默认 Qwen3 压缩版）。模型文件名在 service.modelFile 里改。'),
          h('div', { style: S.row },
            h('button', {
              type: 'button',
              style: S.primary,
              disabled: busy || ready || starting,
              onClick: startService,
            }, starting ? '启动中…' : '启动服务'),
            h('button', {
              type: 'button',
              style: S.btn,
              disabled: busy || state === 'stopped',
              onClick: stopService,
            }, '停止服务'),
          ),
          service.model ? h('div', { style: { ...S.mono, marginTop: '8px' } }, `模型：${service.model}`) : null,
        ),

        h('div', { style: S.card },
          h('div', { style: S.title }, '启用改写器'),
          h('div', { style: S.hint },
            '开启后，二创评论必须经小模型改写才放行；小模型没启动、超时、输出不合格时一律 block。'),
          h('div', { style: S.row },
            h('label', { style: { ...S.row, cursor: 'pointer', fontSize: '12px' } },
              h('input', {
                type: 'checkbox',
                checked: rewriterEnabled,
                disabled: busy,
                onChange: (e) => updateRewriter({ enabled: e.target.checked }),
              }),
              h('span', null, rewriterEnabled ? '已启用' : '未启用（默认）'),
            ),
          ),
          rewriterEnabled
            ? h('div', { style: { ...S.hint, marginTop: '8px', marginBottom: 0 } }, idleText)
            : null,
          rewriterEnabled && !ready && autoStart === false
            ? h('div', { style: S.warnText }, '已关闭按需自动启动：请先手动启动服务，看到「已就绪」后再使用。')
            : null,
          rewriterEnabled && !ready && autoStart !== false
            ? h('div', { style: { ...S.hint, marginTop: '8px', marginBottom: 0 } }, '按需自动启停已开启：改写时会自动拉起小模型（首次启动通常几秒），用完自动停；只有启动失败/超时才闭嘴。')
            : null,
        ),

        h('div', { style: S.card },
          h('div', { style: S.title }, '视频策略'),
          h('div', { style: S.hint },
            `相关视频：${relevantPolicy === 'block' ? '全部闭嘴（不分类、不调模型）' : '按评论三档处置'}。无关视频：${unrelatedPolicy === 'allow' ? '技术/二创闭嘴，只有无关评论强制改写' : '全部闭嘴（不分类、不调模型）'}。`),
          h('div', { style: { ...S.row, marginBottom: '10px' } },
            h('span', { style: { ...S.hint, marginBottom: 0, minWidth: '84px' } }, '相关视频'),
            h('button', {
              type: 'button', style: S.modeBtn(relevantPolicy === 'allow'),
              onClick: () => updateVideo({ relevantPolicy: 'allow' }),
            }, '允许评论（默认）'),
            h('button', {
              type: 'button', style: S.modeBtn(relevantPolicy === 'block'),
              onClick: () => updateVideo({ relevantPolicy: 'block' }),
            }, '全部闭嘴'),
          ),
          h('div', { style: S.row },
            h('span', { style: { ...S.hint, marginBottom: 0, minWidth: '84px' } }, '无关视频'),
            h('button', {
              type: 'button', style: S.modeBtn(unrelatedPolicy === 'block'),
              onClick: () => updateVideo({ unrelatedPolicy: 'block' }),
            }, '全部闭嘴（默认）'),
            h('button', {
              type: 'button', style: S.modeBtn(unrelatedPolicy === 'allow'),
              onClick: () => updateVideo({ unrelatedPolicy: 'allow' }),
            }, '允许评论（必须改写）'),
          ),
        ),

        h('div', { style: S.row },
          h('button', { type: 'button', style: S.primary, disabled: busy, onClick: save }, busy ? '保存中…' : '保存'),
        ),
        h('div', { style: S.note }, note),
        h('div', { style: S.error }, error),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'feiyu-etiquette',
          order: 75,
          label: () => '肥鱼社交礼仪',
        }, Page))
      },
    }
  },
})
