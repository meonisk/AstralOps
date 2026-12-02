<script setup lang="ts">
import { computed, reactive, ref } from "vue";
import Button from "primevue/button";
import { request } from "./vpsRequest";
import type { Interaction, Question } from "./vpsChatTypes";

const props = defineProps<{ base: string; card: Interaction }>();
const selected = reactive<Record<string, string[]>>({});
const custom = reactive<Record<string, string>>({});
const error = ref("");
const state = ref<"idle" | "sending" | "sent">("idle");
const answers = computed(() =>
  Object.fromEntries(
    props.card.questions.map((q) => {
      const values = selected[q.id] || [];
      const text = custom[q.id] || "";
      return [
        q.id,
        Array.from(
          new Set(
            text.trim() || (q.secret && text) ? [...values, text] : values,
          ),
        ),
      ];
    }),
  ),
);
const valid = computed(() =>
  Object.values(answers.value).every((a) => a.length && a.length <= 32),
);
function choose(q: Question, value: string) {
  if (!q.multi) {
    custom[q.id] = "";
    selected[q.id] = [value];
    return;
  }
  const values = selected[q.id] || [];
  selected[q.id] = values.includes(value)
    ? values.filter((v) => v !== value)
    : [...values, value];
}
function typeAnswer(q: Question, event: Event) {
  const text = (event.target as HTMLInputElement).value;
  if (!q.multi && text) selected[q.id] = [];
  custom[q.id] = text;
}
async function reply(skip: boolean) {
  if (state.value !== "idle" || (!skip && !valid.value)) return;
  error.value = "";
  state.value = "sending";
  try {
    await request(props.base + "/reply", "POST", {
      ticket: props.card.ticket,
      skip,
      answers: skip ? {} : answers.value,
    });
    state.value = "sent";
  } catch (e) {
    state.value = "idle";
    error.value = String(e);
  }
}
</script>
<template>
  <form class="chat-interaction" @submit.prevent="reply(false)">
    <strong>{{ card.title }}</strong>
    <pre v-if="card.detail">{{ card.detail }}</pre>
    <fieldset
      v-for="q in card.questions"
      :key="q.id"
      :disabled="state !== 'idle'"
    >
      <legend>{{ q.title }}</legend>
      <label v-for="o in q.options" :key="o.value"
        ><input
          :type="q.multi ? 'checkbox' : 'radio'"
          :name="card.ticket + q.id"
          :checked="selected[q.id]?.includes(o.value) || false"
          @change="choose(q, o.value)"
        /><span
          >{{ o.label
          }}<small v-if="o.description">{{ o.description }}</small></span
        ></label
      >
      <input
        v-if="q.free"
        :aria-label="q.options.length ? 'Свой ответ' : q.title"
        placeholder="Ваш ответ"
        :type="q.secret ? 'password' : 'text'"
        autocomplete="off"
        maxlength="4096"
        :value="custom[q.id] || ''"
        @input="typeAnswer(q, $event)"
      />
    </fieldset>
    <div>
      <Button
        type="submit"
        size="small"
        :disabled="state !== 'idle' || !valid"
        >{{
          state === "sending"
            ? "Отправляем…"
            : state === "sent"
              ? "Передано агенту"
              : "Отправить выбор"
        }}</Button
      >
      <Button
        type="button"
        size="small"
        severity="secondary"
        :disabled="state !== 'idle'"
        @click="reply(true)"
        >Пропустить</Button
      >
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
  </form>
</template>
