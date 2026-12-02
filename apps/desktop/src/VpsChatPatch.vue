<script setup lang="ts">
import { ref, watch } from "vue";
import { ChevronDown, FileDiff } from "@lucide/vue";
import FilePatch from "./FilePatch.vue";
import { request } from "./vpsRequest";
import type { ChangedFile } from "./vpsChatTypes";

const props = defineProps<{ id: string; file: ChangedFile }>();
const open = ref(false),
  patch = ref<string>(),
  error = ref("");
watch(open, async (shown, _old, onCleanup) => {
  if (!shown || patch.value !== undefined) return;
  let active = true;
  onCleanup(() => {
    active = false;
  });
  error.value = "";
  try {
    const response = await request<{ patch: string }>(
      `/manage/${props.id}/changes/${props.file.revision}`,
    );
    if (active) patch.value = response.patch;
  } catch (e) {
    if (active) error.value = String(e);
  }
});
</script>
<template>
  <div class="chat-patch">
    <button :aria-expanded="open" :title="file.path" @click="open = !open">
      <FileDiff :size="14" />{{ file.path }}<ChevronDown :size="13" />
    </button>
    <template v-if="open"
      ><FilePatch
        v-if="patch !== undefined"
        :patch="patch"
        empty="Содержимое совпадает"
      />
      <small v-else role="status">{{
        error || "Загрузка разницы…"
      }}</small></template
    >
  </div>
</template>
