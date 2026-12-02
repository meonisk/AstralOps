<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { request, type ProjectInfo } from "./vpsRequest";

const props = defineProps<{ id: string }>();
const emit = defineEmits<{ changed: [] }>();
const base = computed(() => "/manage/" + encodeURIComponent(props.id));
const desktop = !!(window as Window & { astralopsDesktop?: boolean })
  .astralopsDesktop;
const modeNames: Record<string, string> = {
  folder: "Папка в контейнере владельца",
  vm: "Гостевая виртуальная машина",
  host: "Linux-хост",
  ssh: "SSH-сервер",
};
const info = ref<ProjectInfo | null>(null);
const error = ref("");
const message = ref("");
const busy = ref(false);
const operation = ref("");
const transfer = ref<{ total: number; done: number }>();
const drag = ref(false);
const input = ref<HTMLInputElement | null>(null);
const repo = ref("");
let generation = 0;

watch(
  base,
  async (path, _, onCleanup) => {
    const current = ++generation;
    onCleanup(() => {
      generation++;
    });
    info.value = null;
    error.value = "";
    message.value = "";
    busy.value = false;
    drag.value = false;
    repo.value = "";
    try {
      const result = await request<ProjectInfo>(path);
      if (current === generation) info.value = result;
    } catch (e) {
      if (current === generation) error.value = String(e);
    }
  },
  { immediate: true },
);

async function perform(
  task: (path: string) => Promise<ProjectInfo>,
  success: string,
  label: string,
) {
  if (busy.value) return;
  const current = generation;
  const path = base.value;
  busy.value = true;
  operation.value = label;
  transfer.value = undefined;
  error.value = "";
  message.value = "";
  try {
    const result = await task(path);
    if (current !== generation) return;
    info.value = result;
    message.value = success;
    emit("changed");
  } catch (e) {
    if (current !== generation) return;
    error.value = String(e);
    try {
      const result = await request<ProjectInfo>(path);
      if (current === generation) info.value = result;
    } catch {
      /* Keep the operation error visible. */
    }
  } finally {
    if (current === generation) busy.value = false;
  }
}

function toggleContainer() {
  const action = info.value?.running ? "/stop" : "/start";
  return perform(
    (path) => request<ProjectInfo>(path + action, "POST"),
    "Состояние обновлено",
    action === "/stop" ? "Останавливаем контейнер…" : "Запускаем контейнер…",
  );
}

async function upload(files: File[]) {
  const previous = info.value;
  if (!files.length || !previous?.running) return;
  await perform(
    async (path) => {
      const names = new Set<string>();
      for (const file of files) {
        if (file.size > 32 * 1024 * 1024)
          throw Error(file.name + ": предел 32 МиБ на файл");
        if (names.has(file.name))
          throw Error(
            "Два файла с именем " + file.name + ". Выберите разные имена.",
          );
        names.add(file.name);
      }
      const progress = { total: files.length, done: 0 };
      transfer.value = { ...progress };
      let next = 0;
      const errors: string[] = [];
      const poolSize = navigator.hardwareConcurrency >= 4 ? 2 : 1;
      async function worker() {
        while (next < files.length && !errors.length) {
          const file = files[next++];
          try {
            await request<ProjectInfo>(
              path + "/upload?name=" + encodeURIComponent(file.name),
              "POST",
              file,
            );
            progress.done++;
            transfer.value = { ...progress };
          } catch (e) {
            errors.push(file.name + ": " + String(e));
          }
        }
      }
      await Promise.all(
        Array.from({ length: Math.min(poolSize, files.length) }, worker),
      );
      if (errors.length && progress.done) emit("changed");
      if (errors.length)
        throw Error(
          "Загружено " +
            progress.done +
            " из " +
            files.length +
            ". " +
            errors.join(" · "),
        );
      return await request<ProjectInfo>(path);
    },
    "Загружено файлов: " + files.length,
    "Загружаем файлы…",
  );
}

function drop(event: DragEvent) {
  drag.value = false;
  void upload(Array.from(event.dataTransfer?.files || []));
}

function uploadSelected(event: Event) {
  const picker = event.target as HTMLInputElement;
  const files = Array.from(picker.files || []);
  picker.value = "";
  void upload(files);
}

function cloneRepo() {
  const url = repo.value;
  return perform(
    (path) => request<ProjectInfo>(path + "/clone", "POST", { url }),
    "Репозиторий загружен в /workspace",
    "Клонируем репозиторий…",
  );
}

function manageDevice() {
  if (!info.value?.device) return;
  const params = new URLSearchParams({
    id: info.value.device,
    appearance: document.documentElement.dataset.appearance || "light",
  });
  location.assign("/desktop/folder?" + params);
}
function selectKey(event: FocusEvent) {
  (event.target as HTMLInputElement).select();
}
</script>

<template>
  <section class="project-tools">
    <template v-if="info?.mode">
      <h2>Подключённый компьютер</h2>
      <button
        v-if="desktop && info.device && ['folder', 'vm'].includes(info.mode)"
        @click="manageDevice"
      >
        Управлять окружением на этом ПК
      </button>
      <p>
        {{ modeNames[info.mode] }}. Управление ресурсами и отзыв доступа
        выполняются на предоставляющем компьютере.
      </p>
    </template>
    <template v-else>
      <div class="tools-head">
        <h2>Окружение проекта</h2>
        <template v-if="info">
          <small>{{
            info.running ? "Контейнер работает" : "Контейнер остановлен"
          }}</small>
          <button :disabled="busy" @click="toggleContainer">
            {{ info.running ? "Остановить контейнер" : "Запустить контейнер" }}
          </button>
        </template>
      </div>
      <template v-if="info">
        <div
          class="drop-area"
          :data-drag="drag"
          @dragover.prevent="drag = true"
          @dragleave="drag = false"
          @drop.prevent="drop"
        >
          <div>
            <strong>Файлы проекта</strong
            ><small>Перетащите файлы в /workspace · до 32 МиБ каждый</small>
          </div>
          <button :disabled="busy || !info.running" @click="input?.click()">
            Выбрать файлы
          </button>
          <input
            ref="input"
            hidden
            type="file"
            multiple
            @change="uploadSelected"
          />
        </div>
        <details>
          <summary>Подключить GitHub-репозиторий</summary>
          <form class="project-form" @submit.prevent="cloneRepo">
            <label
              >Адрес репозитория<input
                v-model="repo"
                name="url"
                required
                placeholder="git@github.com:owner/repo.git"
            /></label>
            <button :disabled="busy || !info.running">Клонировать</button>
          </form>
          <p>
            Для приватного репозитория добавьте этот публичный ключ в GitHub →
            Settings → Deploy keys и укажите SSH-адрес. Для публичного подойдёт
            HTTPS.
          </p>
          <input
            aria-label="Публичный ключ проекта"
            readonly
            :value="info.publicKey"
            @focus="selectKey"
          />
        </details>
      </template>
      <div v-if="busy" role="status" class="operation-progress">
        <span
          >{{ operation }}
          <template v-if="transfer"
            >{{ transfer.done }} из {{ transfer.total }}</template
          ></span
        >
        <progress
          :value="transfer?.done"
          :max="transfer?.total"
          :aria-label="operation"
        />
      </div>
      <p v-if="message" role="status">{{ message }}</p>
      <p v-if="error" role="alert">{{ error }}</p>
    </template>
  </section>
</template>
