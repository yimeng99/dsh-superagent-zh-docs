# 008 扩展指南

本指南介绍如何扩展 dsh-superagent，使用 [001 领域模型](001-domain.md)和 [002 授权](002-authorization.md)中的术语，以及 [007 架构](007-architecture.md)中的组件。

## 添加来源

本示例实现 `webhook` 来源类型。它用虚构 CLI `hookq` 读取一条示例消息队列，并把消息转为触发。其他接口均由 dsh-superagent 提供。

实现分四部分：转换事件，定义接收与授权规则，提供回复和上下文，维护轮询循环。下面依次构建这些部分。

```mermaid
flowchart TB
  accTitle: 新来源怎样把队列消息接入宿主
  accDescr: 轮询从当前游标读取消息，经模式校验并转为稳定触发，由宿主按范围处理。涵盖的触发全部存储后才推进游标。
  cursor[读当前游标] --> pull[调用 hookq 读取一批消息]
  pull --> schema[逐条校验消息结构]
  schema -->|有效消息，且非智能体自己发送| trigger[构造带稳定 ID 的触发]
  schema -->|异常条目| count[计数并继续]
  trigger --> receive[调用 ctx.receive]
  receive -->|未在接收范围| filtered[记录已过滤及原因]
  receive -->|在接收范围| stored[记录触发，由宿主路由]
  filtered & stored --> next[涵盖的触发均已存储后推进游标]
```

假定 CLI 提供以下接口。

- `hookq pull --after <n> --json` 从旧到新打印位置 `n` 之后的消息，格式为 `{"me": "<the agent's id on the queue>", "items": […], "next": <position>}`。`me` 是智能体在队列中的 ID。条目字段包含 `id`、`conversation`、`thread`（线程首条消息的 ID，首条消息自身没有这个字段）、`sender`（含 `id` 和 `bot`）、`mentions_me`、`text` 和 `at`，以及 `url`。
- `hookq reply --conversation <id> --to <message id> --key <key> --text <text>` 在原消息下回复，同一个键只回复一次。对话已删除时失败，向标准错误输出 `{"error": {"code": 410, "message": "…"}}`。
- `hookq thread --conversation <id> --root <message id> --json` 从旧到新打印线程的一页消息，后续页带 `--after <cursor>`，格式为 `{"items": […], "next": "<cursor>"}`，最后一页省略 `next`。

参考 `src/sources/github.ts`，把来源类型和插件入口放在 `src/sources/webhook.ts`。来源变复杂时，可以像飞书来源一样拆成转换、渠道和轮询模块。

### 1. 把事件映射到领域

编写代码前确定稳定的映射。触发 ID、线程 ID 和渠道地址均会持久化，后续更改可能使既有记录失去关联。

| 概念 | Webhook 队列中的对应项 |
| --- | --- |
| 触发 | 一条消息 |
| 线程 | 同一对话中的消息及对它的回复，`<conversation>:<id of the first message>` |
| 行为者 | 发送者在队列中的 ID，与允许名单一致 |
| 渠道地址 | 对话和要在哪条消息下回复 |
| 接收范围 | 一个对话，对应准入表的一行 |

### 2. 配置模式、字段、事实和健康状态

模块导入后续步骤所用接口。

```ts
import type { Context } from '@deepseek-ai/cordis'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { key, threadKey, type OutboundMessage, type Trigger } from '../core/index.ts'
import { CliError } from '../infra/commands.ts'
import { KV } from '../kv.ts'
import { health, sourceContext, type SourceContext } from './host.ts'
import type { SourceKind } from './kind.ts'
```

