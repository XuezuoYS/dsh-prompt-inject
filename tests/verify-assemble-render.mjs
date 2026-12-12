// 端到端（真官方 SystemPrompt）：插件改写的段交给官方渲染器后，`{{字段}}` 的落位与不炸的行为。
//
// 这一份是**真集成**：真 `@deepseek-ai/dsh-system-prompt` 服务 + 真 `renderPrompt`，不是假 ctx。
// 官方插值器遇到未注册的变量会直接抛错，所以这段必须真跑一遍。
//
// 配置用 v2 的 groups：一个组里的位置块就是这次要注入的文本。
//
// 用法：node tests/verify-assemble-render.mjs（需要官方包，见 tests/README.md）
import { Context } from '@deepseek-ai/cordis'
import SystemPrompt, { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import { emptyPositions } from '../lib/groupConfig.js'
import { registerSystemSections } from '../lib/systemSections.js'

const results = []
const check = (name, ok, detail) => {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : ` — ${detail}`}`)
}

/**
 * 造一个完整组：没给的位置补默认块。
 * @param {string} id - 组 id。
 * @param {string} name - 组名。
 * @param {Record<string, { enabled: boolean, text: string }>} [positions] - 要覆盖的位置块。
 * @returns {object} 组。
 */
const group = (id, name, positions = {}) => ({
  id,
  name,
  enabled: true,
  models: { all: true, list: [] },
  positions: { ...emptyPositions(), ...positions },
})

// 0.2.0 桌面部署的人设原文就长这样；0.2.1 起官方 `personaSuffix` 默认是空串（工作目录改由
// runtime context 下发），官方 agent loop 也只注册 provider / model 两个变量。这里仍按老形状
// 搭一份——它比 0.2.1 的真部署更严格，用来证明「插件不碰官方段时，官方插值器照常工作」。
const PERSONA_PREFIX = 'You are a coding agent powered by the {{model}} model.'
const PERSONA_SUFFIX = 'Your working directory is {{cwd}}.'

/**
 * 造一个挂好 SystemPrompt 的根。
 *
 * dsh 0.3.0 起 SystemPrompt 把「系统指令按来源增量更新」的准入状态注册到 `sessionProjections`，
 * 没有 provider 时服务不会激活（`root.systemPrompt` 直接是 undefined）。0.2.x 没有这两个包，
 * 静态 import 会让整份脚本起不来，所以按需动态引入、失败就跳过。
 *
 * @param {object} options - SystemPrompt 的构造选项。
 * @returns {Promise<object>} 挂好的根。
 */
async function mountSystemPrompt(options) {
  const root = new Context()
  try {
    const [{ default: PersistedSessionDataService }, { default: SessionProjectionRegistry }] = await Promise.all([
      import('@deepseek-ai/dsh-session-data-persisted'),
      import('@deepseek-ai/dsh-session-projection'),
    ])
    await root.plugin(PersistedSessionDataService)
    await root.plugin(SessionProjectionRegistry)
  } catch {
    // 0.2.x：SystemPrompt 不依赖这两个服务。
  }
  await root.plugin(SystemPrompt, options)
  return root
}

const root = await mountSystemPrompt({
  personaPrefix: PERSONA_PREFIX,
  personaSuffix: PERSONA_SUFFIX,
  includeHarnessIdentity: true,
})

// 0.2.0 的官方 agent loop 注册了这三个变量（0.2.1 只剩 provider / model）；这里照抄一份，
// 值都从 assemble 的 context.agent 上取。
root.systemPrompt.variable('provider', (context) => context.agent?.options.provider)
root.systemPrompt.variable('model', (context) => context.agent?.options.model)
root.systemPrompt.variable('cwd', (context) => context.agent?.session.header.cwd)

const groups = [
  group('g1', '组 1', {
    'system.beforeTools': { enabled: true, text: '工具说明之前 @ {{cwd}}（{{model}}）' },
    'system.personaHead': { enabled: true, text: '头：{{model}} / {{provider}}' },
    'system.personaTail': { enabled: false, text: '' },
    'system.middle': { enabled: true, text: '拼错的 {{modle}} 与中文 {{中文}} 都原样' },
  }),
]
const readConfig = async () => ({ revision: 1, groups })
registerSystemSections(root, readConfig, () => {})
await new Promise((resolve) => setTimeout(resolve, 0))

const agent = {
  options: { provider: 'deepseek-account', model: 'deepseek-flash' },
  session: { header: { cwd: 'D:\\repo' } },
}

// ---------- 有 agent：官方渲染器真跑一遍 ----------
const assembly = await root.systemPrompt.assemble({ agent })
const prompt = renderPrompt(assembly)
check('中间锚点里的 {{cwd}} / {{model}} 落位', prompt.includes('工具说明之前 @ D:\\repo（deepseek-flash）'), prompt.slice(0, 400))
check('改写的官方头里 {{model}} / {{provider}} 落位', prompt.includes('头：deepseek-flash / deepseek-account'))
check('没配改写的官方尾仍由官方自己渲染（{{cwd}} 不能留成字面）', prompt.includes('Your working directory is D:\\repo.'))
check('认不出的字段与中文花括号原样留在正文里', prompt.includes('拼错的 {{modle}} 与中文 {{中文}} 都原样'))
check('整篇提示词里没有残留的可渲染变量（除了故意留的那两处）', (prompt.match(/\{\{/g) ?? []).length === 2, JSON.stringify(prompt.match(/\{\{[^}]*\}\}/g)))

const ourSections = assembly.sections.filter((section) => section.name.startsWith('prompt-inject:') || section.name === 'deployment:persona-prefix')
check('插件碰过的段都标了 interpolate=false', ourSections.every((section) => section.interpolate === false), ourSections.map((section) => `${section.name}:${section.interpolate}`).join(', '))
const officialTail = assembly.sections.find((section) => section.name === 'deployment:persona-suffix')
check('官方自己的段没被标 interpolate=false（它还要靠官方插值）', officialTail.interpolate === undefined && officialTail.text === PERSONA_SUFFIX)

// ---------- 没 agent（标题/摘要这类内部调用）：不能炸，占位符原样留着 ----------
const bare = await root.systemPrompt.assemble({})
check('没有 agent 时插件渲染的段把没有值的字段原样留着', bare.sections.find((section) => section.name === 'prompt-inject:beforeTools')?.text === '工具说明之前 @ {{cwd}}（{{model}}）', bare.sections.find((section) => section.name === 'prompt-inject:beforeTools')?.text)
check('没有 agent 时官方段原样返回', bare.sections.find((section) => section.name === 'deployment:persona-suffix')?.text === PERSONA_SUFFIX)

// ---------- 全都不配（零组）：system 与装插件前逐字一致 ----------
const plain = await mountSystemPrompt({ personaPrefix: PERSONA_PREFIX, personaSuffix: PERSONA_SUFFIX })
plain.systemPrompt.variable('model', (context) => context.agent?.options.model)
plain.systemPrompt.variable('cwd', (context) => context.agent?.session.header.cwd)
registerSystemSections(plain, async () => ({ revision: 1, groups: [] }), () => {})
await new Promise((resolve) => setTimeout(resolve, 0))
const untouched = renderPrompt(await plain.systemPrompt.assemble({ agent }))
check('零组时，官方头尾逐字保留', untouched.includes(PERSONA_PREFIX.replace('{{model}}', 'deepseek-flash')) && untouched.includes(PERSONA_SUFFIX.replace('{{cwd}}', 'D:\\repo')), untouched)

// ---------- 0.2.1 的真实形状：官方 persona 尾默认空串、只注册 provider / model ----------
// 尾段仍由 SystemPrompt 构造函数注册（只是文本为 ''），所以插件配了 `system.personaTail`
// 必须还能把它改写成非空；不配则整段被官方 renderPrompt 丢掉，历史行为不变。
const nextShape = await mountSystemPrompt({ personaPrefix: PERSONA_PREFIX, personaSuffix: '' })
nextShape.systemPrompt.variable('provider', (context) => context.agent?.options.provider)
nextShape.systemPrompt.variable('model', (context) => context.agent?.options.model)
const tailGroups = [group('g1', '组 1', { 'system.personaTail': { enabled: true, text: '尾巴：{{model}} @ {{cwd}}' } })]
registerSystemSections(nextShape, async () => ({ revision: 1, groups: tailGroups }), () => {})
await new Promise((resolve) => setTimeout(resolve, 0))
const nextAssembly = await nextShape.systemPrompt.assemble({ agent })
const nextPrompt = renderPrompt(nextAssembly)
check('0.2.1 形状：官方尾为空时，配了 system.personaTail 仍能落位', nextPrompt.includes('尾巴：deepseek-flash @ D:\\repo'), nextPrompt)
check('0.2.1 形状：没有官方 cwd 变量时，插件从 agent 上取值渲染', !nextPrompt.includes('{{cwd}}') && !nextPrompt.includes('{{model}}'))
check('0.2.1 形状：改写出来的段仍标 interpolate=false', nextAssembly.sections.find((section) => section.name === 'deployment:persona-suffix')?.interpolate === false)

// ---------- 两个组同一个位置：按组顺序拼接、空行连接 ----------
const twoGroupRoot = await mountSystemPrompt({ personaPrefix: PERSONA_PREFIX, personaSuffix: PERSONA_SUFFIX })
twoGroupRoot.systemPrompt.variable('model', (context) => context.agent?.options.model)
const twoGroups = [
  group('g1', '组 1', { 'system.beforeTools': { enabled: true, text: '第一组 {{model}}' } }),
  group('g2', '组 2', { 'system.beforeTools': { enabled: true, text: '第二组 {{model}}' } }),
]
registerSystemSections(twoGroupRoot, async () => ({ revision: 1, groups: twoGroups }), () => {})
await new Promise((resolve) => setTimeout(resolve, 0))
const twoAssembly = await twoGroupRoot.systemPrompt.assemble({ agent })
check('两个组同一位置按组顺序、空行拼接', twoAssembly.sections.find((section) => section.name === 'prompt-inject:beforeTools')?.text === '第一组 deepseek-flash\n\n第二组 deepseek-flash', twoAssembly.sections.find((section) => section.name === 'prompt-inject:beforeTools')?.text)

const failed = results.filter((item) => item.ok !== true)
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) {
  console.log('失败项：')
  for (const item of failed) console.log('  - ' + item.name)
  process.exitCode = 1
}
