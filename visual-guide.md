---
description: 用一条飞书请求串起 dsh-superagent 的触发、授权、工单、执行与交付。
---

# 图解导读

假设团队已配置一个 GitHub 仓库和一个飞书群。允许名单中的同事在群里说：「@智能体，把设置页的『保存更改』按钮改成『保存』。」下面以这条明确请求为例，说明从接收到交付的过程。

## 从请求到交付 {#request-to-delivery}

```mermaid
sequenceDiagram
  accTitle: 一条飞书请求如何成为可验收的结果
  accDescr: 授权校验通过后，主 Session 接单，执行器独立工作并报告就绪，主 Session 把结果发回原线程。
  participant R as 请求者
  participant F as 飞书来源
  participant M as 主 Session
  participant W as 工单执行器
  R->>F: 在群里 @ 智能体提出改动
  F->>M: 宿主准入后送达明确候选
  M->>F: 接单并排入一条确认
  F-->>R: 在原消息下确认具体改动
  M->>W: 宿主派工，送达触发和授权
  Note over W: 在独立 Session 中修改、验证并提交 PR
  W-->>M: 报告 PR 已可验收
  M->>F: 请求在原线程交付
  F-->>R: 发回结果和 PR 链接
```

1. **明确请求进入评估。** 来源把群消息转为触发。准入检查发送者、接收范围和是否 @ 智能体。以上示例满足明确请求条件，主 Session 可直接路由。详见 [002 授权](docs/002-authorization.md)。
2. **一次接单产生一张工单。** 工单记录原始触发和授权范围，订阅相关线程，并派给独立执行器。实现选择、验证与后续跟进由执行器负责。详见 [001 领域模型](docs/001-domain.md)和 [003 执行](docs/003-execution.md)。
3. **可用结果才进入原对话。** PR 创建后，执行器先在内部报告绑定信息，完成验证后再报告 `ready`。主 Session 在飞书原线程转达可验收成果。详见[对外回复](prompts/replies.md)和[交付要求](prompts/team/delivery.md)。

## 想了解哪个环节

| 你的问题 | 阅读位置 |
| --- | --- |
| 为什么工作期间很少发消息？ | [000 设计理念](docs/000-philosophy.md) |
| 谁可以发起工作，机器人消息又怎样处理？ | [002 授权](docs/002-authorization.md) |
| 工单为何排队、暂停或等待验收？ | [003 执行](docs/003-execution.md) |
| 两类 Session 分别读什么提示词？ | [004 提示词](docs/004-prompts.md) |
| 怎样找出一条消息最后去了哪里？ | [005 管理面板](docs/005-panel.md) |
| 怎样配置部署，或接入另一种来源？ | [006 部署](docs/006-deployment.md)、[008 扩展指南](docs/008-cookbook.md) |
| 对应的类、端口和文件在哪？ | [007 架构](docs/007-architecture.md) |
