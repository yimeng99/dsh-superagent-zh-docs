# 007 架构

本文是实现的开发者指南，将 [001 领域模型](001-domain.md)至 [006 部署](006-deployment.md)的概念映射到类、接口和文件。建议先读 Runtime 和 Engine，再用模块与测试表检索代码。

## 核心类与适配代码

核心类通过小型接口维护领域概念和外部边界。适配代码把工具入参、HTTP 请求、来源载荷和 DeepSeek Harness 事件转为类调用，再把结果转为卡片、视图和消息。

```mermaid
flowchart TB
  accTitle: 领域引擎、运行时适配层与持久化队列
  accDescr: 来源插件、工具和管理路由调用 Engine。Engine 通过端口访问存储、策略、来源、研判、执行和发件箱，外部副作用通过持久化队列处理。
  plugins[来源插件] -->|SourceContext| engine
  tools[Session 工具] --> engine
  http[管理路由] --> engine
  engine[Engine] -->|Repositories| store[Store]
  engine -->|Policy| policy[Policy]
  engine -->|SourceScope| registry[SourceRegistry]
  engine -->|Assessor| assessor[MasterAssessor]
  engine -->|Executor| executor[DshExecutor]
  assessor -->|decide| engine
  engine -->|Outbox| outbox[Outbox]
  executor -->|assignmentStarted, inputsDelivered, report| engine
  settings[Settings] -->|policyChanged| engine
  assessor & executor & sessions[Sessions] & outbox -->|enqueue| effects[Effects]
  effects --> store
```

`Runtime`（`src/app/runtime.ts`）组装应用、提供依赖并管理启动和退出。`Engine` 构建自己的内部组件。执行器和研判器会回调引擎，Runtime 向它们提供 getter 来解开构造顺序的循环依赖。

### Runtime

`Runtime` 是应用组装入口，构造时锁定状态目录、打开 Store 并构建组件。构造失败则关闭 Store 并释放锁。领域规则由 Engine 管理。

启动时注册管理路由并执行 Setup。部署检查有结果后，安装 Session 和执行器钩子，确保主 Session 存在，启动策略同步，恢复中断的派工，启动轮次和副作用处理。`ready` 表示启动完成。

退出时取消回合，等待轮次、副作用与智能体，恢复进程环境，关闭 Store，释放锁。来源插件注入 `orchestrator` 服务，通过窄接口 `SourceHost` 使用 Runtime。

| 部件 | 模块 | 职责 |
| --- | --- | --- |
| Setup | `src/app/setup.ts` | 以与执行器 Shell 相同的方式探测 CLI，解析仓库和账号。写入并应用执行环境和命令包装程序，保存部署问题。Settings 通过它检查变化的账号并重启，重启会重新检查 |
| Passes | `src/app/passes.ts` | 每两秒及命令请求时运行一轮，一次一轮。先处理到期副作用，再调用 `Engine.evaluateDue`。来源触发经它送到 Engine |
| Outbox | `src/app/outbox.ts` | Engine 的 `Outbox` 端口，发送回执的唯一写入者。`send` 在同一事务记录回执并排入 `reply`，处理器通过 `SourceRegistry.send` 发送。来源停用时等候，对话消失或不再监听时丢弃 |
| Notices | `src/app/notices.ts` | 将领域事件及执行器活动转为主 Session 消息。`eventNotice` 处理领域通知，`reportRelay` 即时转送问题、保留普通进展在工单上并转送其他报告，`followupRelay` 列出负责真人跟进的工单。回合中到达的转送由 DeepSeek Harness 收件箱在下一步批量送达 |

### Engine

`Engine`（`src/core/engine.ts`）是触发、线程、决定、工单和派工的唯一写入者。使用 `src/core/ports.ts` 中的 `Repositories`、当前策略 getter、`SourceScope`、`Assessor`、`Executor` 和 `Outbox`。可选依赖有 `prepareTicket`、`now`、`emit`。

所有方法同步运行，每条命令在一个事务中改变聚合。`evaluateDue` 对每个变更的评估或工单使用独立事务。端口在事务内排入外部工作，适配器提交后执行。无效请求抛出 `UserError`。

引擎提供统一入口，将工作委托给五个内部组件，并掌握命令事务。`attach`、`evaluateDue` 和 `policyChanged` 等跨组件命令依次调用各部分。各组件继承 `EnginePart`（`src/core/part.ts`）的选项和共享读取，依赖保持单向。

| 组件 | 职责 | 依赖 |
| --- | --- | --- |
| `Intake` | 保存来源触发和去向一次，记录所属线程及关联，扇出到订阅工单。已到达工单的真人消息归工单，其余在主线程排入评估 | Tickets |
| `Evals` | 批处理线程评估，记录准入的强度、行为者、依据及对应 `primary` 触发。处理候选送达后的截止时间、暂停顺延、超时重排、候选、重放、交回、策略变更重排，以及接单、停止、忽略、未完成决定 | Tickets |
| `Tickets` | 管理接单创建（授权、订阅、首次派工）、关注线程及其关闭（`followsDone`）、关联及上下文线程、输入和备注、恢复和被拒的消息、重试、重启、停止与结束、取消订阅及策略更改通知 | Replies |
| `Assignments` | 处理执行器报告的派工启动、输入送达或失败、重启打断及报告内的人工问题 | Tickets、Replies |
| `Replies` | 通过 `Outbox` 写入渠道，按规则发送确认、回答、结果和待人工决定的消息 | 无 |

命令用祈使式命名，例如 `stopTicket`。适配器报告的事实用过去式，如 `assignmentStarted`。查询 `candidate` 用名词。调用方只收到角色所需的 `Pick`，包括 `EngineForSources`、`EngineForMainSession`、`EngineForPeople`、`EngineForSettings`、`EngineForExecutor`。

