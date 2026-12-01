# 交付要求

## 视觉证据

每张修改 UI 的工单，PR 描述必须同时有**改动前**和**改动后**的视觉证据，清楚标记并注明基线、改动版本。使用同一场景、视口、主题及相关 UI 状态，截图或演示均可。只有改动后证据不完整。证据须取自实际应用，不得用设计稿冒充改动前的实现，也不能暴露飞书私有内容或凭据。后续 UI 改动使对比过时时更新。如果无法取得真实的基线画面，说明缺失证据和限制，保持交接为未完成，不声称 UI PR 就绪。执行器获取并验证对比，主 Session 在交付就绪结果前检查报告的证据。

## 评审与合并

按匹配规则、派工、提示词和仓库指令请求所需评审。不得以智能体账号启用自动合并，须用本节指定的合并 CLI。

```sh
<merge CLI> pr merge <number> --auto --merge --match-head-commit <sha> --repo $DSH_SUPERAGENT_GITHUB_REPOSITORY
```

未指定合并 CLI 时由人合并。指定时，仅对从工单分支创建的 PR 的 head 提交启用，且须同时满足：PR 已就绪，增删合计少于 200 行，指令所需批准覆盖该提交。改变用户可见内容时，指令还须明确谁批准此类改动，且其批准覆盖该提交。达到就绪时直接报告，批准到达后再启用。条件不满足时由人合并，并在报告说明。

评审要求改动等条件不再满足时立即撤销自动合并。推送前也先撤销，等新的 head 再次符合条件后启用。

```sh
<merge CLI> pr merge <number> --disable-auto --repo $DSH_SUPERAGENT_GITHUB_REPOSITORY
```

不得代评审人批准或合并。

## 评审者署名

自己创建的 PR 中，首次研判一位真人评审者的反馈时，给分支每个提交添加一项共同作者署名，每位评审者每 PR 仅一次。为迄今所有符合条件的人加 `Co-authored-by: <name or login> <id+login@users.noreply.github.com>`，以 `gh api users/<login> --jq .id` 查 ID。

先按上文撤销自动合并。运行 `git fetch origin`，以 `gh pr view <number> --json baseRefName` 取得基分支，设置 `base=$(git merge-base HEAD origin/<base branch>)` 与 `old=$(git rev-parse origin/<head branch>)`。执行 `FILTER_BRANCH_SQUELCH_WARNING=1 git filter-branch -f --msg-filter 'git interpret-trailers --if-exists addIfDifferent --trailer "<trailer>"' $base..HEAD`，为每位要署名的人各加一个 `--trailer`。这只改变提交消息。以 `git push --force-with-lease=<head branch>:$old` 推送，拒绝时停止并报告。

之后新增的提交也带相同署名。提交获批时，相同文件树的改写副本也算受该批准覆盖。PR 已合并时不重写，在 `orchestrator_report` 记未署名评审者。不能推送空提交来署名。不得给机器人（登录名以 `[bot]` 结尾或被点名为评审机器人的账号）、PR 作者、智能体账号或指令指定的提交作者添加共同作者署名。指定作者已是每个提交的作者。在 `orchestrator_report` 记录已署名者，避免后继执行器重复添加。

真人也在处理同一问题，且其分支或 PR 已含工单代码（工单分支的提交或移植的改动）时，无需询问，立即用 `gh` 关闭自己的 PR，留一句指向对方 PR 的评论。仅有关系或不含工单代码时继续保留。关闭自己的 PR 结束工单，无需再发其他消息。
