# 注入位置

相关：[injectFormat.md](injectFormat.md)（注入格式）、[injectScopeAndSetting.md](injectScopeAndSetting.md)（组与作用域）、[settingGUI.md](settingGUI.md)（设置界面）。

## 注入点

每个组在每个注入点各有一个输入块。同一个位置，所有「组启用 + 作用域命中 + 位置启用 + 文字非空」的组按组顺序用空行拼起来；一份都没有就是空，不注入。组怎么配、顺序怎么排，见 [injectScopeAndSetting.md](injectScopeAndSetting.md)。

| 注入点 | 位置 | 官方锚点 | 实现 | 语义 |
| --- | --- | --- | --- | --- |
| `user.prefix` | 用户输入之前 | 无（DSH 没有这个概念，本插件加的） | `agent/pre-step` 插一条独立 user 消息 | 插入 |
| `user.suffix` | 用户输入之后 | 同上 | 同上 | 插入 |
| `system.personaHead` | system 头 | `deployment:persona-prefix`（order 0） | 全局 `system-prompt/assemble` 监听器改写这一段文本 | **替换**官方头 |
| `system.beforeTools` | 工具说明之前 | order 950 | 全局 `section()` + 函数式 `text` | 插入新段 |
| `system.afterTools` | 工具说明之后 | order 3050 | 同上 | 插入新段 |
| `system.middle` | 结构化输出之前 | order 9800 | 同上 | 插入新段 |
| `system.personaTail` | system 尾 | `deployment:persona-suffix`（order 10200） | 同头，改写这一段 | **替换**官方尾 |
| `system.last` | system 最末尾（persona 尾之后） | order 10300 | 全局 `section()` + 函数式 `text` | 插入新段 |

**上面这张表的顺序就是它们在 system 里出现的先后**（设置页组内的位置也按这个顺序排，头与尾不挨着）。

两种语义分得很清楚：

- **替换**（头 / 尾）：官方 `deployment:persona-prefix` 段本来就是 deployment 的 persona 配置，插件不改注册、只在 `system-prompt/assemble` 里把已有那一段的文本换掉。没配就原样返回（官方默认）。
- **插入**（4 个中段）：官方没有对应段落，插件用全局 `systemPrompt.section({ name: 'prompt-inject:xxx', order })` 新加一段，落在指定段位。不配（解析出空串）时该段会被官方渲染丢掉，等于不存在。

所以「替换」不会让官方段消失、也不会多出重复段；「插入」不会覆盖任何官方段。

system 段位参照（挑 order 时看）：

| order | 段 |
| --- | --- |
| -1000 | `harness:identity` |
| **0** | `deployment:persona-prefix`（官方头） |
| 500 / 600 / 800 / 900 | plan / team / ptc / 文件引用 |
| 1000–3000 | 各工具说明 |
| 3100 / 5000 | MCP / 工具 SDK |
| 9000 / 9900 / 10000 / 10100 | 交付物 / 结构化输出 / 源码路径 / Web 端 |
| **10200** | `deployment:persona-suffix`（官方尾） |

## 用户前置词 / 后置词

- 一轮只注入一次：`agent/pre-step` 认领到 `source.kind === "user"` 的消息时，在它前后各插一条独立 user 消息；
  `source.kind` 用自己的名字（不能是 `user`，否则会被画成用户气泡）。
- **整轮保持**：工具循环的后续请求不新增注入，本轮那份继续留在历史里。
- **永久保留**：注入之后就再也不动它——不再用 `surfaceOp.replace` 把「前缀 + 原文 + 后缀」压回原文，也不会清除。
  注入消息就作为普通上下文块留在会话历史里，一轮轮累积。
- **代价**：上一轮的后置词会留在下一轮上下文里，夹在上一轮原文与下一轮输入之间，模型会当成「用户又补充了一句」。
  这是有意保留注入换来的，属正常现象，不是 bug。
- 触发条件：认领到用户消息 → 只注入，不做还原；没有用户消息（工具循环的续跑）→ 什么都不做。
- 用户那条消息本身**不改**（它是聊天记录的真源），前后缀必须是独立消息。
- 只剩一处历史包袱：老版本留在历史里的空占位节点（`prompt-inject` 且内容为空）**删不掉，也不去动它**。
  dsh-session 的 surface 只有 `append` 与 `{ op: 'replace', startSeq, endSeq }` 两种 op，replace 是
  「一段节点换成一个节点」，节点数不会因此变少，删除节点没有 API。这些空占位只是模型历史里一条空的
  user 消息（DeepSeek adapter 会跳过，别的 adapter 不保证），新版本也不会再产生新的。（老代码曾用不存在的
  `op: 'remove'` 去清，被 try/catch 吞成每轮一条 warn，已下线。）