| 角色 | 方法 | 效果 |
| --- | --- | --- |
| 来源 | `receive(trigger)` | 只存一次，返回 `stored`、`duplicate`，或在无来源接收时返回 `filtered`。扇出给订阅工单。真人消息立即恢复已结束工单（暂停时等候），并由收到消息的工单处理。其他消息在主线程排队评估 |
| 来源 | `bindThread(ticketId, thread, own)` | 让在办工单关注来源线程，例如拉取请求。`own` 表示工单创建该线程。再次绑定将关闭线程视为重新打开。工单按所关注线程的关闭情况结束，单独一份 `ready` 报告不会结束它 |
| 来源 | `threadClosed(thread, outcome, at)` | 关注该线程的在办工单都会记录这次关闭。`followsDone` 要求工单创建的线程均已关闭。如果它未创建任何线程，则要求所关注线程均已关闭。按最近一次相关关闭记 `merged` 或 `closed`。关闭后恢复的工作尚未 `ready` 时等待。执行器若在最近一次非 `progress` 报告或上次回合结束之后，通过确认或回答接手了归它处理的真人跟进，也须等待。随后报告 `dropped` 时，工单按原关闭结果结束 |
| 主 Session | `candidate(triggerId)` | 获取含触发的评估，采用研判看到的视图 |
| 主 Session | `candidateDelivered(evalId)` | 确认候选已送达，开始计算截止时间 |
| 主 Session | `decide(triggerId, outcome)` | 记录评估决定，或记录明确请求的直接决定。接单原子地创建工单、授权、派工、订阅和确认。按卡片忽略推断候选时在所给原因前记录 `ignoredFromCard`。`followupOwners` 仍有负责工单时仅允许停止 |
| 主 Session | `attach(ticketId, triggerId, note?)` | 将触发路由到它指向的工单，由执行器像跟进一样判断。结束原评估，其余触发等待新评估。工单已结束时按原授权恢复，暂停时等候。执行器仍负责的跟进，或重新路由到交回它的工单，会被拒绝 |
| 主 Session | `requestStatus(ticketId)` | 向等待中的执行器 Session 请求状态，返回是否提出请求 |
| 主 Session | `note(ticketId, text)` | 以文本输入给执行器提供其他工作的事实，仅作上下文 |
| 主 Session、执行器 | `reply(request)` | 将消息排入其用途指定的渠道，支持 `acknowledgement`、`answer`、`result`、`attention` |
| 人员 | `stopTicket(ticketId, reason?)` | 人工停止并收回授权 |
| 人员 | `retryTicket(ticketId)` | 结束停滞派工并启动新派工。适用于 `failed`、`blocked` 后等待人工或输入送达失败（`canRetry`） |
| 人员 | `reevaluate(triggerId)` | 将已存触发排到新评估 |
| 人员 | `unsubscribe(thread)` | 取消线程全部订阅。工单停止关注，仍负责此前收到的跟进 |
| 人员 | `dismiss(decisionId)` | 关闭 `unavailable` 决定所示问题，决定记录关闭事实 |
| 执行器 | `assignmentStarted(ticketId, assignmentId)` | 派工已运行，发送积压输入 |
| 执行器 | `inputsDelivered(ticketId, assignmentId, inputIds)` | 输入已到达执行器 Session，等待某一步提取 |
| 执行器 | `inputsRead(ticketId, inputIds)` | 执行器 Session 写入承载输入的消息历史（`user/message` 事件），模型可读。步骤若在写历史前取消或失败则不计。报告或回合结束后计为已读，包括跨重启，工单结束时不再释放这些消息。早于读取记录机制的输入在送达后出现报告或回合结束时计为已读 |
| 执行器 | `turnEnded(ticketId, assignmentId)` | 回合结束，包括报告之后、无后台工作或交接给人时。先前步骤提取的内容计为已读（`inputsRead`） |
| 执行器 | `deliveryFailed(ticketId, assignmentId, error)` | 输入送达失败。成功送达、新派工或结束工单之前显示错误 |
| 执行器 | `report(ticketId, report)` | 记录报告及其中的人工问题。`dropped` 结束工单。`ready` 完成无关注线程的工单，或针对已满足关闭条件的工单按线程结果结束 |
| 执行器 | `markUnrelated(ticketId, thread, reason)` | 仅取消本工单对无关关联线程的订阅，并交回其负责的跟进及原因 |
| 执行器 | `followForContext(ticketId, thread)` | 在办工单关注相关线程，消息可达但不给跟进强度，也不恢复工单 |
| 执行器 | `handback(ticketId, triggerId, reason)` | 记录工单交回的触发及候选所带原因。原负责工单交回后若无其他工单负责，则排入新评估，并返回是否入队。同一工单只交回每个触发一次，订阅保留 |
| 执行器 | `assignmentInterrupted(ticketId, assignmentId)` | 宿主停止时派工仍在运行。工作中被中断，或在最后一份报告后收到输入的派工，会带恢复备注重新启动，像重试时一样收取已送达却未被执行器 Session 提取的输入。输入之后已报告的派工保留原 Session。DshExecutor 启动时经 `resume` 按工单从旧到新报告，并重新排入等待的启动 |
| 轮次 | `evaluateDue()` | 未暂停时启动有待处理触发的评估，每个线程一次，将并发到达的一组触发合成一批。过期重排两次，第三次记录 `unavailable`。恢复暂停中收到真人消息且授权依然有效的已结束工单。候选未送达便不超时，暂停期间不超时，恢复后截止时间顺延暂停时长 |
| 设置 | `policyChanged(from, to, effects)` | 通知受影响在办工单，说明匹配规则变化或失效、请求者权限可能丧失、主动工作不再接受（`src/policy.ts` 的 `policyEffects`），并按新版本重启在跑的评估 |

引擎封装批处理、授权、扇出、恢复和人工问题的生命周期。共享谓词保持规则一致。

- `waitsForPerson`（`src/core/model.ts`）表示最新派工报告 `blocked` 或 `failed`，且没有后续真人消息。此时自动输入和失败的启动均等候。
- `followupOwners` 是仍负责自身线程上真人跟进的工单，可能在办，也可能已结束但未被人工停止、正等待恢复。交回终止处理权。
- `settled` 表示已有有效决定解决请求，停止、未完成、已路由和拒绝停止均不计。
- `ticketStage`（`src/core/stage.ts`）实现 [003 执行](003-execution.md)的工单阶段表。

工单结束时，未读跟进回到评估，仍有其他工单负责或已有有效去向的除外。已确认、回答和交回的消息排除。旧记录缺少确认去向时采用发件箱回执。最终报告也覆盖派工启动时等候的消息，包括恢复工单的消息。导致停止的消息不会自动重新评估。

更改后，引擎发出 `src/core/ports.ts` 的 `DomainEvents` 之一。

`trigger.received`、`eval.started`、`decision.recorded`、`ticket.created`、`ticket.resumed`、`ticket.ended`、`assignment.started`、`assignment.ended`、`thread.subscribed`、`thread.unsubscribed`、`trigger.requeued`、`policy.changed`。

Runtime 将 `ticket.ended`、`trigger.requeued`、`thread.unsubscribed` 转为通知。真人 `trigger.received` 送达工单后产生跟进转送。工单因合并或关闭结束时，`pullEndNotices` 用稳定 ID 发送一次聊天通知。其余事件目前无消费者。

### Model

领域类型位于 `src/core/model.ts`，工单阶段在 `src/core/stage.ts`。决定把原因保存为 `reason`，包含多个 `Reason`（`src/core/reasons.ts`）。每项有 `code` 和 `values`，与批次中特定触发有关时另有 `triggerId`。

`timeout`、`policyChanged`、`routed`、`startedTicket` 等核心代码在 `REASONS` 中，`reasonText` 提供给智能体看的英文。准入或来源范围可提供自己的代码，如 `not_a_member`。`said` 保存研判器或人写的话。面板按 `reason.<code>` 显示，来源过滤触发时也以此方式记录来源的代码。

每项工单事实只存一份。没有 `ended` 时在办，`ended` 记录结束时间、发起者、原因和结果。`latestReport` 是最新派工报告。执行器 Session 由工单派生名称（`src/executor/dsh.ts` 的 `workerSessionId`）。

类型化字段包括 `origin`（提供评估批次强度的准入触发及批次，`triggerId`、`triggerIds`），`execution`（执行器选择的 `name`、`directory`、`assignment`），以及 `delivery`（上次失败的 `error`、`at`，新派工、送达成功或结束时清除）。`follows` 记录来源安排关注的 `{thread, own, closed?}`，由工单打开时为 `own`，关闭后 `closed` 含 `at`、`outcome`。仅 Tickets 写入 `follows`，GitHub 来源通过 `src/sources/github-pull.ts` 的 `pullsOf` 和 `pullOf` 读取拉取请求。

承载触发的输入记下是否为真人消息，供 `waitsForPerson` 使用。线程用 `context` 列出仅关注上下文的工单，用 `expired` 记连续过期的排队评估次数。评估记录 `primary` 触发及候选何时 `delivered`。

触发去向记录扇出或关联到的工单、人工重新排队、各工单交回的原因，以及确认或回答过的执行器所属工单。

授权的 `basis`（`MandateBasis`）记录准入方式。重新验证读取接收方 `source`、`scope`、`row`，名单上的 `sender`、匹配 `rules` 及 `via`。

| `via` | 准入依据 |
| --- | --- |
| `addressed` | 名单内发送者直接发给智能体 |
| `followup` | 消息到达已有工单的线程 |
| `admission` | 准入表单元格，`observation` 标明推断候选 |
| `bot` | 机器人名单上的机器人产生推断候选 |

触发和线程的 `meta` 归来源，核心不解读。

### Policy

`src/policy.ts` 定义设置模式、授权与研判规则。`settingsPolicy(settings, scope)` 每次返回新的无状态 `Policy`。

- `version`、`paused`、`evalTimeoutMs` 描述当前状态。
- `gate(trigger, thread, tickets)` 返回准入强度及依据。
- `revalidate(mandate)` 检查现存授权是否仍有效。
- `admitsInferred(rules)` 只在自动模式且启用匹配规则时允许主动接单。

`assessmentOutcome(assessment, settings, strength)` 将模型研判转为引擎结果。必须对每条启用规则作判断，有明确方向、匹配规则及意图证据。自动模式以外的推断接单记作「原本会接单」。

