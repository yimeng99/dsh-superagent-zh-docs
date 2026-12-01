# 协作安装指南

本文件供协助操作人员配置 dsh-superagent 的智能体使用。如果你是操作人员，请让你的编码智能体阅读并按此执行。

```mermaid
flowchart LR
  accTitle: 协作安装的五个步骤
  accDescr: 智能体先探测环境，逐项提问，提交一份计划并等待确认，再执行、验证和交接。
  probe[探测环境] --> ask[逐项提问]
  ask --> plan[提交完整计划]
  plan -->|操作人员确认| run[安装并保存设置]
  run --> verify[验证运行并交接]
```

## 如何进行安装 {#how-to-run-the-setup}

设置过程遵循 [`docs/000-philosophy.md`](docs/000-philosophy.md)，尽可能少占用操作人员的注意力。

- **提出第一个问题前**，只读本文和 `docs/000-philosophy.md`，并运行一次下面的探测。在收集完全部答案之前，暂缓阅读其他文件。
- **每条消息只问一件事**，收到回答后再问下一个。探测已经回答的问题直接跳过。
- **每条消息少于 300 词**，除非操作人员要求更详细。每一问都附上一个可用一词确认的推荐答案，以及一句说明其重要性的话。
- **提问期间暂缓执行。** 收齐答案后，用一条消息给出完整计划，等操作人员确认后再执行。
- **切勿在聊天中索取密钥。** 创建账户、登录 CLI、输入应用密钥等需要本人操作的步骤，集中在一条消息中，写明在其终端上运行的准确命令。
- **通过问题传达设计理念**，每次一句，避免长篇说教。

## 1. 探测 {#_1-probe}

在当前检出目录运行一次，结果仅供智能体自己使用。

```sh
node -v; pnpm -v; git --version; tmux -V; python3 --version; gh --version | head -1; dsh --version
gh api user --jq .login
command -v lark-cli
grep -l -E 'id: dsh-superagent\b' "${DSH_HOME:-$HOME/.dsh}"/profiles/*/cordis.patch.yml 2>/dev/null
```