```ts
const ConfigSchema = z.object({
  conversations: z.array(z.object({
    id: z.string().regex(/^[a-z0-9-]+$/),
    listen: z.enum(['mentions', 'all']),
  }).strict()).default([]),
  pollSeconds: z.number().int().min(10).max(3600).default(30),
}).strict()
export type WebhookConfig = z.infer<typeof ConfigSchema>

export const webhookKind: SourceKind<WebhookConfig> = {
  kind: 'webhook',
  title: { zh: 'Webhook 队列', en: 'Webhook queue' },
  description: { zh: '接收 webhook 队列里下列对话的消息。', en: 'Receives the messages of these conversations from the webhook queue.' },
  schema: ConfigSchema,
  fields: [
    { key: 'conversations', type: 'rows', label: { zh: '接收的对话', en: 'Conversations' }, columns: [
      { key: 'id', type: 'text', label: { zh: '对话', en: 'Conversation' }, pattern: '[a-z0-9-]+' },
      { key: 'listen', type: 'select', label: { zh: '接收', en: 'Receive' }, options: [
        { value: 'mentions', label: { zh: '仅 @', en: '@ only' } }, { value: 'all', label: { zh: '全部消息', en: 'All' } }] },
    ] },
    { key: 'pollSeconds', type: 'number', advanced: true, min: 10, max: 3600,
      label: { zh: '轮询间隔 / 秒', en: 'Polling interval / seconds' } },
  ],
  health: ['webhook'],
  // find, scope, channel, threadContext, policy and environment follow in the next steps.
}
```

- `kind` 是稳定的来源 ID，出现在触发 `source`、线程键前缀、`source:webhook` 设置块和来源策略中。
- `schema` 验证存储配置并提供默认值。操作人员保存实例前，注册表用默认值创建启用实例。默认值应保证不接收任何消息，本例默认空对话列表。
- `fields` 生成来源设置表单，无须定制面板代码。`rows` 按第一列为键编辑条目，`advanced` 隐藏不常用设置。来源若能解析 ID 的显示名称，就实现 `refreshLabels`，并把名称保存在 `KV.sources.labels(kind)`，使用 `choose` 和 `refresh` 的字段可提供名称选择和刷新。
- 可选 `facts(deployment)` 显示部署检查得到的值，例如 CLI 所用账号。部署目前只检查 `SETUP_FIELDS` 列出的 GitHub 和飞书字段，本例不提供事实。
- `health` 声明来源健康条目，初始为 `starting`。注册时占用每个名称，并拒绝与 `runtime`、`reply`、`worker` 或副作用类型重名。用类型名，并将 `sync:<id>` 留给策略同步。`error` 让状态脚本退出 2，且每小时检查会通知操作人员，只有可能需要人处理时才报告。

### 3. 将消息转换为触发

转换前验证 CLI 响应。

```ts
/** One message as `hookq pull` and `hookq thread` print it. */
const MessageSchema = z.looseObject({
  id: z.string().min(1), conversation: z.string().min(1), thread: z.string().optional(),
  sender: z.looseObject({ id: z.string(), bot: z.boolean().default(false) }), mentions_me: z.boolean().default(false),
  text: z.string(), at: z.string(), url: z.string().optional(),
})
type QueueMessage = z.infer<typeof MessageSchema>
/** The answer of `hookq pull`, whose items are read one by one, and of `hookq thread`. */
const PageSchema = z.looseObject({ me: z.string(), items: z.array(z.unknown()), next: z.number().int() })
const ThreadPageSchema = z.looseObject({ items: z.array(MessageSchema), next: z.string().optional() })
```

```ts
/** The Trigger of one queue message; the agent's own messages produce none. */
export function webhookTrigger(message: QueueMessage, me: string): Trigger | undefined {
  if (message.sender.id === me) return undefined
  const thread = `${message.conversation}:${message.thread ?? message.id}`
  return {
    id: key('webhook', message.id),
    source: 'webhook',
    threads: [{ source: 'webhook', id: thread }],
    actor: { source: 'webhook', id: message.sender.id },
    human: !message.sender.bot,
    ...(message.mentions_me ? { addressed: 'mention' as const } : {}),
    at: message.at,
    text: message.text,
    channel: { source: 'webhook', thread: `webhook:${thread}`,
      address: { conversation: message.conversation, message: message.id, ...(message.url ? { url: message.url } : {}) } },
    ...(message.url ? { url: message.url } : {}),
    meta: { conversation: message.conversation, messageId: message.id, root: message.thread ?? message.id },
  }
}
```