`policyEffects(tickets, old, now, scope)` 判定受影响在办工单及影响，`Engine.policyChanged` 只通知这些工单。`policyVersion` 对规则、接单模式及各来源策略（含机器人名单）计算哈希。

### Store

`Store`（`src/app/store.ts`）管理一个 SQLite 数据库。Runtime 先锁目录再打开，防止第二个进程迁移或写入同一状态。

- **领域存储接口。** `atomic`，以及 `triggers`、`threads`、`tickets`、`decisions` 的 `get`、`save` 及列表查询。带索引的工作集是 `threads.active()`、`tickets.open()`、`tickets.active()`、`read.subscribedThreads`。
- **只读查询。** `read` 以 `threadTriggers`、`triggerStats`、`search`、`droppedReplies` 等方法服务视图、工具和轮询。
- **来源元数据。** `threads.describe` 与 `threads.patchMeta` 更新来源管理的线程元数据。
- **设置。** `settings`、`saveSettings`、`blockRevision`、`settingsHistory`。设置和提示词采用编号 `Versions`（`src/app/versions.ts`）。
- **发件箱回执。** `replyStatus` 与 `receipts` 仅由 Outbox 写入，操作包括 `get`、`waiting`、`behind`、`add`、`settle`、`withdraw`。`behind` 检查同工单同对话是否有早先未发且失败少于三次的消息。撤回结算为 `channelGone` 或 `channelIgnored`。读取通过 `failingReplies`、`droppedReplies`、`droppedSince` 展示失败和丢弃。
- **类型化键值记录。** `get`、`set`、`delete`、`keys` 使用 `KV` 条目。

`afterCommit` 只在事务提交后运行。Runtime 按存储形态读取记录，模式 11 的迁移在启动时转换旧支持版本。

### Effects

`Effects`（`src/app/effects.ts`）是持久化副作用队列。命令在事务内 `enqueue(kind, key, payload)`，提交后才执行。每个种类和键只有一行。重复排入等待中的键时替换载荷、立即到期，保持队列顺序。`handle(kind, run, options)` 为每种注册一个处理器，按从旧到新的顺序处理到期行，受并发限制。

失败按指数退避重试。抛出 `Later` 可以不增加失败计数地推迟某项，例如无槽位可用。`start` 部署后开始处理，`drain` 关停时停止处理并保留等待行，`pending`、`idle` 提供队列状态。

| 类型 | 处理器 | 操作 | 并发 | 重试 |
| --- | --- | --- | --- | --- |
| `assessment` | MasterAssessor | 将评估候选卡送入主 Session 回合，通知 Engine 已送达，此时开始计时 | 4，暂停时不运行 | 从 2 秒翻倍至 60 秒 |
| `launch` | DshExecutor | 启动待处理派工，运行准备命令、启动执行器 Session、送达派工消息 | 空闲槽位数，暂停时不运行 | 模型提供商或网络暂时故障从 5 秒翻倍至 300 秒，重试三次。其他故障及准备命令失败会使工单失败。暂停或无槽位时 5 秒再试 |
| `delivery` | DshExecutor | 按序将等待输入交给运行派工 | 4，暂停时不运行 | 从 2 秒翻倍至 60 秒。等待槽位时 2 秒再试 |
| `relay` | Sessions | 将执行器报告、问题或真人跟进送入主 Session 回合 | 1，保序 | 从 2 秒翻倍至 60 秒 |
| `notice` | Sessions | 向主 Session 注入无需唤醒的通知 | 1，保序 | 从 2 秒翻倍至 60 秒 |
| `reply` | Outbox | 通过来源发出渠道消息，同工单同对话的前序消息未发且失败不足三次时等待。撤回可取消 | 1，暂停时不运行 | 从 5 秒翻倍至 300 秒。来源关闭或前序消息阻塞时 5 秒再试 |

每类有同名健康条目，一项连续失败三次后报告错误。`delivery` 失败显示在相应工单上。转送和通知分别保序，失败会阻塞同类后续项。

### Sources

来源经 `src/sources/kind.ts` 的 `SourceKind` 扩展宿主。类型声明标识、标题、说明、配置 `schema` 与 `fields`、派生 `facts`、`health` 条目。可选行为包括 `scope`、`channel`（`allowed`、`send`、`link`）、`threadContext`、`find`、`policy`、`environment`、`refreshLabels`。

`SourceRegistry`（`registry.ts`）管理注册类型和存储实例，实现 Engine 的 `SourceScope`。注册在 `HealthBoard` 占用健康条目，拒绝重复和保留的 `sync:` 名称。`SourceContext` 只写当前注册所占条目，注销后的报告无效。

配置接口含 `kind`、`instances`、`instance`、`validate`、`validatePolicy`、`policyPart`、`channelAllowed`、`declarations`、`environments`、`find`、`scope`。`find` 查询各支持搜索的类型。

通用代码经注册表访问来源。`send(message, commands)` 调用类型的渠道，返回 `sent`、`gone` 或在未安装时返回 `waiting`。`link` 解析渠道链接。`threadContext` 将类型的读取器与配置配对，没有读取器时无结果。无效存储配置停用实例。

插件收到 `SourceHost`，即注册表和 `context(kind)`。类型使用更窄的 `SourceContext`，由 `src/app/source-context.ts` 的 `sourceContextOf` 创建。上下文提供部署、命令、部署就绪（`ready`、`configured`、`problem`）、配置、`receive`、`atomic`、类型化 `state`、线程读取与元数据写入、工单读取及绑定关闭、触发读取、经 Outbox 的 `notify`，以及已声明健康项的 `report`。

### DshExecutor

`DshExecutor`（`src/executor/dsh.ts`）为各工单提供 Session 和目录。`start` 与 `deliver` 排入 `launch` 与 `delivery` 副作用。`stop` 经 `Store.afterCommit` 取消回合，避免事务回滚时误停。`prepare(ticket, outcome)` 实现 Engine 的 `prepareTicket` 钩子，给出短名、目录、`ticketExecution` 派工文本。`workerSessionId(ticket.id)` 派生 Session ID。

`WorkerSlots` 在启动或送达唤醒空闲执行器前保留容量。真人消息可以用 `maxWorkers` 之外的一槽，唤醒优先于启动。`activeCount` 提供面板负载。

提供商或网络暂时故障重试三次。启动使用副作用退避，回合失败后 15、30、60 秒送继续消息。`inputMessage` 按当前工单状态渲染输入，`mandateInstructions` 对推断任务附加匹配规则限制。

`install` 订阅 Session 事件，`dispose` 退订。回合结束通常报告等待，就绪或需要人工处理时除外。出错报告失败。启动时 `resume` 经 `assignmentInterrupted` 报告中断的派工，并按最早工单优先重新排入无需等待人工的启动。

### MasterAssessor

`MasterAssessor`（`src/app/assessment.ts`）供主 Session 研判主动候选。`request` 排入研判副作用，`release` 在评估结束时丢弃缓存。`context`、`read`、`decide` 服务 `orchestrator_eval`、`orchestrator_eval_read`、`orchestrator_eval_decide`，通过 `SourceRegistry.threadContext` 提供有上限的线程上下文、仓库上下文及决定提交。无读取器时只提供触发和批次。`assessmentOutcome` 为 `Engine.decide` 转换回答，Evals 再按当前策略验证推断接单。

### Settings

`Settings`（`src/app/settings.ts`）读写有修订号的设置块。`current`、`view` 读取，`save(block, value, revision, origin)` 验证保存，`pause(paused, origin)` 修改独立的 `paused`。保存来源是 `panel`、`tool` 或 `sync`。只有 `panel` 可改执行环境与 `src/deployment.ts` 的 `SETUP_FIELDS`。

策略版本变化时计算 `policyEffects`，记录获通知的工单并调用 `Engine.policyChanged`。`syncable` 与 `sync(id)` 刷新来源策略部分，`refreshLabels(id)` 刷新显示名。

### Prompts

