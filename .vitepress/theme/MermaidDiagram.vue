<script setup>
import { computed, onMounted, ref, useId, watch } from 'vue'
import { useData } from 'vitepress'

const props = defineProps({ source: { type: String, required: true } })
const { isDark } = useData()
const diagramId = `diagram-${useId()}`
const diagram = ref(null)
const caption = computed(() => props.source.match(/^\s*accTitle:[ \t]*([^\r\n]+)/m)?.[1].trim())

onMounted(() => {
  watch(() => [props.source, isDark.value], async ([source, dark], _, onCleanup) => {
    let active = true
    onCleanup(() => { active = false })
    try {
      const { default: mermaid } = await import('mermaid')
      if (!active) return
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: 'base',
        fontFamily: 'system-ui, "Microsoft YaHei", sans-serif',
        sequence: { actorMargin: 32, width: 112, wrap: true, mirrorActors: false },
        themeVariables: {
          darkMode: dark,
          background: dark ? '#151d2c' : '#f5f8ff',
          primaryColor: dark ? '#223550' : '#e6efff',
          primaryTextColor: dark ? '#e7efff' : '#162a49',
          primaryBorderColor: dark ? '#7299d3' : '#759bd1',
          lineColor: dark ? '#9eb9e2' : '#4b6894',
          secondaryColor: dark ? '#203d3c' : '#e2f4ef',
          tertiaryColor: dark ? '#293449' : '#f0f5fc',
          noteBkgColor: dark ? '#203d3c' : '#e2f4ef',
          noteTextColor: dark ? '#e7efff' : '#162a49',
        },
      })
      const result = await mermaid.render(diagramId, source)
      const width = Number(result.svg.match(/\bviewBox="(?:-?[\d.]+\s+){2}([\d.]+)/)?.[1]) || 0
      if (active) diagram.value = { svg: result.svg, minWidth: Math.ceil(width * 0.82) }
    } catch {
      if (active) diagram.value = null
    }
  }, { immediate: true })
})
</script>

<template>
  <figure class="mermaid-diagram">
    <div
      v-if="diagram"
      class="mermaid-frame"
      :style="{ '--diagram-min-width': `${diagram.minWidth}px` }"
      tabindex="0"
      role="group"
      :aria-label="caption || '流程图'"
      v-html="diagram.svg"
    ></div>
    <details v-else class="mermaid-frame">
      <summary>流程图源码</summary>
      <pre>{{ source }}</pre>
    </details>
    <figcaption v-if="caption">{{ caption }}</figcaption>
  </figure>
</template>

<style scoped>
.mermaid-diagram {
  margin: 28px 0;
  border: 1px solid var(--doc-figure-border);
  border-radius: 16px;
  background: var(--doc-figure-bg);
}

.mermaid-frame {
  overflow-x: auto;
  padding: 16px 14px;
}

.mermaid-frame:focus-visible {
  outline: 2px solid var(--vp-c-brand-1);
  outline-offset: -3px;
  border-radius: 12px;
}

.mermaid-frame :deep(svg) {
  display: block;
  min-width: var(--diagram-min-width);
  margin-inline: auto;
}

figcaption {
  padding: 10px 16px;
  border-top: 1px solid var(--doc-figure-border);
  color: var(--vp-c-text-2);
  font-size: 0.875rem;
  text-align: center;
}
</style>
