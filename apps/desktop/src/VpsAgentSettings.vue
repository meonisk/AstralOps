<script setup lang="ts">
import { computed } from "vue";
import { SlidersHorizontal, ChevronDown } from "@lucide/vue";
import type { PrivateCLI } from "@astralops/protocol";
import type { AgentPrefs, AgentCatalog } from "./vpsChatTypes";

const props = defineProps<{
  client: PrivateCLI;
  catalog: AgentCatalog;
  value: AgentPrefs;
  disabled: boolean;
}>();
const emit = defineEmits<{ change: [settings: AgentPrefs] }>();
const model = computed(() =>
  props.catalog.models.find((m) =>
    props.value.model ? m.id === props.value.model : m.isDefault,
  ),
);
const autoModel = computed(() => {
  const automatic = props.catalog.models.find((m) => m.isDefault);
  return automatic && automatic.id !== "default"
    ? automatic.label + " · по умолчанию"
    : "По умолчанию в CLI";
});
const defaultMode = computed(() =>
  props.client === "codex" ? "Спросить при запросе" : "Правила CLI",
);
const mode = computed(
  () =>
    props.catalog.modes.find((m) => m.id === props.value.mode)?.label ||
    props.value.mode ||
    defaultMode.value,
);
const efforts = computed(() => [
  ...new Set([
    ...(model.value?.efforts || []),
    ...(props.value.effort ? [props.value.effort] : []),
  ]),
]);
const effortLabels: Record<string, string> = {
  none: "Без рассуждения",
  minimal: "Минимальный",
  low: "Низкий",
  medium: "Средний",
  high: "Высокий",
  xhigh: "Очень высокий",
  max: "Максимальный",
};
function change(field: keyof AgentPrefs, event: Event) {
  const next = {
    ...props.value,
    [field]: (event.target as HTMLSelectElement).value,
  };
  if (field === "model") next.effort = "";
  emit("change", next);
}
</script>
<template>
  <details class="agent-settings">
    <summary aria-label="Настройки агента">
      <SlidersHorizontal :size="14" /><span>Настройки</span>
      <span class="agent-setting-value"
        >{{ model?.label || value.model || "Модель CLI" }} · {{ mode }}</span
      ><ChevronDown :size="13" />
    </summary>
    <div class="agent-fields">
      <label
        >Модель<select
          aria-label="Модель"
          :value="value.model"
          :disabled="disabled || (!catalog.models.length && !value.model)"
          @change="change('model', $event)"
        >
          <option value="">{{ autoModel }}</option>
          <option
            v-if="
              value.model && !catalog.models.some((m) => m.id === value.model)
            "
          >
            {{ value.model }}
          </option>
          <option
            v-for="m in catalog.models.filter(
              (m) => m.id !== 'default' || value.model === 'default',
            )"
            :key="m.id"
            :value="m.id"
          >
            {{ m.label }}
          </option>
        </select></label
      >
      <label
        >Разрешения<select
          aria-label="Разрешения"
          :value="value.mode"
          :disabled="disabled || (!catalog.modes.length && !value.mode)"
          @change="change('mode', $event)"
        >
          <option value="">{{ defaultMode }}</option>
          <option
            v-if="value.mode && !catalog.modes.some((m) => m.id === value.mode)"
          >
            {{ value.mode }}
          </option>
          <option v-for="m in catalog.modes" :key="m.id" :value="m.id">
            {{ m.label }}
          </option>
        </select></label
      >
      <label v-if="efforts.length"
        >Уровень рассуждения<select
          aria-label="Уровень рассуждения"
          :value="value.effort"
          :disabled="disabled"
          @change="change('effort', $event)"
        >
          <option value="">Как в CLI</option>
          <option v-for="v in efforts" :key="v" :value="v">
            {{ effortLabels[v] || v }}
          </option>
        </select></label
      >
    </div>
    <small>{{
      !catalog.models.length
        ? "Список моделей пока недоступен. Проверьте вход и синхронизируйте CLI."
        : value.mode === "auto" && client === "codex"
          ? "Codex сам проверяет запросы разрешений. Вопросы по задаче остаются в чате."
          : "Параметры сохраняются в этой переписке и применяются к следующему сообщению."
    }}</small>
  </details>
</template>
