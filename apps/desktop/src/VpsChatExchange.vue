<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, ref } from "vue";
import { Check, Copy, MessageSquare, TerminalSquare } from "@lucide/vue";
import Button from "primevue/button";
import VpsChatQuestion from "./VpsChatQuestion.vue";
import VpsChatPatch from "./VpsChatPatch.vue";
import type { Turn } from "./vpsChatTypes";
const Markdown = defineAsyncComponent(() => import("./VpsMarkdown.vue"));

const props = defineProps<{
  root: string;
  openFile: (p: string) => void;
  openTask: (turn: number) => void;
  turn: Turn;
  id: string;
  name: string;
  terminal: () => void;
  base: string;
}>();
const all = ref(false);
const copyStatus = ref("");
let resetCopy: ReturnType<typeof setTimeout>;
async function copyAnswer() {
  clearTimeout(resetCopy);
  try {
    await navigator.clipboard.writeText(props.turn.answer);
    copyStatus.value = "Скопировано";
  } catch {
    copyStatus.value = "Копирование недоступно. Выделите текст ответа.";
  }
  resetCopy = setTimeout(() => {
    copyStatus.value = "";
  }, 4000);
}
onBeforeUnmount(() => clearTimeout(resetCopy));
const time = computed(() => new Date(props.turn.stamp));
const elapsed = (ms: number) =>
  ms < 1000 ? "< 1 с" : Math.round(ms / 1000) + " с";
</script>
<template>
  <article class="chat-exchange">
    <div class="chat-question">
      <span class="chat-byline"
        >Вы
        <time :datetime="turn.stamp" :title="time.toLocaleString('ru')">{{
          time.toLocaleTimeString("ru", { hour: "2-digit", minute: "2-digit" })
        }}</time></span
      >
      <p>{{ turn.prompt }}</p>
    </div>
    <div class="chat-answer" :data-state="turn.status">
      <div class="chat-byline">
        <span class="agent-glyph"><MessageSquare :size="13" /></span>{{ name }}
        <small v-if="turn.effective_model || turn.settings?.model">{{
          turn.effective_model || turn.settings?.model
        }}</small>
        <small v-if="turn.status !== 'running' && turn.duration_ms != null"
          >· {{ elapsed(turn.duration_ms) }}</small
        >
        <Check
          v-if="turn.status === 'done'"
          :size="13"
          aria-label="Задача завершена"
        />
      </div>
      <details v-if="turn.activity?.length" class="chat-operations">
        <summary>Действия агента · {{ turn.activity.length }}</summary>
        <ul>
          <li v-for="(op, i) in turn.activity" :key="i">
            <code>{{ op.name }}</code
            ><span
              >{{
                op.state === "failed"
                  ? "Ошибка"
                  : op.state === "running"
                    ? turn.status === "running"
                      ? "Выполняется"
                      : "Без результата"
                    : "Готово"
              }}{{ op.exit != null ? " · код " + op.exit : ""
              }}{{ op.ms != null ? " · " + elapsed(op.ms) : ""
              }}{{
                op.lines != null ? " · строк в выводе: " + op.lines : ""
              }}</span
            >
          </li>
        </ul>
      </details>
      <p v-if="turn.progress" class="chat-progress-note">{{ turn.progress }}</p>
      <div
        v-if="turn.status === 'running' && turn.interaction"
        class="task-request"
      >
        <div v-if="turn.interaction.terminalOnly" class="chat-interaction">
          <strong>{{ turn.interaction.title }}</strong
          ><span>Агент ждёт ответа в терминале этой задачи.</span>
        </div>
        <VpsChatQuestion
          v-else
          :key="turn.interaction.ticket"
          :base="base"
          :card="turn.interaction"
        />
        <Button
          size="small"
          variant="outlined"
          class="task-terminal-action"
          @click="openTask(turn.id)"
          ><TerminalSquare :size="15" /> Ответить в терминале задачи</Button
        >
      </div>
      <div
        v-else-if="turn.status === 'running'"
        role="status"
        class="chat-working"
      >
        <progress aria-label="Агент выполняет задачу" /> Выполняет задачу…
      </div>
      <p v-else-if="turn.status === 'failed'" role="alert">{{ turn.answer }}</p>
      <Markdown v-else :text="turn.answer" :root="root" :open-file="openFile" />
      <div v-if="turn.status === 'done' && turn.answer" class="answer-actions">
        <button
          type="button"
          aria-label="Скопировать ответ"
          title="Скопировать ответ в Markdown"
          @click="copyAnswer"
        >
          <Copy :size="14" /> Копировать
        </button>
        <small role="status">{{ copyStatus }}</small>
      </div>
      <small
        v-for="(reply, index) in turn.replies"
        :key="index"
        class="thread-notice"
        ><strong v-if="reply.title">{{ reply.title }} · </strong
        >{{ reply.skipped ? "Запрос пропущен" : "Ответ передан" }}
        {{
          reply.channel === "terminal" ? "в терминале задачи" : "в чате"
        }}</small
      >
      <button
        v-if="turn.code === 'login_required'"
        class="chat-login"
        @click="terminal()"
      >
        <TerminalSquare :size="14" /> Открыть терминал для входа
      </button>
      <div v-if="turn.files.length" class="chat-changes">
        <small
          >Правки в задаче · {{ turn.files.length
          }}{{ turn.more_files ? "+" : "" }}</small
        >
        <VpsChatPatch
          v-for="file in all ? turn.files : turn.files.slice(0, 4)"
          :key="file.revision"
          :id="id"
          :file="file"
        />
        <button v-if="turn.files.length > 4" @click="all = !all">
          {{ all ? "Свернуть" : "Показать ещё · " + (turn.files.length - 4) }}
        </button>
      </div>
    </div>
  </article>
</template>