- **稳定 ID。** 通过 `key` 用队列 ID 生成触发 ID。存过的 ID 会让 `Engine.receive` 返回 `duplicate`，重复接单只创建一张工单，因此可安全重读消息。若把编辑视为新事件，在 ID 中加入编辑版本，例如 GitHub 评论的 `updated_at`。
- **线程。** 第一个是主线程，拥有评估。额外线程补充关联上下文。来源选择 ID，完整键为 `webhook:<id>`。
- **发送者。** `actor` 使用来源原生 ID。机器人和 CI 设置为 `human: false`。名单内的机器人只能产生推断候选。CI 等空行为者 ID 使用「名单外、未直接发给智能体」的准入项。只有消息确实发给智能体时才设置 `addressed` 为 `mention` 或 `direct`，这使允许名单内人员的消息具有明确强度。智能体自身的消息不能生成触发。
- **回复目标与元数据。** `channel` 标识回复地址，`url` 链接源消息。`channel.thread` 将消息分组保序。同工单后来的消息等待前一条发出，或前一条失败三次。其他工单无需等待。接收对话和线程根消息等来源字段放在 `meta`。`meta` 与 `text` 均作为不可信数据处理，不赋予授权。

智能体通过 `orchestrator_read trigger/<id>` 和 `thread/<key>` 读取新类型，看到文本、去向与相邻触发。新类型不会自动具有内置技能、原服务记录的资源或拉取请求绑定。

无需额外代码即可文本搜索。如果用户会输入消息 ID、URL 或 `#12` 等来源引用，实现 `find(query)`，返回引用所指的线程键和搜索词。

```ts
  find: query => ({ threads: [], terms: [...new Set(query.match(/\bm[0-9]+\b/g) ?? [])] }),
```

本例用查询中的队列消息 ID（如 `m42`）搜索触发。

### 4. 接收范围

```ts
  scope({ meta }, config) {
    const conversation = config.conversations.find(item => item.id === meta.conversation)
    if (!conversation) return { listened: false, reason: 'conversation_not_listed' }
    return { listened: true, observed: conversation.listen === 'all', row: conversation.id }
  },
```

引擎通过 `SourceRegistry` 对每个触发调用 `scope`，超出范围时记录过滤结果和原因，并且不创建线程。应由 `receive` 接收消息，使面板能说明过滤原因。

`observed: true` 表示该范围接收未直接发给智能体的消息，允许为它们设置准入表决定。`row` 标识对应准入行。

重新验证用授权保存的元数据调用 `scope`，因此应只依赖 `meta` 与配置。恢复要求 `listened`，无需 `observed`。没有 `scope` 时，来源接收自己生成的全部触发，但不启用推断观察。

### 5. 回复渠道

```ts
  channel: {
    allowed: (address, config) => config.conversations.some(item => item.id === address.conversation),
    send: sendWebhook,
    link: address => ({ url: address.url ?? '',
      label: { zh: `Webhook 对话 ${address.conversation}`, en: `Webhook conversation ${address.conversation}` } }),
  },
```

```ts
export async function sendWebhook(host: Pick<SourceContext, 'commands'>, message: OutboundMessage): Promise<'sent' | 'gone'> {
  const { conversation, message: to } = message.channel.address
  if (!conversation || !to) throw new Error('Missing webhook reply target')
  try {
    await host.commands.run('hookq', ['reply', '--conversation', conversation, '--to', to, '--key', message.id,
      '--text', message.text])
    return 'sent'
  } catch (error) {
    if (error instanceof CliError && error.code === 410) return 'gone'
    throw error
  }
}
```

- **幂等发送。** `Outbox` 调用 `SourceRegistry.send`，后者调用 `channel.send`。来源插件未加载时消息等待。远端已收到消息后发送过程仍可能报错，重试不可重复。以 `message.id` 为幂等键，`hookq` 使用 `--key`，GitHub 用隐藏评论标记，飞书接受幂等键。
- **区分永久失败与可重试失败。** 成功返回 `sent`，确定永久无法送达（如示例的 410）才返回 `gone`。丢弃消息会保留记录，之后不再入队，并显示在 `GET sources` 和来源页。其他失败抛出错误，让 Outbox 从 5 秒起按翻倍的间隔重试，最长 300 秒。`CliError.code` 来自 CLI 输出。
- **允许的目标。** `allowed(address, config)` 只检查保存的地址和当前配置。将所需事实存入地址，例如飞书记录是否是私聊。目标脱离监听范围就丢弃消息，来源停用时消息继续等。未实现 `allowed` 时，启用来源后所有地址均可用。
- **链接。** `link(address, links)` 返回 URL 和标签，供面板通过 `SourceRegistry.link` 展示。

