import test from 'node:test'
import assert from 'node:assert/strict'

import { classify, describeDecision } from '../lib/classify.js'
import { normalizeSettings } from '../lib/settings.js'

const defaults = normalizeSettings({}).settings

test('三档分类：技术词 → strong-tech', () => {
  const result = classify('这期 DeepSeek 插件讲得不错，代码也开源了吗？', defaults)
  assert.equal(result.category, 'strong-tech')
  assert.equal(result.bucket, 'strongTech')
  assert.equal(result.matched.type, 'keyword')
  assert.equal(result.matched.value, 'DeepSeek')
  assert.match(result.reason, /^keyword:/)
})

test('三档分类：肥鱼二创词 → fanwork', () => {
  const result = classify('鲸鱼娘今天又被按在铁盆里了哈哈哈', defaults)
  assert.equal(result.category, 'fanwork')
  assert.equal(result.bucket, 'fanwork')
  assert.ok(['肥鱼', '鱼娘', '鲸鱼娘', '铁盆'].includes(result.matched.value))
})

test('三档分类：都不命中 → unrelated 兜底', () => {
  const result = classify('这家火锅店排队两小时，值了', defaults)
  assert.equal(result.category, 'unrelated')
  assert.equal(result.matched, null)
  assert.equal(result.reason, 'default')
})

test('判定优先级：strong-tech 先于 fanwork，即使两个词都出现', () => {
  const result = classify('肥鱼这期 DeepSeek 模型评测有问题吗', defaults)
  assert.equal(result.category, 'strong-tech')
})

test('order 可改成 fanwork 优先', () => {
  const settings = normalizeSettings({ classify: { order: ['fanwork', 'strongTech', 'unrelated'] } }).settings
  const result = classify('肥鱼这期 DeepSeek 模型评测有问题吗', settings)
  assert.equal(result.category, 'fanwork')
})

test('可选正则命中，且按 pattern 记 matched', () => {
  const settings = normalizeSettings({
    classify: { fanwork: { keywords: [], patterns: ['鲸鱼.{0,2}娘', '鱼[八]股'] } },
  }).settings
  const result = classify('今天的鲸鱼小娘好可爱', settings)
  assert.equal(result.category, 'fanwork')
  assert.equal(result.matched.type, 'pattern')
  assert.equal(result.matched.value, '鲸鱼.{0,2}娘')
})

test('坏正则跳过并记 warning，不抛异常', () => {
  const settings = normalizeSettings({ classify: { fanwork: { keywords: [], patterns: ['[坏正则'] } } }).settings
  const warnings = []
  const result = classify('随便说点美食', settings, { warnings })
  assert.equal(result.category, 'unrelated')
  assert.equal(warnings.length, 1)
})

test('rules 字段（清单草案字段名）与 patterns 等价：字符串或数组都能用', () => {
  const asString = normalizeSettings({ classify: { strongTech: { keywords: [], rules: '大模型|DeepSeek' } } }).settings
  assert.equal(classify('这个 DeepSeek 有点东西', asString).category, 'strong-tech')

  const asArray = normalizeSettings({ classify: { fanwork: { keywords: [], rules: ['鲸鱼.{0,2}娘'] } } }).settings
  assert.equal(classify('鲸鱼小娘真可爱', asArray).category, 'fanwork')

  // rules 是正则源串，不是普通子串：'鱼娘' 配 '鲸鱼娘' 需要 .*
  const literal = normalizeSettings({ classify: { fanwork: { keywords: [], rules: '鱼娘' } } }).settings
  assert.equal(classify('鲸鱼小娘', literal).category, 'unrelated')
})

test('classify.default 可改：默认改成 strongTech 时兜底走强相关', () => {
  const settings = normalizeSettings({ classify: { default: 'strongTech' } }).settings
  const result = classify('今天天气不错', settings)
  assert.equal(result.category, 'strong-tech')
  assert.equal(result.reason, 'default')
})

test('关键词设置覆盖：只认自定义词，不再认内置词', () => {
  const settings = normalizeSettings({
    classify: { strongTech: { keywords: ['量子计算'] } },
  }).settings
  // 合并语义：用户 keywords 数组整体替换，所以 DeepSeek 不再命中
  assert.equal(classify('DeepSeek 真强', settings).category, 'unrelated')
  assert.equal(classify('量子计算真强', settings).category, 'strong-tech')
})

test('英文关键词不区分大小写', () => {
  const result = classify('deepseek 和 gpt 哪个好', defaults)
  assert.equal(result.category, 'strong-tech')
  assert.equal(result.matched.value, 'DeepSeek')
})

test('describeDecision 给出中文摘要', () => {
  const text = describeDecision(classify('鲸鱼娘好可爱', defaults))
  assert.match(text, /肥鱼二创/)
  assert.match(text, /keyword:/)
})

test('回归：出厂 fanwork 词表不含「摸鱼 / 鱼头 / 红鱼 / 鱼鱼」，普通评论判 unrelated', () => {
  for (const text of ['今天摸鱼', '鱼头汤真鲜', '红鱼真好看', '鱼鱼好可爱']) {
    assert.equal(classify(text, defaults).category, 'unrelated', `「${text}」不该判 fanwork`)
  }
  // 与肥鱼形象直接绑定的词仍然保留
  for (const text of ['肥鱼今天直播', '鲸鱼娘又被按铁盆了', '鱼八股收尾']) {
    assert.equal(classify(text, defaults).category, 'fanwork', `「${text}」应判 fanwork`)
  }
})

test('回归：收窄 strong-tech 词表，「模型 / 推理 / 量化」不再单独放行', () => {
  for (const text of ['这个手办模型真好看', '推理小说推荐一下', '量化投资靠谱吗']) {
    assert.equal(classify(text, defaults).category, 'unrelated', `「${text}」不该判 strong-tech`)
  }
  // 「大模型」这个完整词仍然保留
  assert.equal(classify('大模型推理速度如何', defaults).category, 'strong-tech')
})

test('英文短词走词边界：email 不命中，AI/API/Git/Rust 命中', () => {
  assert.equal(classify('这是我的 email 里的内容', defaults).category, 'unrelated')
  assert.equal(classify('detail 和 said 都不该命中', defaults).category, 'unrelated')
  for (const text of ['AI绘画真的好看', '这个 API 设计得不错', 'Git 的分支怎么用', 'Rust 写起来累吗']) {
    assert.equal(classify(text, defaults).category, 'strong-tech', `「${text}」应判 strong-tech`)
  }
})
