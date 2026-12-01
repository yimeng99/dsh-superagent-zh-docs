import { defineConfig } from 'vitepress'

const repository = 'https://github.com/deepseek-ai/dsh-superagent-prototype'

const guide = [
  ['000 设计理念', '000-philosophy'],
  ['001 领域模型', '001-domain'],
  ['002 授权', '002-authorization'],
  ['003 执行', '003-execution'],
  ['004 提示词', '004-prompts'],
  ['005 管理面板', '005-panel'],
  ['006 部署', '006-deployment'],
  ['007 架构', '007-architecture'],
  ['008 扩展指南', '008-cookbook'],
]

const prompts = [
  ['准入评估', 'admission'], ['命令行工具', 'cli'], ['派工', 'dispatch'],
  ['交接', 'handoff'], ['主 Session 交接', 'handoff-orchestrator'],
  ['执行器 Session 交接', 'handoff-worker'], ['主 Session', 'orchestrator'],
  ['对外回复', 'replies'], ['共用指令', 'shared'], ['订阅', 'subscriptions'],
  ['工单执行', 'work'], ['执行器 Session', 'worker'],
]

const items = (prefix, entries) => entries.map(([text, page]) => ({ text, link: `/${prefix}/${page}` }))

export default defineConfig({
  lang: 'zh-CN',
  title: 'dsh-superagent',
  description: 'DeepSeek Harness 主动式编码智能体研究原型的简体中文文档与图解',
  base: process.env.DOCS_BASE || '/',
  srcExclude: ['README.md'],
  lastUpdated: false,
  markdown: {
    config(markdown) {
      const renderFence = markdown.renderer.rules.fence
      markdown.renderer.rules.fence = (tokens, index, options, env, renderer) => {
        const token = tokens[index]
        if (token.info.trim() === 'mermaid') {
          return `<MermaidDiagram source="${markdown.utils.escapeHtml(token.content)}" />\n`
        }
        return renderFence(tokens, index, options, env, renderer)
      }
    },
  },
  themeConfig: {
    siteTitle: 'dsh-superagent 文档',
    nav: [
      { text: '图解导读', link: '/visual-guide' },
      { text: '安装', link: '/setup' },
      { text: '指南', link: '/docs/000-philosophy', activeMatch: '^/docs/' },
      { text: '提示词', link: '/prompts/', activeMatch: '^/prompts/' },
      { text: '技能', link: '/skills/', activeMatch: '^/skills/' },
    ],
    sidebar: [
      { text: '开始', items: [
        { text: '项目介绍', link: '/' },
        { text: '图解导读', link: '/visual-guide' },
        { text: '协作安装指南', link: '/setup' },
      ] },
      { text: '项目指南', items: items('docs', guide) },
      { text: '内置提示词', collapsed: true, items: [{ text: '提示词索引', link: '/prompts/' }, ...items('prompts', prompts)] },
      { text: '团队提示词', collapsed: true, items: items('prompts/team', [
        ['团队沟通', 'communication'], ['交付要求', 'delivery'], ['工作范围', 'scope'],
      ]) },
      { text: '技能与许可', items: [
        { text: '技能索引', link: '/skills/' },
        { text: '飞书', link: '/skills/dsh-superagent-feishu/' },
        { text: 'GitHub', link: '/skills/dsh-superagent-github/' },
        { text: 'MIT 许可证', link: '/license' },
      ] },
    ],
    outline: { level: [2, 3], label: '本页目录' },
    docFooter: { prev: '上一篇', next: '下一篇' },
    sidebarMenuLabel: '菜单',
    darkModeSwitchLabel: '外观',
    lightModeSwitchTitle: '切换到浅色模式',
    darkModeSwitchTitle: '切换到深色模式',
    returnToTopLabel: '回到顶部',
    notFound: { title: '页面不存在', quote: '可使用导航或搜索查找相关文档。', linkLabel: '返回首页', linkText: '返回首页' },
    search: {
      provider: 'local',
      options: {
        miniSearch: {
          options: {
            tokenize: (value) => Array.from(new Intl.Segmenter('zh-CN', { granularity: 'word' }).segment(value))
              .filter(({ isWordLike }) => isWordLike)
              .map(({ segment }) => segment),
          },
        },
        translations: {
          button: { buttonText: '搜索文档', buttonAriaLabel: '搜索文档' },
          modal: { displayDetails: '显示详情', resetButtonTitle: '清除查询', backButtonTitle: '关闭搜索', noResultsText: '未找到结果', footer: { selectText: '选择', navigateText: '切换', closeText: '关闭' } },
        },
      },
    },
    socialLinks: [{ icon: 'github', link: repository }],
    footer: { message: '基于 MIT 许可发布', copyright: '版权所有 © 2026 DeepSeek Harness Team' },
  },
})