### 6. 研判所需线程上下文

```ts
  threadContext: {
    messageId: trigger => String(trigger.meta.messageId ?? ''),
    // A queue thread is flat: its root, and the message a reply answers, are on its first page, as on GitHub.
    read: async (commands, trigger, _part, cursor) => {
      const page = ThreadPageSchema.parse(JSON.parse(await commands.run('hookq', ['thread', '--conversation',
        String(trigger.meta.conversation), '--root', String(trigger.meta.root), '--json', ...(cursor ? ['--after', cursor] : [])])))
      const messages = page.items.map(item => ({ id: item.id, from: item.sender.id, at: item.at, text: item.text,
        ...(item.sender.bot ? { bot: true as const } : {}), ...(item.url ? { url: item.url } : {}) }))
      return { messages, ...(page.next ? { next: page.next } : {}), body: { messages } }
    },
  },
```

主动研判需要触发所在对话。`orchestrator_eval` 读取初始消息窗口，`orchestrator_eval_read` 可读取更多页、根消息或父消息。可选接口 `threadContext` 提供这些读取。

- `read(commands, trigger, part, cursor, config)` 返回 `ContextPart`。其 `messages` 遵循 `ContextMessage`，即 `{id, from, at, text}` 加适用的 `bot`、`deleted`、`reply_to`、`url`、`path`、`line`。末页省略 `next`。`body` 是给研判 Session 的内容，本例为同一组消息。可选 `status` 描述飞书 `chat_neighbours` 等特殊结果。`part` 取 `thread`、`root` 或 `parent`。
- `messageId(trigger)` 在返回结果中标识触发自身的消息。
- `images(text)` 和 `image(…)` 供飞书等带图消息使用，本例省略。

不提供 `threadContext` 时，研判仍可读取触发本身的文本。

如果消息会回复早前消息，可加 `repliesTo(trigger)`，返回对应触发 ID。已存储时，跟进通知和执行器输入可展示被回复消息。例如 `hookq` 提供 `reply_to`，转换时保存为 `meta.replyTo`。

```ts
  repliesTo: trigger => typeof trigger.meta.replyTo === 'string' ? key('webhook', trigger.meta.replyTo) : undefined,
```

### 7. 来源策略与允许名单

```ts
  policy: {
    schema: z.object({ allowed: z.array(z.object({ id: z.string().min(1), name: z.string().trim().max(100).optional() }).strict())
      .default([]) }).strict(),
    fields: [{ key: 'allowed', type: 'rows', label: { zh: '能发起工作的发送者', en: 'Senders who may originate work' }, columns: [
      { key: 'id', type: 'text', label: { zh: '发送者', en: 'Sender' } },
      { key: 'name', type: 'text', label: { zh: '名字', en: 'Name' }, optional: true }] }],
    explicit: { zh: '名单里的人在消息里 @ 智能体。', en: 'Someone on the list mentions the agent in a message.' },
    rows: stored => ConfigSchema.parse(stored).conversations.map(conversation => {
      const all = conversation.listen === 'all'
      return { id: conversation.id, label: conversation.id, note: all ? { zh: '全部消息', en: 'All' } : { zh: '仅 @', en: '@ only' },
        cells: { listedUnaddressed: all, unlistedAddressed: true, unlistedUnaddressed: all } }
    }),
  },
```

- `schema` 验证来源策略及 `allowed` 发送者 ID。比较 ID 时忽略大小写。准入表由各类型共享并单独验证。该策略部分保存在 `policy.sources.webhook`，计入策略版本。
- `fields` 生成**评估 → 在各来源上**的表单，从 `allowed` 开始。`explicit` 说明怎样直接发给智能体。可选 `unnamed: {person, bot}` 为飞书 `ou_…` 等不直观 ID 提供显示标签，本例的队列 ID 可读，因此省略。
- `rows(config)` 列出准入范围及可用单元格。每行 ID 须匹配 `scope` 返回的 `row`。只有来源接收未直接发给智能体的消息时，这些单元格才可编辑。不提供 `rows` 的类型用默认项。
- 可选 `bots` 列出可作推断候选的机器人，条目格式与 `allowed` 一致。省略时不准入机器人。
- 可选 `sync: {label, ready(part), run(host, part, signal)}` 在启动和点击**立即同步**时刷新成员资格。飞书使用群成员。失败显示于 `sync:<id>`，从一分钟起翻倍间隔重试，最长一小时，直至成功。

