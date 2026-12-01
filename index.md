---
layout: home
hero:
  name: dsh-superagent
  text: 主动式编码智能体
  tagline: 面向单个 GitHub 仓库的 DeepSeek Harness 研究原型。监听请求，在独立 Session 中执行，并把结果发回原对话。
  image:
    src: /images/workflow-cover.webp
    alt: 对话卡片经由独立工作台连接到通过审查的代码成果
  actions:
    - theme: brand
      text: 看懂一次请求
      link: /visual-guide
    - theme: alt
      text: 安装指南
      link: /setup
    - theme: alt
      text: GitHub 源码
      link: https://github.com/deepseek-ai/dsh-superagent-prototype
features:
  - title: 授权与工单
    details: 用策略决定谁可以发起工作、允许做到哪里，以及哪些规则允许主动接单。
    link: /docs/002-authorization
  - title: 执行与交付
    details: 查看工单如何在独立 Session 和工作目录中执行、交付，以及遇到问题时如何恢复。
    link: /docs/003-execution
  - title: 部署与扩展
    details: 配置 GitHub、飞书和管理面板，了解如何接入新的事件来源。
    link: /docs/006-deployment
---

<div class="vp-doc home-content">

> **研究原型，仅供参考，非 DeepSeek 官方产品。** 代码源自团队日常开发，大量工程工作由编码智能体完成。请将其视为研究代码。代码尚未达到生产可用标准，可能仍有缺陷，代码风格和工程实践也可能不一致。在自己的环境中使用前，请先审查并按需调整。
>
> 公开版经过调整，与团队内部版本及《Exploring Super-agent Design: Towards a More Autonomous Agent System》描述的实现有差异。文章中的一部分设计属于后续方向，原型尚未实现。

## 项目介绍

dsh-superagent 是面向单个 GitHub 仓库的主动式编码智能体，以扩展包的形式提供给 [DeepSeek Harness](https://www.deepseek.com/en/harness/)。它监听 GitHub，也可以接入飞书。当有权限的人发来请求，它创建工单，在独立的智能体 Session 和工作目录中处理，并回到原对话交付结果，例如发布一个拉取请求。Web 管理面板会汇总需要人处理的事项。

它也提出了一种与智能体协作的方式。**尽可能少占用人的注意力，同时尽可能多地提供价值。** 智能体能为整个团队行动，也可能浪费整个团队的注意力。它只在收到请求或团队编写的规则允许时行动，并只在有人必须采取行动或可以使用结果时发言。[000 设计理念](docs/000-philosophy.md)说明这项原则和它对操作人员的要求。

## 安装

设置包含多个步骤，可以让编码智能体和你一起完成。请对你的编码智能体说：

> 请阅读本仓库的 `SETUP.md`，和我一起安装并配置 dsh-superagent。

它会每次问一个简短问题，一次性展示完整计划，再安装和配置所需的一切。它遵循的是[协作安装指南](setup.md)。

## 文档

第一次阅读可以先看[图解导读](visual-guide.md)，沿着一条请求走过授权、执行、验收和回复，再进入对应章节。

请按顺序阅读编号文档，每一篇只以之前的篇目为基础。

- [000 设计理念](docs/000-philosophy.md)
- [001 领域模型](docs/001-domain.md)
- [002 授权](docs/002-authorization.md)
- [003 执行](docs/003-execution.md)
- [004 提示词](docs/004-prompts.md)
- [005 管理面板](docs/005-panel.md)
- [006 部署](docs/006-deployment.md)，手动安装、配置、升级和排障。
- [007 架构](docs/007-architecture.md)
- [008 扩展指南](docs/008-cookbook.md)，添加事件来源。

## 开发

项目根目录的 `pnpm check` 依次运行类型检查、测试和构建。

## 许可证

[MIT 许可证](license.md)

## 中文站补充说明

站内还可阅读[内置提示词](prompts/index.md)和[技能说明](skills/index.md)的译文。

在中文文档仓库根目录运行 `npm ci` 安装依赖。运行 `npm run docs:dev` 启动开发站，或运行 `npm run docs:build` 构建，再运行 `npm run docs:preview` 预览。静态产物位于 `.vitepress/dist/`。若要部署到子路径，在构建时设置 `DOCS_BASE`，例如 `/dsh-superagent-zh-docs/`。

</div>

<style>
.home-content {
  max-width: 850px;
  margin: 48px auto 0;
  padding: 0 24px;
}
</style>
