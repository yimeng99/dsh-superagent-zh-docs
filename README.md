# dsh-superagent 简体中文文档

这里收录 DeepSeek Harness 扩展包 dsh-superagent 研究原型的简体中文文档，包括安装指南、项目指南、内置提示词和技能说明。译文对应上游提交 `8c32a9d`。

![对话卡片经由独立工作台连接到通过审查的代码成果](public/images/workflow-cover.webp)

- [图解导读：从一次请求到交付](visual-guide.md)
- [项目介绍和文档索引](index.md)
- [安装指南](setup.md)
- [内置提示词](prompts/index.md)
- [技能说明](skills/index.md)

## 本地阅读

使用 Node.js 22 或更新版本，在仓库根目录运行：

```sh
npm ci
npm run docs:dev
```

打开 [http://localhost:5173/](http://localhost:5173/) 阅读。运行 `npm run docs:build` 生成可部署的静态站点，产物位于 `.vitepress/dist/`。

原项目和英文文档见 [deepseek-ai/dsh-superagent-prototype](https://github.com/deepseek-ai/dsh-superagent-prototype)。本仓库按 [MIT 许可证](LICENSE)发布。

安装指南中的 dsh-superagent 安装及项目构建步骤在上游源码仓库执行。
