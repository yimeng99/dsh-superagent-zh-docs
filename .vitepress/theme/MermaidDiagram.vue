<script setup>
import { onMounted, ref, useId, watch } from 'vue'
import { useData } from 'vitepress'

const props = defineProps({ source: { type: String, required: true } })
const { isDark } = useData()
const diagramId = `diagram-${useId()}`
const svg = ref('')

onMounted(() => {
  watch(() => [props.source, isDark.value], async ([source, dark], _, onCleanup) => {
    let active = true
    onCleanup(() => { active = false })
    try {
      const { default: mermaid } = await import('mermaid')
      if (!active) return
      mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: dark ? 'dark' : 'neutral' })
      const result = await mermaid.render(diagramId, source)
      if (active) svg.value = result.svg
    } catch {
      if (active) svg.value = ''
    }
  }, { immediate: true })
})
</script>

<template>
  <div v-if="svg" class="mermaid-diagram" v-html="svg"></div>
  <details v-else class="mermaid-diagram">
    <summary>流程图源码</summary>
    <pre>{{ source }}</pre>
  </details>
</template>

<style scoped>
.mermaid-diagram {
  margin: 24px 0;
  overflow-x: auto;
}

.mermaid-diagram :deep(svg) {
  display: block;
  margin-inline: auto;
}
</style>