### 8. 执行器变量

```ts
  environment: {
    variables: [{ key: 'DSH_SUPERAGENT_WEBHOOK_CONVERSATION', description: {
      zh: '接下工单的 webhook 对话；工单不是从这个来源来的时为空',
      en: 'The webhook conversation that started the ticket; empty when the ticket did not start on this Source' } }],
    values: ({ trigger }) => ({
      DSH_SUPERAGENT_WEBHOOK_CONVERSATION: trigger?.source === 'webhook' ? String(trigger.meta.conversation ?? '') : '' }),
  },
```

执行设置中，声明的 `variables` 显示在准备命令旁，停用来源后仍可见。启用后，`values` 根据部署、配置和起源触发提供工单专属值。

准备命令读取环境变量，执行器从自身指令读取变量值。使用 `DSH_SUPERAGENT_<KIND>_…` 前缀。其他来源的工单返回空值。值不能含凭据。

### 9. 插件入口与轮询循环

```ts
export const name = 'dsh-superagent-webhook'
export const inject = ['orchestrator']
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.orchestrator.sources.register(webhookKind), 'webhook: source kind')
  ctx.effect(() => {
    const source = sourceContext(ctx.orchestrator, webhookKind)
    const controller = new AbortController()
    // DSH ends its process on an unhandled rejection, so a failure that escapes the loop becomes the Source's health.
    const running = watch(source, controller.signal)
      .catch((error: unknown) => { source.report('webhook', { state: 'error', detail: String(error) }) })
    return async () => { controller.abort(); await running }
  })
}
```

插件注入 `orchestrator`。第一个副作用注册类型，并在销毁时解除注册。第二个使用 `SourceContext` 执行轮询。销毁会中断循环并等待其结束，停止或重启应用期间也一样。

```ts
async function watch(ctx: SourceContext, signal: AbortSignal): Promise<void> {
  await ctx.ready
  // Setup restarts dsh-superagent once it resolves the accounts; until then the Source reads nothing.
  if (!ctx.configured()) { ctx.report('webhook', health('paused', 'setupPending')); return }
  let failures = 0
  while (!signal.aborted) {
    const config = ctx.config<WebhookConfig>('webhook')
    if (!config) ctx.report('webhook', health('paused', 'sourceOff'))
    else {
      const at = new Date().toISOString()
      try {
        const { read, unreadable } = await pollQueue(ctx, signal)
        failures = 0
        ctx.report('webhook', { state: 'ready', detail: `${read} messages, ${unreadable} unreadable`, at })
      } catch (error) {
        failures += 1
        // One network failure is retried on the next round; three in a row need a person.
        if (!signal.aborted && failures >= 3) {
          ctx.report('webhook', health('error', 'pollFailures', { count: String(failures), error: String(error) }))
        }
      }
    }
    await delay((config?.pollSeconds ?? 30) * 1000, undefined, { signal }).catch(() => {})
  }
}

/** Read the queue after the cursor, take in each message, then move the cursor past them. */
export async function pollQueue(ctx: SourceContext, signal: AbortSignal): Promise<{ read: number; unreadable: number }> {
  const after = ctx.state.get(KV.webhook.cursor) ?? 0
  const output = await ctx.commands.withSignal(signal).run('hookq', ['pull', '--after', String(after), '--json'])
  const page = PageSchema.parse(JSON.parse(output))
  let unreadable = 0
  for (const item of page.items) {
    if (signal.aborted) throw new Error('The webhook Source stopped during the read')
    const message = MessageSchema.safeParse(item)
    if (!message.success) { unreadable++; continue }
    const trigger = webhookTrigger(message.data, page.me)
    if (!trigger) continue
    await ctx.receive(trigger)
    const conversation = { label: { zh: '对话', en: 'Conversation' }, value: message.data.conversation }
    for (const ref of trigger.threads) ctx.threads.describe(threadKey(ref), { facts: { conversation } })
  }
  ctx.state.set(KV.webhook.cursor, page.next)
  return { read: page.items.length, unreadable }
}
```

