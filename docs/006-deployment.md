# 006 部署

本指南介绍如何安装、配置和运行 dsh-superagent，涵盖账号、启动检查、升级和故障排查，以 [001 领域模型](001-domain.md)至 [005 管理面板](005-panel.md)为基础。

## 运行组件

- **专用 DeepSeek Harness 配置档。** 本指南称为 `superagent`，由 Web 配置档模板创建。它加载扩展包，在 `127.0.0.1` 提供面板。插件会更改进程级 `PATH` 和 git 设置，且该进程需要独立重启和升级，请与日常工作的配置档分开。
- **智能体 GitHub 账号。** 智能体用该账号评论、推送分支和创建拉取请求，通过只登录该账号的 GitHub CLI 操作。
- **可选的飞书机器人。** 用于接收聊天请求。

插件配置保存状态目录和机器限制。其余通过面板设置：在来源页设置仓库和账号，在策略中设置允许名单，在执行中设置执行器目录和命令。

```mermaid
flowchart TB
  accTitle: 专用 DSH 配置档的部署关系
  accDescr: 操作人员通过本机 Web 面板管理专用配置档。该配置档使用独立的 GitHub 账号和可选的飞书机器人，保存状态库和工单目录。
  operator[操作人员浏览器] -->|本机回环地址| panel[Superagent Web 面板]
  subgraph profile[专用 DeepSeek Harness Web 配置档]
    panel --> runtime[dsh-superagent 运行时]
    runtime --> state[状态目录：SQLite、锁、工作目录]
  end
  runtime -->|智能体账号的 gh| github[一个 GitHub 仓库]
  runtime -->|可选：机器人的 lark-cli| feishu[已配置的飞书会话]
  runtime --> model[DeepSeek Harness 模型提供商]
```

### 权限与隔离

扩展包为执行器定义 `dsh-superagent-worker`，为主 Session 定义 `dsh-superagent-router`。两者会显示在 DeepSeek Harness 的预设列表中，仅供 dsh-superagent 使用。请保留配置条目，个人 Session 应选用自己的预设。应用需要它们来创建和恢复 Session。

在 Web UI 打开空白的受管 Session 时，可能选中配置档默认预设。dsh-superagent 会在第一轮之前恢复相应角色的预设。

两个预设均以操作人员的操作系统身份使用 `danger-full-access` 运行，并读取订阅线程消息。账号包装脚本默认选择智能体凭据，执行器仍可按路径执行程序、读取操作人员的主目录。需要进程隔离时，请使用仅持有智能体凭据的专用操作系统账号。

## 前置条件

- Node.js 22.19+ 或 24+、pnpm、git 2.32+、Python 3.8+ 和 tmux。
- GitHub CLI（`gh`）2.48 或更新版。来源的 CLI 字段须指向 `gh` 或 `lark-cli` 的包装脚本，宿主依赖其子命令和输出格式。
- github.com 上的仓库。GitHub Enterprise Server 暂不支持。要给每张工单创建检出目录，保留一份本地克隆供准备命令添加 worktree。目标仓库使用 Git LFS 时安装 `git-lfs`。
- 为 DeepSeek Harness 配置模型提供商。未在评估或执行设置指定模型时，dsh-superagent 使用配置档的默认模型。
- 使用飞书时需 `lark-cli`（已测试 1.0.90）和启用机器人的飞书或 Lark 应用。

## 账号 {#accounts}

### 智能体 GitHub 账号 {#agent-github-account}

1. 为智能体创建 GitHub 用户账号，并授予仓库写权限。dsh-superagent 需要读取账号通知，因此不能用 GitHub App 代替。
2. 为它配置只使用该账号凭据的 GitHub CLI。

   ```sh
   mkdir -p ~/.local/bin
   cat > ~/.local/bin/gh-agent <<'EOF'
   #!/bin/sh
   GH_CONFIG_DIR="$HOME/.config/gh-agent" exec gh "$@"
   EOF
   chmod +x ~/.local/bin/gh-agent
   gh-agent auth login
   gh-agent api user --jq .login
   ```

   以智能体账号登录，最后一条命令打印登录名。dsh-superagent 用同一方式读取。