到 provider 那边，连续的 user 消息会被 DeepSeek adapter 合并成一条 `{前置词}原文{后置词}`；pi-ai 那类不合并，是三条。

## system 头与尾（替换官方段）

官方把 persona 头尾当**一个配置对**（同一行插件同时管两头）提供，但本插件里它们是**两个并列位置** `system.personaHead` 与 `system.personaTail`，每个组各有一块文字，不需要用户理解「二合一」这种说法：

- 落地：所有组在头部拼出来的文字非空，就改写 `deployment:persona-prefix` 的文本；尾部同理改写 `deployment:persona-suffix`。拼出来是空串的那一侧**不动**（保留官方默认）。0.2.1 起官方尾默认就是空串，所以「尾部」基本等于纯新增，但语义仍是替换。
- **不能**自己注册 `deployment:persona-prefix` / `-suffix`：桌面的 agent preset 已经挂了官方 persona 行，同一作用域重名注册会被**静默拒绝**（插件 fiber 进失败态，不抛错）——所以只能「替换已有段的文本」，不能「插入同名段」。
- 改写放在 `system-prompt/assemble` 里，按 `context.agent` 取该会话与模型的组配置，改完立刻生效。

## 约束

- DSH 的 system 是 surface 第 0 节点的 `system/message`，不是请求字段；请求级 `system` 官方禁止（`request/header` 带 `header.system` 直接抛错）。
- `agent/pre-step` 每个 step 都触发（工具循环里也触发），必须自己判断是不是用户轮。
- 段文本里的 `{{字段}}` 由插件渲染（字段表与语义见 [injectFormat.md](injectFormat.md) 的「模板字段」），渲染完标 `interpolate: false`，官方插值器不会碰到我们注入的文本；**没配改写的那一侧官方段原样不动**，它自己的插值照旧归官方（0.2.1 官方只注册 `provider` / `model` 两个变量）。
- 消息落库只发生在本步第一次尝试，流失败重试不会重复注入。
- `order` 必须是有限数；段文本里写未注册的 `{{变量}}` 渲染时报错，要写字面 `{{` 用 `interpolate: false`。
- 同一作用域内重名段 / context / 变量会抛错；子作用域同名覆盖父作用域。
- 空段会被官方丢掉，各段用空行连接。
- 插件里的 `@deepseek-ai/*` 导入要声明成 `peerDependencies`；装成本地依赖会变成两份模块，`instanceof` 和模块私有 WeakSet 都会失效。

## 背景资料

这一节记「为什么这么设计」，想动注入机制前先读这里。调研对象是 DSH 0.2.0-rc.2 的发行包
（官方代码打进 `app.asar`，抽包手法见 [tests/README.md](../tests/README.md) 第二节）。

### 四个决定架构的事实

1. **模型看到的东西 100% 由会话日志推导。** agent loop 每个 step 按 surface 节点顺序取消息；
   loop 请求对象被官方深冻结、只读。→ 想改模型看到的内容，只能改日志，不能改请求。
2. **聊天记录只认 append。** 可见 surface 会遮住被替换的区间，官方原话「append 事件才是聊天记录的真源，
   替换副本只留在模型侧」。→ 用户那条消息永远不动，注入只能是独立消息。
3. **客户端按 `source.kind` 决定怎么画。** 只有 `kind === "user"` 才画成用户气泡，其它一律画成带标签的上下文行。
   → 注入消息的 kind 用自己的名字，不会污染用户气泡。
4. **append 不可重入。** `Session.append` 期间再 append 直接抛错，而 `session/event` 是在 append 内部同步发出的。
   → 「落库后立刻补一条替换」做不到，前后缀必须是两条独立消息。

### 备选路线（user 前后缀当初怎么选的）

R1 = 当前轮 wire 上前后缀贴着原文；R2 = 历史里只有本轮带前后缀；R3 = UI 永远显示原文。

| 路线 | 做法 | R1 | R2 | R3 | 结论 |
| --- | --- | --- | --- | --- | --- |
| A 请求层改写 | `llm/stream` 里另造请求重发 | ✓ | ✓ | ✓ | 不采用：loop 请求只读是官方明规，还得自防重入、自判 loop 请求（判据是模块私有 WeakSet），跨版本最容易碎 |
| B 日志注入 | `agent/pre-step` 插独立消息 | ✓ | ✓ | △ 历史里留上下文卡片 | **采用**：全官方 API，跨版本风险低 |
| C 只注入不还原 | 官方 `systemPrompt.context` 的做法 | ✓ | ✗ | △ | 不采用：历史会一直累积前后缀 |

