/**
 * 「这次请求会走哪条模型路由」的唯一判据。
 *
 * 为什么不能只看 `session.requestContext()`：它是**最近一次已提交请求**的路由。
 * 而 `agent/pre-step` 与 section 求值都发生在这一步的路由解析之前（官方 agent loop 的顺序是
 * 「组装 system → agent/pre-step → agent/request → request/header」），所以用户在下拉里换了模型后，
 * 我们读到的还是上一个模型 —— 结果就是「配给 A 的组」被打进 B 的第一次请求里。
 *
 * 官方真正的判据是**模型选择投影**（`ctx.sessionProjections` 的 `modelSelection` 单元）：
 * - 待生效（0.2.x 的 `pending` / 0.3.0 的 `next`）：用户刚点、还没发出去的那个；
 * - `lastUsed`：已经发出去过的最后一条路由。
 * 官方 `dsh-agent` 的 `installModelSelection` 用的就是同一份状态，所以插件命中哪个模型 == 实际走哪个模型。
 *
 * 读法要跨两个版本：dsh 0.3.0 起注册表的公开面是 `getProjections(session, [key])`（快照的 `values`），
 * 0.2.x 是两参的 `stateOf(session, key)`；两个都试，见 `selectionStateOfSession`。
 *
 * 拿不到投影（headless 之类的组合没挂这个单元）时退回到「最近提交的请求 → agent 建立时的路由」，
 * 与改动前行为一致，不会更糟。
 *
 * @module dsh-prompt-inject/modelRoute
 */

import { modelKeyOf } from './groupResolver.js'

/** 官方模型选择投影的键（由 `@deepseek-ai/dsh-api-session-controller` 注册）。 */
export const MODEL_SELECTION_KEY = 'modelSelection'

/**
 * 取一个官方服务，取不到就当没有。
 * @param {object | undefined} ctx - 插件上下文。
 * @param {string} name - 服务名。
 * @returns {any} 服务或 undefined。
 */
function serviceOf(ctx, name) {
  try {
    return ctx?.get?.(name)
  } catch {
    return undefined
  }
}

/**
 * 从投影状态里取路由明细：待生效的优先，其次 `lastUsed`，最后才认「直接给 provider/model」。
 *
 * 字段名跨了两个版本：0.2.x 叫 `pending`，0.3.0 改叫 `next`（含义一样：下一次模型请求要用的那一条，
 * 用户刚点下拉、还没发出去时就能读到；为 null 表示沿用 Agent 初始选项）。
 * 两个都认，谁有值用谁；不认字段名的话换模型后的第一次请求会退回 `lastUsed`，也就是原 bug。
 *
 * 最后那个「直接给 provider/model」是给精简视图兜底的：只要它还带着路由，就当当前路由用；
 * 认不出就返回 null，交给 `routeOfAgent` 的回退链。
 *
 * @param {{ pending?: object | null, next?: object | null, lastUsed?: object | null, provider?: string, model?: string } | undefined} state - 投影状态或视图。
 * @returns {{ provider: string, model: string } | null} 路由；什么都认不出给 null。
 */
export function routeOfSelection(state) {
  if (state === undefined || state === null || typeof state !== 'object') return null
  const pending = state.pending ?? state.next
  if (modelKeyOf(pending?.provider, pending?.model) !== null) return { provider: pending.provider, model: pending.model }
  const lastUsed = modelKeyOf(state.lastUsed?.provider, state.lastUsed?.model)
  if (lastUsed !== null) return { provider: state.lastUsed.provider, model: state.lastUsed.model }
  const direct = modelKeyOf(state.provider, state.model)
  if (direct !== null) return { provider: state.provider, model: state.model }
  return null
}

/**
 * 从投影状态里取模型键：待生效的（`pending` / `next`）优先，其次 `lastUsed`。
 * @param {{ pending?: object | null, next?: object | null, lastUsed?: object | null } | undefined} state - 投影状态或视图。
 * @returns {string | null} 模型键；都空给 null。
 */
export function modelKeyOfSelection(state) {
  const route = routeOfSelection(state)
  return route === null ? null : modelKeyOf(route.provider, route.model)
}