`Prompts`（`src/app/prompts.ts`）以 `Versions` 存配置。`current`、`version`、`history` 读取，`validate`、`preview`、`save(value, baseRevision, source)` 检查和保存，`compose`、`skills` 组装 Session 文本。

`builtInParts` 列出覆盖键、角色、默认文本和必需占位符。覆盖存团队 `text` 和 `base`（原默认的 `builtInBase` 键）。保存将默认值保留在 `KV.prompts.builtIn`。`defaultChanged` 报告改过的默认值、可用时的旧文本和移除的段落。

验证从已存覆盖继承省略的基准，移除已保存数据中已废弃的段落，拒绝空文本和其他未知键，保证保存工具可往返读写。`environmentSection`、`policySection` 仅用自身键替换模板一次。无覆盖时用默认文本。

### Sessions

`Sessions`（`src/app/sessions.ts`）管理两类 DeepSeek Harness Session。`ensure` 用角色模型创建，`install` 跟随智能体事件并为受管 Session 注册提示词、技能和工具。

`prompt` 按请求 ID 只送达一次。`relay`、`notify` 为主 Session 消息排队，分别由 `relay` 和 `notice` 副作用处理。内容由 `src/app/notices.ts` 定义，`delivery` 检查是否送达。

每次模型请求将 Session 绑定到当前提示词修订号。使用记录持久化。`promptVersion` 标识活动修订号，`mayRead` 限定执行器可查版本。每个智能体使用一张注册映射。

`status`、`promptVersion` 服务提示词页面。保存经 `Prompts.save` 并通知主 Session。`modelRetry` 提供模型预算重试状态。

### 适配代码

| 模块 | 职责 |
| --- | --- |
| `src/app/runtime.ts` | 组装部件并注入所需接口，注册路由与来源宿主，启动及停止 dsh-superagent |
| `src/app/notices.ts` | 将领域事件和执行器报告变成主 Session 通知与转送 |
| `src/app/tools/main.ts`、`src/app/tools/executor.ts` | 将主 Session 与执行器 Session 的工具参数转为核心类调用，将结果转为卡片 |
| `src/app/http.ts`、`src/app/views/`、`src/app/api.ts` | 将 HTTP 请求转为调用，将 Store 读取转为面板视图，`api.ts` 定义面板所有路由类型 |
| `src/app/resources.ts`、`src/app/links.ts`、`src/app/cards.ts` | 将资源名转为读取操作、来源消息转为链接、记录转为给模型的简明卡片 |
| `src/sources/github*.ts`、`src/sources/feishu*.ts`、`src/sources/poll.ts` | 将 GitHub 和飞书载荷转为触发与线程事实，将消息转为 CLI 调用 |
| `src/deployment.ts`、`src/setup.ts`、`src/infra/` | 部署探测与问题、CLI 传输、智能体进程环境 |

## 依赖规则

- **显式的窄依赖。** 各类接收列出所需能力的接口，多数是其他类的 `Pick`。核心类用 `ExecutorHost`、`AssessorHost`、`SessionsHost`、`SettingsHost`、`SetupHost`、`PassesHost`、`OutboxHost`。适配用 `HttpHost`、`MainToolsHost`、`ExecutorToolsHost`、`ResourceHost`、`LinkHost`、`SourceContextDeps`。各角色得到对应 Engine `Pick`。Runtime 只经这些接口传自己。来源插件注入 `orchestrator`，类型为 `SourceHost`（注册表和 `context(kind)`），类型代码只见 `SourceContext`。
- **导入边界。** `src/core` 只导入自身和 Node 哈希，不做 I/O。`src/sources` 不导入 `src/app`。面板只导入宿主类型，以及 `src/admission.ts`、`src/limits.ts`、`src/setup.ts`、`src/navigation.ts`、`src/sources/host.ts`、`src/core/errors.ts`、`src/core/reasons.ts` 的普通值，及 `src/app/api.ts` 的筛选列表。
- **每种状态仅一个写入者。** 其他组件读取，或请求写入者代为更改。

  | 状态 | 写入者 |
  | --- | --- |
  | 触发、线程、决定、工单、派工 | Engine |
  | 来源读取位置及线程元数据 `label`、`url`、`facts` 和自有键 | 该来源，经 `SourceContext` |
  | 设置及历史 | Settings |
  | 提示词版本 | Prompts |
  | 副作用行 | Effects |
  | 发件箱回执 | Outbox。Engine 消息与来源 `notify` 经 `send`，`reply` 副作用标记结果 |
  | 健康条目 | 在 `HealthBoard`（`src/infra/health.ts`）占用条目的组件，重复占用被拒。`runtime` 由 Runtime 持有且供 Passes 报告，`evals` 由 Runtime 每轮报告，`models` 由 Sessions 报告，各副作用由 Effects 报告，`worker` 由 DshExecutor 报告，各来源条目由 SourceRegistry 为该类型持有，`sync:<id>` 由 Settings 报告 |

  来源仅经 `SourceContext.tickets.bindThread` 和 `threadClosed` 调用 Engine 来改变工单。
- **请求和事实。** 请求用动词与对象命名，如 `stopTicket`、`bindThread`，可以被拒。适配器事实用过去式，如 `assignmentStarted`、`deliveryFailed`。宿主只取得自己角色所需的 Engine 类型。
- **类型化字段与来源数据归属。** 代码读取工单和授权的类型化字段。来源不在工单上存储自己的数据。工单关注的来源线程记录在工单 `follows`，来源对触发或线程记录的信息在各自 `meta`。
- **固定拒绝。** 人或智能体可能触发的拒绝是 `src/core/errors.ts` 的 `USER_ERRORS` 中的 `UserError(code, values)`。管理 API 对 `missing` 返回 404，其他返回 400，面板显示本地语言。部署问题和固定健康消息分别采用 `src/setup.ts` 的 `SetupError` 和 `src/sources/host.ts` 的 `HealthCode`，翻译方式一致。

### 来源专用依赖

部分通用模块仍直接引用 GitHub 或飞书。

- Outbox 应用飞书聊天的词数限制。
- `src/app/links.ts` 解析飞书消息链接和 `repliedTo`。它与 Runtime 通过 `feishuSettings` 读取设置。
- `src/app/resources.ts` 读取 `feishu/` 和 `github/` 原始数据，`src/app/cards.ts` 通过 `pullOf` 填工单卡片。
- Runtime 为合并或关闭的工单发送 `pullEndNotices`。
- 执行器工具用 `readPull`、`claimPull` 及 Runtime 提供的 GitHub 上下文绑定报告中的拉取请求。
- MasterAssessor 以 `readRepositoryPath` 读取仓库文件。
- Sessions 与 Prompts 仅注册 GitHub、飞书内置技能。Migration 转换这两者的模式 10 记录。
- Setup 仅探测 `SETUP_FIELDS` 的 GitHub 与飞书账号。只有这两个来源通过 `SourceContext.problem` 收到账号部署问题。

## 模块 {#modules}