### 飞书机器人（可选） {#feishu-bot-optional}

1. 创建启用机器人能力的自建应用，授权接收消息事件、读写聊天消息、读取群成员，然后发布应用版本。
2. 给机器人配置专用的 `lark-cli` 和包装脚本，并限制为机器人身份。

   ```sh
   LARKSUITE_CLI_CONFIG_DIR="$HOME/.lark-cli-dsh-superagent" lark-cli config init --app-id <cli_…> --app-secret-stdin
   LARKSUITE_CLI_CONFIG_DIR="$HOME/.lark-cli-dsh-superagent" lark-cli config strict-mode bot --global
   cat > ~/.local/bin/lark-bot <<'EOF'
   #!/bin/sh
   export LARKSUITE_CLI_CONFIG_DIR="$HOME/.lark-cli-dsh-superagent"
   exec lark-cli "$@"
   EOF
   chmod +x ~/.local/bin/lark-bot
   ```

   第一条命令从标准输入读取应用密钥。请使用独立配置目录。`lark-cli` 对每个应用 ID 只允许一个配置档，而你的个人配置可能已经含该应用的用户登录。

   宿主拒绝能以用户身份操作的 CLI，并从机器人配置读出应用 ID、飞书或 Lark 品牌及机器人的 `open_id`。

   两份配置共享系统钥匙串中的应用密钥条目。只移除机器人配置时，删除其目录即可。`lark-cli config remove` 会影响共享密钥。

## 安装 {#install}

在尚无 `superagent` 配置档的机器上运行一次。

```sh
npm install -g @deepseek-ai/dsh@0.2.1-rc.3
git clone <this repository> dsh-superagent && cd dsh-superagent
pnpm install && pnpm build
dsh superagent --from-default-profile web --dump-config > /dev/null
dsh plugin --profile superagent add "link:$PWD"
```

上面固定使用公开版本，其他版本须满足 `package.json` 的 `engines.dsh`。

第 4 条命令从 DeepSeek Harness Web 模板创建 `~/.dsh/profiles/superagent`。第 5 条安装此扩展包。可设置 `DSH_HOME` 改变默认的 `~/.dsh` 位置。

配置档创建命令仅适用于新安装。已有配置档时会被替换，并删除含机器配置的 `cordis.patch.yml`，升级时请跳过。

## 机器配置 {#machine-configuration}

把[示例 `profile.cordis.patch.yml`](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/examples/profile.cordis.patch.yml) 复制到 `~/.dsh/profiles/superagent/cordis.patch.yml`，替换该文件，并替换每个 `<placeholder>`。接入飞书时启用其中的 `dsh-superagent-feishu` 条目。`webserver` 条目设置面板端口。

| 键 | 必填 | 含义 |
| --- | --- | --- |
| `stateDir` | 是 | 绝对路径，内含数据库、锁、`worker-bin` 中的命令包装程序、智能体的 git 配置，以及默认放在 `work` 下的工单目录。升级前需备份 |
| `promptMaxChars`、`admissionContextMaxPages`、`admissionContextTimeoutMs` | 否 | 可保存提示词配置的大小上限，以及一次研判可在多少时间内读取多少页线程 |

首次启动后，可在**设置 → 部署**或 DeepSeek Harness 插件管理器中编辑机器限制，更改无需重启。`stateDir` 无法在此修改。无效值或未知键会阻止启动，日志会指出具体键。

## 启动与停止 {#start-and-stop}

```sh
scripts/dsh-superagent start
scripts/dsh-superagent status
```

`start` 在名为 `dsh-superagent` 的 tmux Session 里运行 `dsh --profile superagent`，其他配置档采用 `dsh-<profile>`。最多等 1 分钟，直到运行时就绪或报告部署要求。首次运行会打印缺失的设置信息。重复实例会被拒绝，包括通过其他方式启动的实例。

`stop` 和 `restart` 请求正常退出，最多等待执行器 5 分钟。它们不会强制终止进程或影响其他 tmux Session。

`status` 打印进程 ID、健康状况及部署问题。配置档或端口不同时，使用 `--profile`、`--url`，或设置 `DSH_SUPERAGENT_PROFILE`、`DSH_SUPERAGENT_URL`。