R3 的 △ 是路线 B 的已知代价：聊天记录里每轮多两张 `prompt-inject` 上下文卡片，替换删不掉。
（2026-10-12 起「自动还原」整体下线、注入永久保留，见上文「用户前置词 / 后置词」。）

### 关键实测结论（真官方包上验过）

- 同一作用域重名注册官方 persona 段会被**静默拒绝**（fiber 进失败态不抛错），桌面 preset 又本来就挂了官方
  persona 行 → persona 头尾只能改写已有段，不能重名注册。
- 行插件挂载是**异步**的（约一 tick 后才生效）→ 段注册走全局 `section()` + 函数式 `text`，
  在 `system-prompt/assemble` 里按 `context.agent` 区分会话与模型，不按 agent 挂。
- 作用域 ctx 上不能直接调 `agentCtx.systemPrompt.section(...)`（`cannot get property … without inject`）。
- **surface 没有删除 op**：只有 `'append'` 与 `{ op: 'replace', startSeq, endSeq }`，而 replace 是
  「一段节点换成一个节点」（`nodes.splice(start, len, seq)`），节点数不会因此变少；尾部节点连
  「并进邻居」都做不到。想让历史「变短」只能靠 replace 遮蔽内容，**删除节点做不到**。
  所以「清理 / 抹掉占位节点」这类想法直接放弃（曾经用不存在的 `op: 'remove'` 写了一遍，
  被真 `SessionStore` 当场拒绝、又被 try/catch 吞成每轮一条 warn，2026-11-05 已下线）。

### 0.3.0 复核（2026-12-12，真 0.3.0-rc.1 包上跑过）

用 npm 上的 `@deepseek-ai/*@0.3.0-rc.1` 把第二组验收脚本整个跑了一遍，结论：

- **注入机制没被推翻**：`systemPrompt.section()` 与 `system-prompt/assemble`（`(assembly, context, next)`）
  签名不变，官方文档写明 `assembly` 是可改的、返回的段文本决定更新 —— persona 头尾改写照旧成立。
- **投影读法变了**：注册表公开面只剩 `getProjections(subject, keys?)`（快照 `values`），
  两参 `stateOf(session, key)` 下线；同时「待生效」字段由 `pending` 改名为 `next`。
  插件先读快照、再退回 `stateOf`，两个字段名都认（见 `lib/modelRoute.js`）。
- `@deepseek-ai/dsh-session` 变成纯库，`SessionStore` 搬到 `dsh-session-store`；
  建会话改成 data → `sessions.prepare` → enter。插件只用 `agent/pre-step` 与 `session.surface`，不受影响。
- 客户端 `dsh-client-ui-primitives` 变成 `immediately` 动态插件包，根路径 `require` 仍与 `/client` 同一份；
  `dsh.client.inject` 里已显式列出它。

跑法见 [tests/README.md](../tests/README.md) 的「用 npm 上的官方包」一节。

### 官方源码索引（改注入机制时按图索骥）

| 包 | 关键内容 |
| --- | --- |
| `dsh-system-prompt` | `section` / `context` / `variable` / `tools` 四个注册口、`system-prompt/assemble` waterfall、`renderPrompt`、`SECTION_ORDERS` |
| `dsh-agent-loop` | `preStep()`（`agent/pre-step` 派发点）、`step()`（消息落库）、`buildRequest()` |
| `dsh-agent` | `assembleContextFor()`、`installModelSelection()`（官方 pre-step 用法范例） |
| `dsh-persona` | 官方 persona 行插件：prefix / suffix / complete |
| `dsh-llm` | `LlmRuntime.stream()`（`llm/stream`）、loop 请求标记（模块私有 WeakSet） |
| `dsh-llm-deepseek` | `serialize()`：连续 user 消息合并成一条、空 user 跳过、请求字段扩展注册表 |
| `dsh-session` | surface 折叠、`deriveMessages()`、`isAppendSurfaceEvent`、append 重入保护、system 第 0 节点保护（0.3.0 起类型与工具在这里，`ctx.sessions` 的插件在 `dsh-session-store`） |
| `dsh-session-store` | 0.3.0 起提供 `ctx.sessions`：`prepare` / `enter` / `announce` / `flush`，会话数据由 `ctx.sessionData` 生成 |
| `dsh-client-ui-chat` | 按 `source.kind` 分流渲染消息 |
| `dsh-client-connection` | `/api` 路由：先 `admit()` 再分发，只支持 GET / HEAD / POST |
| `dsh-tool-cordis` | 官方 API 目录（查事件签名先看它） |

索引基于 0.2.0-rc.2；升 dsh 后包名不变、细节会变。