| 路径 | 职责 |
| --- | --- |
| `src/index.ts` | 主插件入口，读取机器设置、启动 Runtime，并提供保存来源账号时所需的重启逻辑 |
| `src/deployment.ts` | 插件 `Config` 和 `Machine`。`resolveDeployment`、`resolveFeishuBot` 从来源设置读取仓库和账号，以执行器 Shell 的方式运行 CLI。`SETUP_FIELDS` 列出部署读取的字段。代码没有硬编码人员、账号或组织 |
| `src/setup.ts` | 部署问题 `SetupError`，含代码、修复位置和供日志、主 Session 与面板使用的英文 |
| `src/policy.ts` | 分块设置模式、策略版本、准入与授权重新验证 |
| `src/admission.ts` | 准入表值、单元格选项及默认值，供面板共用 |
| `src/limits.ts` | 用户可设值的范围，由模式验证和面板字段共用 |
| `src/kv.ts` | `KV` 中 `kv` 表的各记录族及其键、值类型与所有者，以及 Store 和 `SourceContext.state` 接受的 `Key`、`Family` |
| `src/navigation.ts` | 宿主目录列出 Session 后从面板打开它 |
| `src/core/model.ts` | 领域类型，包括类型化工单和 `MandateBasis`，以及 `threadKey`、`ticketOutcome`、`reached`、`followupOwners`、`settled`、`waitsForPerson`、`liveTicket`、`runningAssignment`、`latestAssignment`、`latestReport` |
| `src/core/ports.ts` | 端口 `Repositories`、`Policy`、`SourceScope`、`Assessor`、`Executor`、`Outbox` 及领域事件 |
| `src/core/engine.ts` | 核心入口 Engine 与角色接口 `EngineForSources`、`EngineForMainSession`、`EngineForPeople`、`EngineForSettings`、`EngineForExecutor` |
| `src/core/part.ts` | 引擎组件基类 `EnginePart` 及 `EngineOptions` |
| `src/core/intake.ts` | `Intake` 接收来源触发，送达工单，已达工单的真人消息以外送入评估 |
| `src/core/evals.ts` | `Evals` 管理线程评估和决定 |
| `src/core/tickets.ts` | `Tickets` 管理工单生命周期、关注线程、订阅和输入 |
| `src/core/assignments.ts` | `Assignments` 处理执行器事实及报告 |
| `src/core/replies.ts` | `Replies` 处理引擎渠道写入 |
| `src/core/stage.ts` | `ticketStage` 和 `canRetry` 实现 [003 执行](003-execution.md)的阶段表 |
| `src/core/errors.ts` | 用户错误 `UserError` 和 `USER_ERRORS` |
| `src/core/reasons.ts` | `Reason`、`REASONS`、`reasonText` 按代码记录引擎决定或搁置触发的原因 |
| `src/core/ids.ts` | `key` 从输入派生 ID，同样输入得到同样 ID |
| `src/core/memory.ts` | `MemoryRepositories` 用于领域测试的内存存储接口，遵循 Store 的顺序及嵌套回滚 |
| `src/core/index.ts` | 核心模块导出 |
| `src/app/runtime.ts` | Runtime 的应用组装、启动和停止 |
| `src/app/setup.ts` | Setup 及 `setupChanged`，判断保存是否影响部署读取的字段 |
| `src/app/passes.ts` | 轮次调度器 Passes |
| `src/app/outbox.ts` | Outbox，包括引擎的 `Outbox` 端口、消息回执和负责发送的 `reply` 副作用 |
| `src/app/notices.ts` | 主 Session 通知和转送，含 `eventNotice`、`reportRelay`、`resultRelay`、`followupRelay` |
| `src/app/store.ts` | Store 及发件箱消息回执 `Receipt` |
| `src/app/store-read.ts` | `storeReads` 为视图、工具和来源轮询提供只读查询 |
| `src/app/migration.ts` | 从模式 10 一次性迁移至 11，将各记录写为当前形态 |
| `src/app/effects.ts` | 副作用队列 Effects |
| `src/app/versions.ts` | `Versions` 以有编号的快照及当前指针保留设置和提示词 |
| `src/app/cache.ts` | `TextCache` 在容量限制内缓存文本，优先丢弃最近最少使用项 |
| `src/app/settings.ts` | 设置组件 Settings |
| `src/app/settings-history.ts` | `policyHistory` 列出每次设置保存及与前一版本的差异 |
| `src/app/prompts.ts` | Prompts、可覆盖的 `builtInParts`，以及按角色排序段落的 `promptParts` |
| `src/app/context.ts` | 从 `prompts/` 读内置提示词，及 Session 读取的交谈记录 |
| `src/app/skill-files.ts` | 打包文本，包括把单句行合成段落的 `promptFile` 与内置技能 |
| `src/app/sessions.ts` | Session 管理组件 Sessions |
| `src/app/delivery.ts` | `AgentDelivery` 每请求 ID 仅送一次消息给 DeepSeek Harness 智能体，跨 Session 恢复亦然 |
| `src/app/retry-health.ts` | `RetryHealth` 找出等待模型预算重试的 Session，供 `models` 使用 |
| `src/app/role-models.ts` | 解析评估和执行器模型，为新 Session 设置角色模型 |
| `src/app/assessment.ts` | MasterAssessor、研判模式及 `orchestrator_eval` 返回的窗口 |
| `src/app/execution-environment.ts` | 执行环境变量、工单变量值、目录根与提示词行，由 `src/app/prompts.ts` 填入模板 |
| `src/app/source-context.ts` | `sourceContextOf` 提供各来源类型的 `SourceContext` |
| `src/app/links.ts` | `sourceLink` 给出触发消息页面，`candidateCard` 生成候选卡片 |
| `src/app/cards.ts` | 给模型的触发、工单、线程与决定卡片，工单卡状态集 `TICKET_STATES`，以及 `textPage` |
| `src/app/resources.ts` | `RESOURCES` 和 `readResource` 定义各角色 `orchestrator_read` 的资源 |
| `src/app/tools/tool.ts` | `Tool` 类型、两角色共用的 `readTool`（`orchestrator_read`），以及 `AcknowledgementSchema` |
| `src/app/tools/main.ts` | 主 Session 工具 |
| `src/app/tools/executor.ts` | 执行器 Session 工具 |
| `src/app/http.ts` | `/orchestrator/api` 路由、同源检查、请求限制及错误状态码 |
| `src/app/api.ts` | `Api` 定义各路由参数、查询、正文、响应及列表筛选。仅导入类型，供面板打包 |
| `src/app/views/text.ts` | 视图的单行纯文本 `preview`、无 HTML 的 `markdown`，以及 `plain` 和 `readable` |
| `src/app/views/records.ts` | 共享记录行，含触发、工单、线程、决定、渠道链接，以及一次请求所见的跟进处理者 `ownersOf` |
| `src/app/views/tickets.ts` | 按阶段的工单列表、详情、授权依据及执行器负载 |
| `src/app/views/threads.ts` | 线程列表、时间线、搜索和决定列表 |
| `src/app/views/sources.ts` | 各来源状态、最近一天计数，以及当天过滤和丢弃的记录 |
| `src/app/views/settings.ts` | 设置页视图，含各块及修订号、各来源设置及表单、执行环境 |
| `src/app/views/overview.ts` | 总览中的待人工工单、问题、最近一天活动和负载 |
| `src/executor/dsh.ts` | DshExecutor、`WorkerSlots`、`ticketExecution`、`inputMessage` 和 `mandateInstructions` |
| `src/executor/background.ts` | DeepSeek Harness 中执行器的 Shell 后台任务（`ctx.jobs`）及子智能体（`ctx.subagents`）。包含 `runningJobs`、`untilQuiet`、`killJobs`、`collectJobs`、`stopSubagents`、`stopBackground`、`until`，以及子智能体停止导致回合被取消的执行器 `cancelled` |
| `src/infra/commands.ts` | CLI 传输 `Commands`，含 `run`、限定配置仓库且经过验证的 `api` 与 `pages`、机器人身份的 `lark`、`git`。`CliError` 携带输出的错误码，如 GitHub HTTP 状态。无输出时报告结束方式，省略参数。`validItems` 跳过并统计列表里的异常条目 |
| `src/infra/environment.ts` | 命令包装程序、git 配置与凭据助手、`runAsWorker`，以及进程环境和工单目录检查 |
| `src/infra/paths.ts` | 打包文件所在的包根目录 |
| `src/infra/text.ts` | 词数统计与聊天消息长度限制，以及 `fill` 和 `sameName` |
| `src/infra/health.ts` | `HealthBoard` 管理各组件健康条目，每项只能由一个写入者占用 |
| `src/sources/kind.ts` | 来源类型协议 `SourceKind` |
| `src/sources/registry.ts` | 来源注册表 `SourceRegistry` |
| `src/sources/host.ts` | `SourceHost`、`SourceContext`、`Health`、`health` 及固定健康文本 |
| `src/sources/poll.ts` | GitHub 与飞书共享的 `POLL_HORIZON_MS`、`polled`、`cursorAt` 及把读取失败保存在 `pollError` 的 `pollThreads` |
| `src/sources/github.ts` | GitHub 类型与插件入口（`./github-watch`），轮询通知、在办工单拉取请求及 CI、订阅线程 |
| `src/sources/github-trigger.ts` | 将 GitHub 评论、评审、Issue 正文和 CI 变化转为触发，并生成 GitHub 地址 |
| `src/sources/github-pull.ts` | 拉取请求规则，含 `claimPull`、`observePull`、向 Engine 报告关闭及结束通知 `pullEndNotices` |
| `src/sources/github-channel.ts` | GitHub 评论和评审线程回复渠道，返回 `sent` 或 `gone` |
| `src/sources/github-read.ts` | CI 快照、仓库读取、`github/` 资源，以及按页读 Issue 或拉取请求对话的 `githubThreadContext` |
| `src/sources/feishu.ts` | 飞书类型及插件入口 `./feishu-watch` |
| `src/sources/feishu-trigger.ts` | 统一把飞书实时事件、历史和话题分页的消息转为触发 |
| `src/sources/feishu-loops.ts` | 飞书事件消费、历史恢复、群名称及订阅话题轮询 |
| `src/sources/feishu-channel.ts` | 飞书话题回复渠道，返回 `sent` 或 `gone` |
| `src/sources/feishu-read.ts` | `feishu/` 读取触发消息、根、父和话题，`feishuThreadContext` 向研判提供这些内容及图片 |
| `src/sources/admission-context.ts` | 研判初始窗口，经对应类型读取线程前几页和触发周围消息 |
| `src/sources/feishu-image.ts` | 读取飞书消息图片，作为研判 Session 的附件 |
| `src/client/index.tsx` | 客户端插件入口，含侧边栏入口、主面板和 DeepSeek Harness 插件管理器页面 |
| `src/client/app.tsx` | 面板页眉、搜索、术语表、标签页及当前路由的页面 |
| `src/client/provider.tsx` | 给各页提供文案、API 调用、导航、通知、状态轮询，以及重启时快速轮询的 `restart` |
| `src/client/api.ts` | 由 `src/app/api.ts` 提供类型的管理 API 调用及轮询，以及评估页决定筛选 |
| `src/client/route.ts` | 标签页、设置分组、`parseRoute` 解析的类型化路由及最后打开的设置分组 |
| `src/client/overview.tsx` | 总览页 |
| `src/client/source.tsx`, `trigger.tsx`, `eval.tsx`, `execution.tsx` | 每个流程阶段一个模块，显示状态及相关设置 |
| `src/client/thread.tsx`, `ticket.tsx` | 记录详情页，含线程时间线，以及工单的授权、输入和派工 |
| `src/client/settings.tsx` | 设置选项卡的分组导航与当前分组 |
| `src/client/settings-kit.tsx` | 设置组件，包括各阶段共享设置、`useBlockDraft`、普通及来源字段和保存历史 |
| `src/client/prompts.tsx` | 提示词设置。页面拥有读取视图、编辑器拥有草稿，编辑、完整提示词及历史基于二者渲染。内置段落编辑器显示更新的默认值，并保留或移除覆盖 |
| `src/client/prompt-config.ts` | 按团队段落、技能名、内置段落（`part/<key>`，使用 `withOverride`）及视图段落标题操作配置，并用纯函数对比完整提示词的行 |
| `src/client/deployment.tsx` | 部署设置，也显示在 DeepSeek Harness 插件管理器中 |
| `src/client/draft.tsx` | 设置草稿、`draftReducer`、草稿状态与更新修订的合并、保存栏与其 `saveBarText` |
| `src/client/controls.tsx` | 本地版 DeepSeek Harness 控件，沿用标记、键盘行为和设计标记。扩展包无需导入 `@deepseek-ai/dsh-client-ui-primitives`。控件不读上下文 |
| `src/client/widgets.tsx` | 读取面板上下文的共享小组件，包括分区、页头、加载状态、时间、链接、确认操作、部署检查及 Markdown |
| `src/client/rows.tsx` | 工单、线程和决定的共享记录行，线程标签及连续自动消息折叠 |
| `src/client/markdown.ts` | 报告和问题支持的 Markdown 子集及消息中的裸地址，拆为块和行内部分 |
| `src/client/text.ts` | 按键读取文案，以及领域值、原因、发送者与时间措辞 |
| `src/client/marks.ts` | 视图状态标记，含工单或线程阶段、来源状态、决定结果，各有圆点、图标、色调和标签 |
| `src/client/locales.ts` | 全部双语文案及 [001 领域模型](001-domain.md)的术语表 |
| `src/client/client.css`, `css.d.ts` | 面板样式表，以文本加载 |