`status`、`start` 和 `restart` 使用四种退出码。

| 退出码 | 含义 |
| --- | --- |
| 0 | 服务正常运行 |
| 1 | 未运行、重复运行、无响应或运行时报错，重启有可能修复 |
| 2 | 服务在运行，但来源、策略同步（`sync:<source id>`）等运行时以外的组件报错，重启无法修复 |
| 3 | 服务运行中，等待完成部署配置，重启无法修复 |

仍在启动的来源算正常。如果部署检查无法检查飞书机器人，也算正常运行。

`status` 在 `errors` 下返回故障组件和详情，在 `setup` 下返回部署要求。`start` 和 `restart` 将问题逐行打印。服务始终未启动时退出 1。只有主动 `stop` 会暂停自动恢复。

各配置档将日志和控制文件放在 `.artifacts/` 下。

- 启动日志为 `dsh-superagent-<profile>-<date>-<time>-<pid>.log`，`pid` 是脚本进程 ID，保留最新 20 份。
- 控制文件位于 `control/profiles/<profile>/`，含停止标记、锁及进程 ID。

打开日志打印的 URL，然后在侧边栏选择 **Superagent**。

### 每小时检查 {#hourly-check}

在平时使用的 DeepSeek Harness 配置档中创建每小时检查，避免把它安排在 `superagent` 配置档中。智能体服务停机时，这个调度仍需运行。请把以下提示词中的路径填好，在日常配置档里让智能体创建每小时调度。

```text
检查 dsh-superagent。在 <checkout> 运行 `scripts/dsh-superagent --profile superagent status`。
退出码 0 时不执行、不发消息。退出码 2 时不重启，告诉我 `errors` 里各故障项和详情，已通知的相同问题不再重复。
退出码 3 时不重启，告诉我 `setup` 列出的缺项，已通知的相同内容不再重复。
如果报告 `manually_stopped: true`，让它保持停止。其他退出码 1 的情况运行 `scripts/dsh-superagent --profile superagent --respect-stop restart`。
重启的退出码规则相同。0 表示已恢复，无需通知。2 和 3 按以上规则报告。
如果退出 1 或以其他方式失败，读取最新的 `.artifacts/dsh-superagent-superagent-*.log` 和 `docs/006-deployment.md` 的故障排查，修复能解决的事项，并告诉我问题原因和处理结果。
```

`--respect-stop` 保留主动停止。只有 `stop` 写入标记，`start` 清除标记。`restart` 不写标记，所以关闭阶段超时的重启可由检查任务恢复。

## 设置

部署检查须先通过，轮询和工作才会启动。总览列出缺失项并链接相应设置。更改设置会重新检查。在应用外修复 CLI 登录等问题后，选择**重新检查**。

1. **来源。** 设置 GitHub 仓库 `owner/name` 和智能体 CLI，例如 `/home/me/.local/bin/gh-agent`。请求通常经智能体账号通知到达。新 Issue 或评论提及账号，会在下次轮询时到达。编辑既有 Issue 正文添加提及不会到达，可另发评论。飞书需设置机器人 CLI、群列表、每个群是接收全部还是仅接收 @，以及是否接收私聊。
2. **策略。** 两条示例规则均可编辑或移除。打开**在各来源上**分区，添加可发起请求的 GitHub 账号和飞书用户。名单为空时，请求不能成为工单。飞书可选择一个群作为同步来源，启动时和点击**立即同步**时执行。
3. **执行。** 设置目录根路径和准备命令。以下示例为每张工单创建仓库检出。

   ```sh
   git -C /home/me/src/widgets fetch --no-tags "https://github.com/$DSH_SUPERAGENT_GITHUB_REPOSITORY.git" "${DSH_SUPERAGENT_GITHUB_PR_HEAD:-HEAD}:refs/dsh-superagent/$DSH_SUPERAGENT_TICKET" &&
   git -C /home/me/src/widgets worktree add -b "agent/$DSH_SUPERAGENT_NAME" "$DSH_SUPERAGENT_DIR" "refs/dsh-superagent/$DSH_SUPERAGENT_TICKET"
   ```

   将登录个人账号的 CLI 等个人命令加入禁止名单。