- **部署和开关。** 等待 `ctx.ready`，`ctx.configured()` 为假时跳过读取。每轮读 `ctx.config(kind)`，来源关闭时它为 `undefined`。
- **游标。** 在 `ctx.state` 中使用 `KV`（`src/kv.ts`）的类型化条目保存读取位置，例如 `webhook: {cursor: record<number>('webhook-cursor')}`。`tests/store.spec.ts` 要求键字面量只出现在此注册表中。外部包可用导出的 `record` 和 `family` 定义键。赋 `undefined` 删除记录，`ctx.atomic` 把写入合并到同一事务。

  只有游标涵盖的全部触发都存储后，才推进游标。轮询中断时保留游标，稳定的 ID 使重放安全。使用时间戳游标时，`src/sources/poll.ts` 的 `cursorAt(started)` 会减去五秒，给延迟发生的远端写入留出余量。
- **线程元数据。** 收到触发后用 `ctx.threads.describe(key, {label, url, facts})` 填充显示信息。`ctx.threads.patch(key, meta)` 委托给 `threads.patchMeta`，设置来源自己的键，值为 `undefined` 时移除。两者忽略不存在的线程，包括已过滤触发的线程。
- **逐项错误。** 统计异常条目并继续处理批次。`src/infra/commands.ts` 的 `validItems(item, list, tally)` 支持该做法。单独轮询线程时用 `src/sources/poll.ts` 的 `pollThreads`，逐项记录 `pollError`。其 `polled` 谓词覆盖在办订阅，及最新触发或工单结束中较晚者之后两周。
- **健康。** 通过 `ctx.report` 只写已声明条目。`health(state, code, values)` 生成 `setupPending`、`sourceOff`、`pollFailures` 等固定消息。连续失败计数达到阈值后才报告 `error`。
- **中止。** 把信号传入 `ctx.commands.withSignal(signal)` 及 `delay`，并在条目间检查信号，让停止重启能立即结束循环。

本例省略来源发起的通知。需要时可调用 `ctx.notify`，由 Outbox 像普通回复一样送达。

本例也不将线程绑定到工单的完成。只有在线程生命周期影响工作完成时，例如 GitHub 拉取请求，才用 `ctx.tickets.bindThread` 和 `threadClosed`，具体结束时间仍由引擎决定。

### 10. 注册插件

在 `tsdown.config.ts` 将模块设为单独的构建入口。

```ts
entry: { index: 'src/index.ts', 'github-watch': 'src/sources/github.ts', 'feishu-watch': 'src/sources/feishu.ts',
  'webhook-watch': 'src/sources/webhook.ts' },
```

在 `package.json` 的 `exports` 中添加 `"./webhook-watch": "./lib/webhook-watch.js"`，导出构建文件。随后将插件加入扩展包 `cordis.patch.yml` 的 `insert` 列表，像飞书一样默认停用。

```yaml
    - id: dsh-superagent-webhook
      name: dsh-superagent/webhook-watch
      disabled: true
```

在配置档的 `cordis.patch.yml` 中用 `id: dsh-superagent-webhook` 和 `disabled: false` 启用。构建并重启，新来源会出现在来源设置及**评估 → 在各来源上**。

把模块和测试加到 [007 架构](007-architecture.md)的模块表及测试表。`tests/docs.spec.ts` 检查两个索引是否齐全。

### 11. 测试

按 `tests/sources.spec.ts` 创建 `tests/webhook.spec.ts`，在临时目录用真实 Store，配有 `HealthBoard` 的 `SourceRegistry`，带替身端口的 Engine，以及 `sourceContextOf` 产生的 `SourceContext`。

监视 `Commands.run` 来模拟 CLI 调用。也监视 `withSignal`，因为它通常返回一个新的 `Commands` 实例。