`src/sources/github.ts` 和 `src/sources/feishu.ts` 也是来源插件的入口，由 `tsdown.config.ts` 构建并在 `package.json` 导出为 `./github-watch` 和 `./feishu-watch`。扩展包的 `cordis.patch.yml` 插入三个插件，默认关闭飞书。

## 测试 {#tests}

| 测试 | 范围 |
| --- | --- |
| `tests/core-engine.spec.ts` | 在内存存储接口上测试领域规则，包括接收、评估、扇出、恢复、停止、派工中断、暂停、策略变更、报告及结果、关联、回复、送达失败和关闭问题 |
| `tests/stage.spec.ts` | 逐条验证工单阶段 |
| `tests/policy.spec.ts` | 来源范围、准入、准入表、授权重验、版本、迁移及研判结果 |
| `tests/registry.spec.ts` | `SourceRegistry` 实例、验证、策略部分、渠道和线程上下文 |
| `tests/sources.spec.ts` | 用 `SourceContext` 测试飞书及 GitHub 的转换、轮询、读取位置、拉取请求规则与健康 |
| `tests/commands.spec.ts` | 以部署账号调用 CLI、渠道返回值及限定仓库的 GitHub 调用 |
| `tests/feishu-read.spec.ts`, `tests/github-read.spec.ts` | 飞书和 GitHub 读取 |
| `tests/admission-context.spec.ts`, `tests/feishu-image.spec.ts` | 研判线程窗口和飞书图片读取 |
| `tests/assessment.spec.ts` | 研判器按评估保留的数据及释放时机 |
| `tests/background.spec.ts` | 等待执行器的 Shell 任务与子智能体，包含完成唤醒和宿主停止 |
| `tests/bundle-patch.spec.ts` | 以 DeepSeek Harness 的方式读取扩展包补丁及其中定义的执行器预设 |
| `tests/effects.spec.ts` | 副作用队列合并、限制、退避重试、健康和退出 |
| `tests/passes.spec.ts` | 每次一轮，轮中请求合并至下一轮，以及轮次失败报告的运行时健康 |
| `tests/outbox.spec.ts` | 运行中 Runtime 的 Outbox，处理暂停或未安装来源时消息保持等待 |
| `tests/cache.spec.ts` | 文本缓存 `TextCache` |
| `tests/queue.spec.ts` | Runtime 经副作用队列进行的工作，以及早期版本的存储内容 |
| `tests/followups.spec.ts` | 真人跟进通知、相关工具和消息突发的成本，以及交回、上下文关注与主 Session 备注 |
| `tests/health.spec.ts` | 每部件一个健康条目，由该部件的下一次成功清除 |
| `tests/delivery.spec.ts` | 消息送达 `AgentDelivery` |
| `tests/retry-health.spec.ts`, `tests/role-models.spec.ts` | 模型预算重试及两个角色的模型 |
| `tests/runtime.spec.ts` | 在模拟 DeepSeek Harness 宿主上通过工具和 HTTP 测试全应用 |
| `tests/tools.spec.ts` | 两角色的 `orchestrator_read`，及主 Session 其他工具的形态和检查 |
| `tests/runtime-concurrency.spec.ts` | 并行工作，包括轮次中的触发、送达和启动期间工单的变化 |
| `tests/http.spec.ts` | 同源和回环校验、错误状态码、请求体限制、路径参数和查询 |
| `tests/settings.spec.ts` | 保存与模型或账号检查并发、保存超越策略同步，以及暂停、同步和设置块的拒绝 |
| `tests/views.spec.ts` | 管理视图从 Store 派生的数据，例如丢弃消息所属线程 |
| `tests/timeline.spec.ts` | 线程分页、触发相邻消息的时间与 ID 排序，及触发时间的统一格式 |
| `tests/migration.spec.ts` | 模式 11 迁移、各记录的新格式，以及对更早模式的拒绝 |
| `tests/store.spec.ts` | SQLite 和内存的存储接口及工作集、键值区、`KV` 的各键只在 `src/kv.ts` 和迁移中写出，以及设置历史和查询 |
| `tests/prompts.spec.ts` | 提示词验证、组装和版本 |
| `tests/cards.spec.ts` | 逐文件验证内置文本须陈述的规则 |
| `tests/model-surface.spec.ts` | 检查模型读取的工具、提示词、技能和输入是否符合工具模式、执行环境、术语表和各角色大小预算 |
| `tests/deployment.spec.ts`, `tests/environment.spec.ts`, `tests/index.spec.ts` | 插件配置和部署、智能体进程环境、插件入口 |
| `tests/service-script.spec.ts` | 用模拟 `ps`、`tmux`、`dsh` 测试 `scripts/dsh-superagent` |
| `tests/client.spec.tsx`, `tests/navigation.spec.ts`, `tests/controls.spec.tsx` | 客户端插件注册与轮询、Session 跳转和路由记忆、本地控件，以及面板导入无循环 |
| `tests/panel-overview.spec.tsx`, `panel-source.spec.tsx`, `panel-trigger.spec.tsx`, `panel-eval.spec.tsx`, `panel-execution.spec.tsx` | 使用按路由响应的模拟管理 API 测试面板各页 |
| `tests/panel-settings.spec.tsx`, `panel-prompts.spec.tsx`, `panel-deployment.spec.tsx`, `panel-panel.spec.tsx` | 设置分组、草稿、历史、提示词、部署页，以及搜索、术语表和路由记忆 |
| `tests/draft.spec.ts`, `tests/prompt-config.spec.ts`, `tests/markdown.spec.ts`, `tests/marks.spec.ts` | 草稿状态、合并与保存栏文案，提示词分段与行差异，Markdown 子集及链接，各状态标记 |
| `tests/locales.spec.ts`, `tests/styles.spec.ts` | 双语文案和样式表 |
| `tests/class-docs.spec.ts` | `src` 中每个类之前均有 JSDoc |
| `tests/docs.spec.ts` | 编号文档仅链接较早篇目，本地链接有效，无冲突标记，且架构表索引涵盖所有模块与测试 |