4. **提示词。** 设置团队段落中的 GitHub 身份说明行、评审机器人、提交作者及自动合并条件。

### 管理 API {#management-api}

面板调用本地 HTTP API，智能体也可调用。`SETUP.md` 用它保存设置，服务脚本用 `GET state` 读取状态。

向 `http://127.0.0.1:<port>/orchestrator/api/` 发送请求时，附带 `x-orchestrator-request: 1`。Host 必须是 `127.0.0.1:<port>` 或 `localhost:<port>`。缺少请求头或 `Origin` 来自其他网站时返回 403。

API 保存拥有面板权限，可以更改执行环境和部署账号字段。主 Session 工具的保存权限不包含这些字段。

智能体可以依赖下列路由和字段。`src/app/api.ts` 的其他路由服务于面板，随面板变化。

| 请求 | 响应 |
| --- | --- |
| `GET state` | 所有页面共用状态。`setup` 含 `problem` 和 `feishuProblem`，各为 `null` 或含 `place`、`code`、`values`、`detail` 的部署问题，部署解析出账号后含 `accounts`。`health` 每个组件一项，含 `state`（`starting`、`ready`、`paused` 或 `error`）、`detail`、`at`。`load` 含执行器 Session 的 `running`、工单的 `queued` 及 `maxWorkers`。还有 `paused` 和 `masterId` |
| `GET settings` | `blocks` 包括 `policy`、`eval` 和 `executor`，各有 `value` 和 `revision`。`sources` 中每个实例有 `id`、`kind`、`installed`、对应块的 `value`（`{"enabled": …, "config": {…}}`）和 `revision`、该类型的表单，以及存在时的部署 `problem`。还有 `policyVersion`、`environment`（包含执行环境 `root` 及 `variables`） |
| `GET sources` | 各来源的 `state`（`missing`、`off`、`error`、`setup`、`starting`、`paused` 或 `ready`）、各组件 `health`、部署问题 `problem`、最近一天 `stats`、当天被过滤的 `filtered` 触发和被丢弃的 `dropped` 消息。丢弃消息按最新在前，各有 `channel`、`preview`，如有关联则有 `ticket`（`id`、`title`），若存储存在则有 `thread`，以及 `dropped.at` 和 `dropped.reason`（`channelGone` 或 `channelIgnored`） |
| `PUT settings/<block>`，正文为 `{"value": …, "revision": n}` | 保存一块，返回 `saved`、新 `revision`、`policy_changed` 和 `restarting`。`value` 是 `GET settings` 中对应的整个块，缺失的键使用默认值 |
| `POST executor/pause`，请求体为 `{"paused": true}` 或 `{"paused": false}` | 暂停或恢复处理，返回 `paused` |
| `POST setup/check` | 通过重启 dsh-superagent 重新进行部署检查，返回 `restarting: true`。没有待修复项时拒绝 |
| `POST policy-sync/<source id>` | 立即同步该来源允许名单，返回已保存的来源策略 `policy` |
| `GET prompts`、`PUT prompts`（`{"config", "baseRevision"}`） | 读取时返回 `current`（含 `revision` 和 `config`）、`defaults`、按 Session 阅读顺序排列的 `sections`、团队技能名称模式 `skillName`、保留技能名 `builtin`，以及加载技能时使用的 `skillPrefix`。保存返回新 `revision` |
| `POST tickets/<id>/retry`、`POST tickets/<id>/stop` | 重试或停止工单，行为与面板一致 |

健康条目按职责划分。

| 条目 | 内容 |
| --- | --- |
| `runtime` | 应用本身 |
| `models` | 等待模型预算重试的 Session |
| `evals` | 最近一小时尚无后续判断且未被关闭的未完成评估 |
| `assessment`、`launch`、`delivery`、`relay`、`notice`、`reply` | [003 执行](003-execution.md)所述持久化工作。`delivery` 统计等待的工作，`reply` 管理渠道消息 |
| `worker` | 执行器 Session 事件处理，首次失败后出现 |
| `github`、`feishu`、`history` | 来源轮询、事件及历史恢复 |
| `sync:<source id>` | 允许名单同步 |