- **前置依赖**包括 Node.js 22.19+ 或 24+、pnpm、git 2.32+、tmux、Python 3.8+、GitHub CLI 2.48+，以及符合 `package.json` 中 `engines.dsh` 范围的 DSH。把缺失项写进计划。DSH 也需要模型提供商。操作人员从未用模型运行过 DSH 时，由其配置提供商。
- **操作人员账号**是 `gh api user` 返回的 GitHub 登录名，用作第 5 问的推荐答案。
- **已有配置档**中若含 `dsh-superagent` 条目，表明已经配置过。询问是否继续使用，保留其配置，并阅读[升级](docs/006-deployment.md#upgrade)。

## 2. 提问 {#_2-questions}

按照 [001 领域模型](docs/001-domain.md)中的工作流依次提问，每条消息问一个问题。先确定触发来自哪里，再确定谁能发出请求，最后确定执行器如何处理工单。方括号内是推荐答案。

**来源决定请求来自哪里。**

1. **来源。** 智能体只从 GitHub 接收请求，还是也接收飞书对话中的请求？[只用 GitHub，除非团队在飞书协作。]
2. **仓库。** 智能体应在哪个 github.com 仓库工作？使用 `owner/name` 格式。
3. **智能体账号。** 智能体用哪个 GitHub 用户账号行动？[使用专用账号，切勿使用操作人员自己的账号。智能体写入的内容都会显示这个账号名。] 如果账号尚未建立，由操作人员创建。
4. 使用飞书时，**哪些对话**需要监听？请给出名称。机器人配置后，由智能体查询对应 ID。

**策略决定谁能提出请求。**

5. **GitHub 上的请求者。** 哪些 GitHub 登录名可以请求智能体工作？[仅 `<operator login>`。智能体只为名单内的人员行动，名单简短有助于操作人员在熟悉智能体行为时减少团队噪声。]
6. 使用飞书时，**谁可以在飞书请求**？[第一个群的所有成员，并与群成员同步。]

**执行设置决定如何处理工单。**

7. **本地副本。** 各工单应从哪个本地仓库副本检出？[在 `~/src/<name>` 新建一份克隆。]
8. **提交身份。** 智能体的提交应署谁的名字？[用智能体账号，让提交清楚体现由它完成。] 若使用操作人员等其他身份，将其写进「交付要求」提示词。
9. **自动合并。** 智能体自己的拉取请求就绪并获批后，是否启用自动合并？[否。先由人合并，观察一段时间确认拉取请求质量。] 智能体账号不能用来启用自动合并。选择是时，需要另一个有合并权限的 GitHub CLI 账号，把登录列入操作人员步骤，并把账号写进「交付要求」。选择否时，从「交付要求」移除自动合并段落。

将已有合适默认值的项目直接列入计划。

- `superagent` 配置档复制自 DSH Web 配置档，与操作人员工作的配置档分开，重启时无需关闭他们的 Session。端口为 `3082`，状态目录为绝对路径 `<home>/.dsh/state/superagent`。
- 由操作人员自己的配置档每小时检查一次，发现 dsh-superagent 未运行时进行修复。
- 分支前缀 `agent/`。
- 接单模式为 `observe`，只记录主动工作，并采用默认规则和提示词段落。
- 启用飞书时，机器人只读 @ 提及，开启私聊。

## 3. 制订计划 {#_3-plan}

用一条少于 300 词的消息说明将安装的内容、账号和 CLI、要保存的设置、由操作人员执行的步骤，以及默认值。只请求确认一次。

## 4. 执行 {#_4-execute}

1. **先完成操作人员步骤。** 阅读 [`docs/006-deployment.md` 的账号一节](docs/006-deployment.md#accounts)，自行编写 CLI 包装脚本，再用一条消息列明只有操作人员能完成的事项。创建智能体账号，以该账号接受仓库邀请，为每个包装脚本运行 `auth login`。使用自动合并时，登录负责启用自动合并的账号。使用飞书时，创建并发布机器人应用，用应用密钥运行 `config init`。等操作人员报完成，再用 `<wrapper> api user --jq .login` 检查每个登录。
2. **安装和启动。** 按[安装](docs/006-deployment.md#install)、[机器配置](docs/006-deployment.md#machine-configuration)及[启动与停止](docs/006-deployment.md#start-and-stop)操作。当前目录已经是本仓库的检出目录，跳过此仓库的 `git clone`。若第 7 问选择新副本，克隆第 2 问的目标仓库。已有配置档时，跳过会替换配置档并删除其 `cordis.patch.yml` 的 `dsh superagent --from-default-profile`，改为编辑已有文件。
3. **保存设置。** 通过[管理 API](docs/006-deployment.md#management-api)依次保存 `github` 来源、可选的 `feishu` 来源、含允许名单的 `policy` 块，以及按第 7 问生成准备命令的 `executor` 块。使用飞书时，先用机器人的 CLI 查询群 ID。随后把第 8 问的提交身份和第 9 问的自动合并选项写进「交付要求」，并保存提示词。保存若返回 `restarting: true`，dsh-superagent 将重启。等 `scripts/dsh-superagent status` 的退出码不再是 1，再执行下一请求，并通过 `GET settings` 重新读取修订号。
4. **处理失败。** 保存被拒绝时，响应体会注明部署问题。到[故障排查](docs/006-deployment.md#troubleshooting)表查找并修复，然后继续。只在遇到无法自行解决的事项时询问操作人员。

## 5. 验证与交接 {#_5-verify-and-hand-over}

`scripts/dsh-superagent status` 应返回 0，且没有部署问题。如果当前运行在操作人员自己的 DSH 配置档中，用调度工具创建[每小时检查](docs/006-deployment.md#hourly-check)。否则将该提示词交给操作人员，让其在自己的配置档中调度。最后用一条少于 300 词的消息交付：

- 面板 URL，以及侧边栏的 **Superagent** 入口。
- 试用方法。从允许名单内的账号在目标仓库 Issue 下评论 `@<agent login> <request>`，约一分钟内工单应出现在总览。
- [操作责任](docs/000-philosophy.md#responsibility)中的三条规则。先缩小范围，调低噪声，对智能体说的话负责。
- 依次阅读 `docs/` 下的编号文档。