/**
 * 读一份「模型选择」状态：先试 dsh 0.3.0 的读法，再退回 0.2.x 的读法。
 *
 * 0.3.0 起注册表公开面只有 `getProjections(subject, keys?)`（快照的 `values` / `meta`），
 * 原来那个两参的 `stateOf(session, key)` 没有了；0.2.x 正好相反，只有 `stateOf`。
 * 两个都试，谁给东西用谁；单元没注册、会话形状不对、抛错，一律当没有，交给回退链。
 *
 * @param {object | undefined} ctx - 插件上下文。
 * @param {object | undefined} session - 会话。
 * @returns {object | undefined} 投影状态或视图；拿不到给 undefined。
 */
export function selectionStateOfSession(ctx, session) {
  const projections = serviceOf(ctx, 'sessionProjections')
  if (projections === undefined || projections === null) return undefined
  // 0.3.0：只要这一个键，顺带只算这个单元。
  if (typeof projections.getProjections === 'function') {
    try {
      const snapshot = projections.getProjections(session, [MODEL_SELECTION_KEY])
      const state = snapshot?.values?.[MODEL_SELECTION_KEY]
      if (state !== undefined) return state
    } catch {
      // 单元没注册、或会话不是这一版认得的形状：接着试下一种读法。
    }
  }
  // ≤0.2.x：注册表上的两参 stateOf。
  if (typeof projections.stateOf === 'function') {
    try {
      return projections.stateOf(session, MODEL_SELECTION_KEY)
    } catch {
      return undefined
    }
  }
  return undefined
}

/**
 * 这个会话「接下来这次请求」的路由明细。
 * @param {object | undefined} ctx - 插件上下文。
 * @param {object | undefined} session - 会话。
 * @returns {{ provider: string, model: string } | null} 路由；没有投影或投影里没东西给 null。
 */
export function routeOfSession(ctx, session) {
  if (session === undefined || session === null) return null
  return routeOfSelection(selectionStateOfSession(ctx, session))
}

/**
 * 这个会话「接下来这次请求」的模型键。
 * @param {object | undefined} ctx - 插件上下文。
 * @param {object | undefined} session - 会话。
 * @returns {string | null} 模型键；没有投影或投影里没东西给 null。
 */
export function modelKeyOfSession(ctx, session) {
  const route = routeOfSession(ctx, session)
  return route === null ? null : modelKeyOf(route.provider, route.model)
}

/**
 * 当前 agent 的路由明细：投影 → 最近提交的请求 → agent 建立时的路由。
 * @param {object | undefined} ctx - 插件上下文。
 * @param {object | undefined} agent - 当前 agent。
 * @returns {{ provider: string, model: string } | null} 路由，取不到给 null。
 */
export function routeOfAgent(ctx, agent) {
  if (agent === undefined || agent === null) return null
  const projected = routeOfSession(ctx, agent.session)
  if (projected !== null) return projected
  const route = agent.session?.requestContext?.()
  if (modelKeyOf(route?.provider, route?.model) !== null) return { provider: route.provider, model: route.model }
  if (modelKeyOf(agent.options?.provider, agent.options?.model) !== null) return { provider: agent.options.provider, model: agent.options.model }
  return null
}

/**
 * 当前 agent 的模型键：投影 → 最近提交的请求 → agent 建立时的路由。
 * @param {object | undefined} ctx - 插件上下文。
 * @param {object | undefined} agent - 当前 agent。
 * @returns {string | null} 模型键，取不到给 null。
 */
export function modelKeyOfAgent(ctx, agent) {
  const route = routeOfAgent(ctx, agent)
  return route === null ? null : modelKeyOf(route.provider, route.model)
}

/**
 * 组装 system 提示词时用的模型键。
 * 这次组装的变量里已经带着官方快照（`installModelSelection` 写进去的 provider / model），
 * 它比任何回退都准，有就用它。
 *
 * @param {object | undefined} ctx - 插件上下文。
 * @param {object | undefined} agent - 组装上下文里的 agent。
 * @param {object | undefined} assembled - 组装结果（带 `variables`）。
 * @returns {string | null} 模型键，取不到给 null。
 */
export function modelKeyOfAssembly(ctx, agent, assembled) {
  const variables = assembled?.variables
  const fromAssembly = modelKeyOf(variables?.provider, variables?.model)
  if (fromAssembly !== null) return fromAssembly
  return modelKeyOfAgent(ctx, agent)
}