请求被拒绝时返回状态码及 `error` 英文文本。

- 400 表示无效值（`issues` 中各项含 `path`）、账号检查失败（`setup`）、固定拒绝（`code`、`values`），或请求体不是 JSON 或过大。
- 404 表示目标不存在。
- 409 表示修订号过时。
- 500 表示其他错误。

设置块如下。

- `source:github`、`source:feishu` 采用 `{"enabled": true, "config": {…}}`。GitHub 配置有 `repository` 和 `cli`，以及默认关闭的 `observeIssues`、`observePulls`、`observeComments`、`observeCi` 开关，分别接收仓库的所有新 Issue、拉取请求、评论及默认分支 CI。飞书配置有 `cli`、`chats`（`[{"chatId": "oc_…", "name": "…", "listen": "mentions"}]`，或 `"all"`）、`directMessages`，以及取 `"none"` 或 `"mentions"` 的 `otherChats`。
- `policy` 示例为 `{"rules": […], "sources": {"github": {"allowed": [{"id": "<login>"}], "bots": [{"id": "dependabot[bot]"}]}, "feishu": {"allowed": [{"id": "ou_…", "name": "…"}], "syncChat": "oc_…", "admission": {"oc_…": {"unlistedAddressed": "explicit"}}}}}`。`bots` 列出可产生推断候选的机器人。飞书 `admission` 以群 ID、`other` 或 `direct` 为行键。GitHub 用 `issues`、`pulls`、`comments` 或 `ci`。未设置的单元格使用默认值，见 [002 授权](002-authorization.md)。
- `eval` 包括 `mode`、`timeoutSeconds`、`model`。
- `executor` 包括 `model`、`maxWorkers`、`directory`、`prepare`、`blockedCommands`。处理暂停是独立设置 `paused`，通过 `POST executor/pause` 更新。

改变仓库或 CLI 会先运行对应的部署检查。失败返回 400，并在 `setup` 附详情。账号更改成功或等待部署时保存任意设置，均返回 `restarting: true`。应用重启期间 API 暂时不可用。

```sh
api=http://127.0.0.1:3082/orchestrator/api
rev=$(curl -s -H 'x-orchestrator-request: 1' $api/settings | jq '.sources[] | select(.id == "github") | .revision')
curl -s -X PUT -H 'x-orchestrator-request: 1' -H 'content-type: application/json' $api/settings/source:github \
  -d "{\"value\": {\"enabled\": true, \"config\": {\"repository\": \"acme/widgets\", \"cli\": \"$HOME/.local/bin/gh-agent\"}}, \"revision\": $rev}"
```

## 部署检查

部署检查与执行器的 Shell 一样使用 DeepSeek Harness 子进程服务。它移除名称含 `KEY`、`PASSWORD`、`SECRET` 或 `TOKEN` 的环境变量。

检查验证 GitHub 仓库和智能体的推送权限，写入执行环境，并确认 git 访问 github.com 时只用智能体凭据。飞书部署失败只停用飞书来源。

部署检查写入的进程环境如下。

- **命令包装程序**位于 `<stateDir>/worker-bin`，排在 `PATH` 首位。`gh` 运行智能体 CLI，`lark-cli` 运行机器人 CLI，禁止命令报错。包装程序调用目标前将自身目录从 `PATH` 移除。
- **git 配置**位于 `<stateDir>/worker-gitconfig`，替代操作人员的用户级与系统级 git 配置。它选择智能体 CLI 作为 github.com 凭据助手，把 GitHub SSH 地址改写为 HTTPS，并定义 Git LFS 过滤器。个人 HTTP 代理等设置不生效。这里不设置提交身份，git 不交互询问凭据，并移除 `GH_TOKEN` 及 `GITHUB_TOKEN`。

`worker-bin` 或 `worker-gitconfig` 中如果有外部程序写入的文件，检查会中止。工单目录位于一个自行配置了凭据的 git 仓库内时，工单会失败。

## 试用