`tests/fixtures/` 保存共享设施。`host.ts` 模拟 DeepSeek Harness 宿主，`panel-server.ts` 和 `panel.tsx` 提供模拟管理 API 与页面外围面板，`deployment.ts` 提供解析后的部署，`git.ts` 为各测试启动的 git 设置环境且不指定仓库，另有 `async.ts`。

## 持久化

只有 Store 打开 SQLite 文件 `<stateDir>/orchestrator.sqlite`。

| 表 | 内容 | 写入者 |
| --- | --- | --- |
| `trigger` | 各触发及其 `at`。Engine 接收时用 `Date#toISOString` 统一时间格式，便于按字符串比较 | Engine |
| `disposition` | 触发去向，含来源原因代码的 `filtered`、评估和决定、扇出或关联到的工单、是否重新排队、交回者及原因、确认或回答者 | Engine |
| `trigger_thread` | 各触发的所属线程、时间及是否真人发送。按时间再按 ID 查线程而无需扫描全部触发。时间线从 `<at>\|<id>` 游标继续，不跳过同一时刻的项 | Store，随触发写入 |
| `thread` | 订阅、关注上下文的工单、待评估触发、当前评估、过期计数、`meta`。排队或评估时生成列 `active` 有值，有工单订阅时生成列 `subscribed` 为其来源 | Engine，来源写 `meta` |
| `ticket` | 工单及授权、起源、执行、派工、渠道、输入、关注线程。未结束时生成列 `open` 有值，有未送达输入或最新派工待启动、运行中时 `active` 有值 | Engine |
| `decision` | 按线程保存决定 | Engine |
| `effect` | 每类每键的副作用、载荷、顺序、失败次数、最近错误和到期时间 | Effects。模式 11 迁移将旧版为主 Session 保存的工作入队 |
| `outbox` | 按 ID 保存渠道消息回执及对应工单、`status`（`pending`、`sent`、`dropped`），防止重复入队。丢弃消息另存 `dropped` 生成列（时间）及原因代码。等待消息的 `reply` 副作用记录尝试次数 | Outbox |
| `kv` | 按键保存其余记录 | 定义该键的部件 |

生成列由行的 JSON 计算，在对应记录集合之外为空。每个生成列在其集合上建索引，因此每轮只读活动工作。较旧数据库缺少此列时，Store 打开后添加。

`KV`（`src/kv.ts`）定义各记录的所有者、键及类型。读写使用这些条目，只有迁移代码引用旧键。

| 记录 | 键或内容 |
| --- | --- |
| 模式 | 当前模式版本 |
| 设置版本 | `settings-revision`、`settings-version:<n>`、`settings-block-revision:<block>`，快照包含来源、策略版本和受影响工单 |
| 提示词版本 | `prompt-revision`、`prompt-version:<n>` |
| 主 Session | `master-id` |
| Session 提示词历史 | `session-prompts:<session id>` |
| 来源状态 | 读取位置（如 `github-cursor:<number>`）、拉取请求 CI 指纹、已见飞书话题消息。键以类型或 `thread-` 加线程键开头 |
| 显示名称 | `source-labels:<source id>` |

问题关闭记录在决定中。读取输入时按工单渲染文本，两者均无需独立键值记录。

读取缓存使用有大小限制的内存 `TextCache`，重启后丢失。分页读取来源原始记录或提示词预览的 Session 在重启后须从偏移 0 重新读。接收后解析的飞书链接也这样缓存，按链接搜索只有当前进程生命周期中读过该链接才找得到。

目前还未清理旧记录。`trigger`、`disposition`、`decision` 行，已结束的工单及其线程，发件箱回执，以及 `kv` 中各设置修订、提示词版本、各 Session 使用的修订和来源为每个线程、Issue 或拉取请求保存的记录，都会持续增长而无上限。

`SCHEMA_VERSION` 只增加。数据库版本较新时拒绝启动。`src/app/migration.ts` 启动时把预发行模式 10 一次性升级，更早版本会拒绝。

## 面向模型的接口

### 主 Session 工具

主 Session 有 14 个应用工具。

| 用途 | 工具 |
| --- | --- |
| 读取和路由 | `orchestrator_read`、`orchestrator_route` |
| 管理工单 | `orchestrator_ticket_retry`、`orchestrator_ticket_request_status`、`orchestrator_ticket_note` |
| 重新评估 | `orchestrator_trigger_requeue` |
| 主动工作研判 | `orchestrator_eval`、`orchestrator_eval_read`、`orchestrator_eval_decide` |
| 沟通和取消订阅 | `orchestrator_reply`、`orchestrator_thread_unsubscribe` |
| 配置 | `orchestrator_settings_save`、`orchestrator_policy_sync`、`orchestrator_prompts_save` |

`orchestrator_route` 按顺序接收 1–20 个决定，各接单、关联、停止或忽略执行独立 Engine 命令。也可以直接从卡片忽略推断候选。`orchestrator_ticket_note` 发送的事实只用作上下文。

保存设置选择 `policy`、`eval`、`executor`、`pause` 或 `source`，最后一种还须填写来源 ID。提示词保存带 `preview: true` 时只组装文本。

主 Session 也有 DeepSeek Harness 的 `skill`、`bash`、`read`、`read_image`、`job_output`、`job_list`、`job_kill`。避免读代码是由提示词规定的。

### 预设和等待限制

新主 Session 使用 `dsh-superagent-router`（`ROUTER_PRESET`）。Shell 命令和任务等待在 5 秒后返回。如果 Web UI 在第一轮之前选了其他预设，`Sessions` 会恢复主 Session 预设，执行器则恢复 `WORKER_PRESET`。

