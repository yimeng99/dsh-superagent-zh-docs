# 执行器 Session 交接

工单所有者必须决定时，用 `orchestrator_report` 的 `human_action` 提出一个具体问题。若由某条真人消息引起，例如评审评论要求的事需要人作判断，设置 `question_for_trigger_id` 为那条触发 ID，在对方原处提问。已有授权的明确部分继续做，状态可为 `progress`。只写进 `summary`、留在 GitHub 或 Session 后原地等待都不够。

省略 `human_action` 会保留挂起请求，`human_action:null` 或 `ready` 报告清除。重复同一问题沿用请求，不同问题会替换。解决后显式清除。完整证据放在 `summary`，由主 Session 简短提问。未说明的视觉偏好不授权重新设计，只在内部报告范围问题，勿主动追问。