使用允许名单中的 GitHub 账号创建 Issue 或发表评论，内容含 `@<agent login> <request>`。一个轮询周期内（默认 1 分钟），总览应显示工单。智能体确认请求，在自己的 Session 和目录工作，回到原对话交付。飞书可在已配置的群中 @ 机器人。

## 升级 {#upgrade}

1. 等待执行器结束正在进行的回合。
2. 备份 `<stateDir>/orchestrator.sqlite`。
3. 运行 `git pull && pnpm install && pnpm build`。
4. 运行 `scripts/dsh-superagent restart` 并检查状态。

重启会结束运行中的派工，并带恢复备注启动替代派工。团队文本与覆盖段落会保留，未覆盖段落采用新默认值。升级后复核标为**默认内容已更新**的段落。

新版迁移过的数据库无法用旧版打开，回退要恢复升级前的备份。升级 DeepSeek Harness 自身后，请重启运行实例，让面板加载匹配的构建产物。

### 智能体预设

执行器与路由预设在 5 秒后将 Shell 命令转后台。Session 须依赖自己的预设才能加载。相关 Session 仍在使用时，在 `cordis.patch.yml` 保留 `dsh-superagent-worker` 和 `dsh-superagent-router` 条目，否则恢复会失败并报 `agent-preset/not-found`。

## 故障排查 {#troubleshooting}

部署问题按面板选定的语言显示在总览，并提供修复入口。日志和 API 使用下表的英文文本。

| 现象 | 原因及修复 |
| --- | --- |
| `The agent GitHub CLI is not set.` | 在 GitHub 卡片设置智能体 CLI |
| `The agent GitHub CLI was not found.` | 配置包装脚本的绝对路径，或使用 `PATH` 上的命令名 |
| `The agent GitHub CLI cannot read its account` | 通过包装脚本运行 `auth login` |
| `@… cannot read …` 或 `@… cannot push to …` | 授予智能体账号对仓库的写权限 |
| `The GitHub Source names no repository.` | 在 GitHub 卡片填写仓库 `owner/name` |
| 工单报 `The prepare command failed: …` | 输出会说明原因，例如克隆目录错误。修正命令后重试工单 |
| `git does not read the github.com credential configuration dsh-superagent writes` | 安装 git 2.32 或更新版本 |
| 工单报 `The git configuration of the repository in … sets …` | 从克隆的 `.git/config` 移除指出的凭据或 `http.*.extraheader` 设置 |
| `… was not written by dsh-superagent` | 从 `<stateDir>/worker-bin` 或 `<stateDir>/worker-gitconfig` 移走该文件，或改用其他 `stateDir` |
| `The bot lark-cli allows user identities` | 为飞书来源指定仅允许机器人身份的配置，见[飞书机器人](#feishu-bot-optional) |
| `The bot lark-cli does not work.` 或 `The bot identity of app … is …` | 检查应用 ID 和密钥 |
| `The Feishu bot is not a member of the chat.` | 在群设置中把机器人加到群里，再试一次 |
| `status` 退出 2 | 组件报错，重启无法解决。`errors` 按管理 API 列出组件及详情，组件恢复后自行清除错误 |
| `status` 退出 3 | 等待部署。`setup` 写明缺项，总览链接相应设置 |
| `status` 退出 1 | 服务未运行、重复运行、无响应或运行时报错，查看输出和最新日志 |
| `… timed out after 90 s`、`… was stopped by …`、`… exited with code …` 或 `… could not run: …` | CLI 失败但没有打印原因。以操作人员身份手动运行该程序查看消息 |
| 面板显示 dsh-superagent 无响应 | 正在重启，或因配置错误尚未启动。查 DeepSeek Harness 日志 |
| 日志出现 `dsh-superagent configuration has keys it does not use` | 移除指出的键，消息会说明现在应在哪里设值 |
| 日志称插件与正在运行的 dsh 不兼容 | 安装满足 `engines.dsh` 的 DeepSeek Harness 版本 |
| 升级 DeepSeek Harness 后面板显示 `Failed to load plugins` | 重启运行实例 |
| @ 后没有动作 | 检查作者在来源允许名单、来源已启用、处理未暂停。GitHub 编辑 Issue 正文新加的 @ 不会接收，请在评论中提及 |