`src/app/sessions.ts` 的 `noWait` 防护拒绝用 `sleep` 作命令的 Shell 调用、超过 30 秒的 `timeoutMs`、超过 5 秒的 `job_output` 等待。报告和任务结果会自动到达，等待会延迟新候选。

仍使用 `standard` 的主 Session 也须为前台命令和任务等待设置显式时限，否则默认会阻塞 60 秒、30 秒。宿主通过 `presetForSession` 确定预设，回落到 Session 投影或头部。读不到时假定 `standard`。

### 执行器工具

每个执行器有六个应用工具。

| 工具 | 用途 |
| --- | --- |
| `orchestrator_read` | 读取自己工单可访问的资源 |
| `orchestrator_ack` | 确认请求 |
| `orchestrator_report` | 报告进展或结果，按规则绑定拉取请求 |
| `orchestrator_thread_unrelated` | 移除无关的关联线程，交回其跟进并向主 Session 说明原因 |
| `orchestrator_thread_follow` | 为上下文订阅相关线程，并通知主 Session |
| `orchestrator_trigger_handback` | 将消息交回一次，候选携带原因 |

仍有其他工单负责，或该工单从未负责该消息时，交回返回 `queued: false`。例如机器人消息会独立评估。

执行器预设在 `cordis.patch.yml` 中定义，通过 `WORKER_PRESET` 选用。`src/app/sessions.ts` 的 `WORK_TOOLS` 保留可用的文件、搜索、Shell、任务、网络、技能、待办和子智能体工具。执行器不获得向人提问或展示、修改配置档、在槽位外调度、启动其他 Session 或向其发消息、编辑外部文档的工具。工单结束后拒绝工具调用。

### 结果形态和研判上下文

路由结果用 `{decision?, reason, ticket?}`。`orchestrator_route` 返回 `{results}`，保持顺序并添加各 `trigger_id` 和 `kind`。无效或拒绝的项返回 `refused` 和原因，其余项继续。

设置和提示词保存返回已存配置。策略同步返回来源、允许名单大小，以及 `added` 和 `removed` 的名称。

`orchestrator_eval` 返回上下文。指令在 `runtime/admission`（`prompts/admission.md`），规则在 `runtime/policy`。上下文包括：

- 最多 4,000 字符的触发文本，图片 ID 及本批其余触发。
- 最多八项 `related_tickets`，在办优先，另有 `tickets_total`。
- 评估的 `policy_version`。
- 线程窗口，含最早五条及触发前后各五条。格式 `{id, from, at, text}`，通常限 400 字符，紧邻的前后各两条限 1,200 字符。截断项含 `chars`，图片引用用 `images`。
- 其他已加载消息以 50 字符的 `{id, from, preview}` 摘要表示，`orchestrator_eval_read` 按 ID 展开。

工单卡片从 `src/app/cards.ts` 的有限集合 `TICKET_STATES` 取值，包括 `person/review`、`working/queued` 等在办阶段或结束结果。接单、研判和 `orchestrator_ack` 的确认一律最多 100 词。

### 读取资源

`src/app/resources.ts` 的 `RESOURCES` 定义资源，并生成工具的 `resource` 说明。

| 资源 | 内容 |
| --- | --- |
| `tickets`、`triggers`、`threads`、`decisions` | `{items, next_offset}` 分页列表，活动列表最新在前 |
| `decision/<id>` | 一个决定 |
| `thread/<key>` | 标签、工单、最近决定和一页触发 |
| `trigger/<id>` | 消息正文、被回复的触发和相邻消息，不含 CI 运行 |
| `ticket/<id>` | 关联 ID、来源批次触发、线程、派工和输入的首页 |
| 工单子资源 | `/assignments`、`/inputs`、`/assignment`、`/result`、`/report/<assignment id>`、`/transcript`、`/message/<n>`、`/input/<id>` |
| `settings`、`settings/<block>` | 修订号和摘要，或可直接保存的完整块 |
| `prompts`、`prompts/<revision>`、`prompts/current`、`prompts/defaults`、`prompt-preview/<id>` | 提示词配置与组装文本 |
| `models`、`models/<provider>` | 可用模型 |
| `feishu/<trigger id>/…`、`github/…` | 来源原始记录，见各来源技能 |

仅关注上下文的工单线程标 `context`，来源绑定标 `bound`。派工分页最新在前并含报告预览。通过 `next_offset` 翻页。`/input/<id>` 接受输入名称或 ID。`settings` 返回较小块的完整内容以及策略与来源摘要。

来源资源涵盖消息周边、`github/pulls/<n>/thread/<comment id>` 和 `github/commits/<sha>/checks`。原始记录的消息统一成 `{id, from, at, text, reply_to?, path?, line?, url?}`。

执行器 Session 只读自己的工单、线程、到达或原始请求批次内的触发、曾用提示词版本及原始记录。页面省略无权读取的 ID、决定及其他工单。

页面显示的 ID 都可通过上述资源继续读取，因此 Session 可从一个对象查到下一个。评估 ID、策略版本等不可用作查询的哈希不会显示。

文本一页默认 4,000、最多 8,000 个 UTF-16 代码单元，列表默认 20 项、最多 50 项。旧版 `event/`、`task/`、`observation/` 仍可解析。

### 送达 Session 的消息

以下消息会送入主 Session 的回合。

| 消息 | 内容 |
| --- | --- |
| 候选 | 批次触发卡、线程、`related_tickets`、`tickets_total`、`delivered_to`、Issue 或拉取请求链接引用的工单、`handed_back` 原因、下一步 |
| `follow_up` | 执行器看到的单条消息、`replies_to`、收件工单，以及由执行器判断、主 Session 只可停止的提醒 |
| `worker_report` | 工单卡、原触发、状态及最多 600 字符摘要，截断时含 `chars` 与读取指针 |
| `worker_attention` | 携带问题的工单卡 |

`ticket_ended`、`settings_saved`、提示词保存、触发重新排队、订阅取消及关注上下文等通知注入时不唤醒主 Session。设置通知注明块、变更路径和 `read: settings/<block>`。主 Session 自己完成的保存、重新排队、取消订阅或关联不会重复通知。

执行器收到内嵌的派工和输入。首条消息包含标题、最多 1,500 字符派工文字及起源触发卡。输入包含最多 600 字符的触发卡和 `replies_to`，或输入纯文本。截断时才给资源指针。

### 仅面板可用的操作

关闭未完成决定、重新部署检查、刷新来源显示名，以及把执行器负责的真人跟进送评，只能在面板执行。`orchestrator_trigger_requeue` 会拒绝最后一项。其他面板操作均有对应工具。

多数内置指令在 `prompts/*.md`，每行一句，由 `promptFile` 合并。来源技能在 `skills/dsh-superagent-*/SKILL.md`。工具说明和重启恢复备注等固定通知留在代码中。研判指令集中于 `prompts/admission.md`。

`tests/model-surface.spec.ts` 检查接口是否发生不一致。[004 提示词](004-prompts.md)说明团队可以编辑的部分。

## 配置热加载

除了 `stateDir`，各插件配置键可在线变更。面板部署设置和 DeepSeek Harness 插件管理器通过宿主配置表单编辑。宿主写入 `cordis.patch.yml` 并原位更新，dsh-superagent 每次使用时读取限制，无须重启。

改变部署所读来源字段（如账号 CLI），或者在等待部署时保存设置，会重启 dsh-superagent。重启期间 DeepSeek Harness 设置服务不提供该条目。重启后 dsh-superagent 要求服务重新读取，打开的表单恢复可编辑。

## 用真实数据审查改动

让 `DSH_HOME` 指向临时目录并创建新的配置档。复制备份数据库，关闭所有来源、暂停处理并移除主 Session ID。为 GitHub 和飞书 CLI 配置只读替身。

## 待解决的问题

- 信任范围。哪些触发字段可视为可信，例如来源报告的行为者和线程归属，哪些应按不可信数据处理，例如消息正文和引用。
- 部署隔离。让智能体配置档使用独立、固定版本的 DeepSeek Harness，避免其他安装升级造成故障。
