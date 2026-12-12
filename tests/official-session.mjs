/**
 * 官方 SessionStore 的取法（测试共用）。
 *
 * dsh 0.3.0 起 `@deepseek-ai/dsh-session` 变成纯库：`ctx.sessions` 的插件与 `SessionStore`
 * 类都搬到了 `@deepseek-ai/dsh-session-store`；0.2.x 里它们还是 `dsh-session` 的默认导出。
 * 建会话的流程也变了：0.3.0 删掉 `sessions.create`，改成 data → `sessions.prepare` → enter。
 * 这里一次兼容两种，脚本只管 `import { mountSessionStore, createSession } from './official-session.mjs'`。
 *
 * @module tests/official-session
 */

/** 先试新包，没有就退回老包；两个都没有说明环境没搭对。 */
const storeModule = await import('@deepseek-ai/dsh-session-store').catch(() => import('@deepseek-ai/dsh-session'))

export const SessionStore = storeModule.default

/**
 * 在真 Context 上挂一份「能建会话」的组合。
 *
 * 0.3.0 的 SessionStore 注入 `sessionData`，没有 provider 时一直等（服务不激活）；
 * provider 用官方的 persisted 实现（会话只留在内存里，够测试用）。0.2.x 没有这两件事。
 *
 * @default meta = { cwd: process.cwd() }
 * @param {object} root - cordis Context。
 * @returns {Promise<void>} 挂完为止。
 */
export async function mountSessionStore(root) {
  try {
    const { default: PersistedSessionDataService } = await import('@deepseek-ai/dsh-session-data-persisted')
    await root.plugin(PersistedSessionDataService)
    await root.plugin(SessionStore)
  } catch {
    // 0.2.x：SessionStore 自带内存数据层，直接挂就行。
    await root.plugin(SessionStore)
  }
}

/**
 * 造一个新会话（两种版本都能用）。
 *
 * @default meta = { cwd: process.cwd() }
 * @param {object} root - 已经挂好存储的 Context。
 * @param {string} id - 会话 id。
 * @param {object} [meta] - 会话存储元数据（一般只要 cwd）。
 * @returns {Promise<object>} 已进入存储的 Session。
 */
export async function createSession(root, id, meta = { cwd: process.cwd() }) {
  // 0.2.x：SessionStore.create 一步到位。
  if (typeof root.sessions.create === 'function') return root.sessions.create(id, { meta })
  // 0.3.0：数据 → 由 Store 拥有的 Session → 进入 → 公告 → 落一次盘。
  const data = await root.sessionData.create(id, meta)
  const session = root.sessions.prepare(data, { mode: 'create' })
  root.sessions.enter(session)
  root.sessions.announce(session)
  await root.sessions.flush(session)
  return session
}