```ts
function host(overrides: Partial<SourceContextDeps> = {}) {
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'webhook-')), 'db.sqlite'))
  store.saveSettings(SettingsSchema.parse({
    sources: { webhook: { enabled: true, config: { conversations: [{ id: 'ops', listen: 'mentions' }] } } },
    policy: { sources: { webhook: { allowed: [{ id: 'alice' }] } } },
  }))
  // The registry claims the kind's health entries on the board, where the test reads them.
  const board = new HealthBoard()
  const sources = new SourceRegistry(() => store.settings(), board)
  sources.register(webhookKind)
  const engine = new Engine({ repo: store, scope: sources, policy: () => settingsPolicy(store.settings(), sources),
    assessor: { request: vi.fn() }, executor: { start: vi.fn(), deliver: vi.fn(), stop: vi.fn() },
    outbox: { send: vi.fn(), status: () => undefined, withdraw: vi.fn() } })
  const commands = new Commands(() => testDeployment(), {}, new AbortController().signal)
  const receive = vi.fn((trigger: Trigger) => { const result = engine.receive(trigger); engine.evaluateDue(); return result })
  // The Source's own notices go to the outbox, which keeps their receipts and sends nothing here.
  const deps: SourceContextDeps = { store, engine, outbox: { send: message => { store.receipts.add(message) } }, commands, sources,
    deployment: testDeployment(), ready: Promise.resolve(), configured: () => true, receive, ...overrides }
  return { ...deps, store, engine, commands, receive, health: board.all, ctx: sourceContextOf(deps, webhookKind) }
}
/** The queue as `hookq` answers it. */
function queue(h: ReturnType<typeof host>, answer: () => unknown) {
  vi.spyOn(h.commands, 'withSignal').mockReturnValue(h.commands)
  return vi.spyOn(h.commands, 'run').mockImplementation(async () => JSON.stringify(answer()))
}

it('takes in what the queue holds after the cursor, once, and moves the cursor after it', async () => {
  const h = host()
  queue(h, () => ({ me: 'agent', items: [message('m1'), { id: 'broken' }, message('m2', { conversation: 'elsewhere' })], next: 3 }))
  expect(await pollQueue(h.ctx, new AbortController().signal)).toEqual({ read: 3, unreadable: 1 })
  expect(await h.receive.mock.results[0]!.value).toBe('stored')
  expect(await h.receive.mock.results[1]!.value).toBe('filtered')
  expect(h.store.get(KV.webhook.cursor)).toBe(3)
  // An allowed sender who mentions the agent makes an explicit request.
  expect(h.engine.candidate(key('webhook', 'm1'))?.strength).toBe('explicit')
  await pollQueue(h.ctx, new AbortController().signal)
  expect(await h.receive.mock.results[2]!.value).toBe('duplicate')
  h.store.close()
})
```

`message(id, fields)` 构建一个队列条目。至少覆盖这些场景。

- 转换生成稳定 ID、线程、行为者、`human` 和 `addressed`，智能体自己的消息不生成触发。
- 每轮触发只存一次，超出范围的触发标为 `filtered`，游标移到它们之后，名单内发送者的 @ 评估为 `explicit`。
- 轮询中断时保留游标。
- `send` 成功为 `sent`，仅 410 返回 `gone`，其他失败使用 `commandError` 构建 CLI 错误并抛出。
- 线程上下文返回页面消息和下一页游标，可参考 `tests/registry.spec.ts` 通过 `SourceRegistry.threadContext` 读取来源线程的测试。
- 插件 `apply` 注册类型，等待部署期间报告 `setupPending`，销毁时取消注册，循环未捕捉的失败写入来源健康，避免未处理的拒绝。
- 来源策略及准入行，参考 `tests/registry.spec.ts` 与 `tests/policy.spec.ts` 对飞书来源的测试。

### 检查清单

1. 映射触发、线程、行为者、渠道地址与接收范围。
2. 编写类型的 `schema`、`fields`、`health`，以及部署能提供的 `facts`。
3. 将事件转换为带稳定 ID 的触发，丢弃智能体自己的消息。
4. 在 `scope` 中按 `meta` 判断接收范围。
5. 渠道的 `send` 对每条消息只发送一次，仅在对话永久不可达时返回 `gone`。
6. 若可以读取线程，为研判提供线程上下文。
7. 添加来源策略，涵盖 `allowed` 和准入行。
8. 注册执行环境变量。
9. 编写插件入口及循环，等待部署、遵循开关、在 `receive` 后移动游标，逐项保存错误、报告健康，并在中止时退出。把游标键写到 `KV`。
10. 添加构建入口、导出、`cordis.patch.yml` 的插入项，并将模块和测试列入 007 中的表格。
11. 参考 `tests/sources.spec.ts` 的其他来源验证实现。
