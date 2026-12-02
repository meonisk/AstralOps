<script setup lang="ts">
import { computed, ref, watch } from "vue";
const props = defineProps<{ patch: string; empty: string }>();
type Row = { line: string; type: string; oldLine?: number; newLine?: number };
const diff = computed(() => {
  let oldLine = 0,
    newLine = 0,
    inHunk = false,
    added = 0,
    removed = 0;
  const rows: Row[] = props.patch.split("\n").map((line) => {
    const match = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (match) {
      oldLine = Number(match[1]);
      newLine = Number(match[2]);
      inHunk = true;
      return { line, type: "range" };
    }
    if (inHunk) {
      if (line.startsWith("+")) {
        added++;
        return { line, type: "add", newLine: newLine++ };
      }
      if (line.startsWith("-")) {
        removed++;
        return { line, type: "del", oldLine: oldLine++ };
      }
      if (line.startsWith(" "))
        return {
          line,
          type: "context",
          oldLine: oldLine++,
          newLine: newLine++,
        };
    }
    return { line, type: "meta" };
  });
  return { rows, added, removed };
});
const limit = ref(400);
watch(
  () => props.patch,
  () => {
    limit.value = 400;
  },
);
</script>

<template>
  <p v-if="!diff.added && !diff.removed" class="patch-message">
    {{ patch || empty }}
  </p>
  <template v-else>
    <div class="patch-totals" aria-label="Изменения строк">
      <span class="patch-plus" title="Добавлено строк">+{{ diff.added }}</span>
      <span class="patch-minus" title="Удалено строк">−{{ diff.removed }}</span>
    </div>
    <div
      class="patch-scroll"
      role="region"
      aria-label="Построчная разница"
      tabindex="0"
    >
      <div class="patch-lines">
        <div
          v-for="(row, i) in diff.rows.slice(0, limit)"
          :key="i"
          :class="['patch-line', 'patch-' + row.type]"
        >
          <div class="patch-number" aria-hidden="true">{{ row.oldLine }}</div>
          <div class="patch-number" aria-hidden="true">{{ row.newLine }}</div>
          <code :class="'diff-' + row.type">{{ row.line }}</code>
        </div>
      </div>
    </div>
    <button
      v-if="diff.rows.length > limit"
      class="patch-more"
      @click="limit += 400"
    >
      Показать ещё строки
    </button>
  </template>
</template>
