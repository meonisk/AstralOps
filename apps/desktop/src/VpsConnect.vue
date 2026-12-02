<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { Folder, HardDrive, Monitor, Server } from "@lucide/vue";
import type { Workspace } from "@astralops/protocol";
import {
  request,
  type Connection,
  type Registration,
  type ResourceGrant,
  type ResourceMode,
} from "./vpsRequest";

const props = defineProps<{ projects?: Workspace[] }>();
const emit = defineEmits<{ done: [workspace: Workspace]; cancel: [] }>();
const desktop = !!(window as Window & { astralopsQuickCreate?: boolean })
  .astralopsQuickCreate;
const active = ref(false);
const status = ref("");
const error = ref("");
const retry = ref<Registration | null>(null);
let grantId = "";
let registering = false;
let mounted = false;

const registeredHosts = computed(() =>
  (props.projects || []).filter((ws) =>
    ["host", "ssh"].includes(
      (ws as Workspace & { resource_mode?: string }).resource_mode || "",
    ),
  ),
);

async function register(payload: Registration) {
  if (registering) return;
  registering = true;
  active.value = true;
  error.value = "";
  status.value = "Подключаем готовое окружение…";
  try {
    const workspace = await request<Workspace>(
      "/devices/automatic/register",
      "POST",
      payload,
    );
    if (mounted) emit("done", workspace);
  } catch (e) {
    error.value = String(e);
    status.value = "";
    active.value = false;
  } finally {
    registering = false;
  }
}

function ready(event: Event) {
  const data = (
    event as CustomEvent<{ connection: Connection; deviceName: string }>
  ).detail;
  if (!data?.connection || data.connection.device !== grantId) return;
  const payload = { ...data.connection, deviceName: data.deviceName };
  retry.value = payload;
  void register(payload);
}

function cancelled(event: Event) {
  const id = (event as CustomEvent<string>).detail;
  if ((id && id !== grantId) || registering || retry.value) return;
  status.value = "";
  grantId = "";
  active.value = false;
}

function failed(event: Event) {
  status.value = "";
  error.value = String((event as CustomEvent).detail);
  active.value = false;
}

onMounted(() => {
  mounted = true;
  window.addEventListener("astralops:folder-ready", ready);
  window.addEventListener("astralops:create-cancelled", cancelled);
  window.addEventListener("astralops:folder-error", failed);
});
onUnmounted(() => {
  mounted = false;
  window.removeEventListener("astralops:folder-ready", ready);
  window.removeEventListener("astralops:create-cancelled", cancelled);
  window.removeEventListener("astralops:folder-error", failed);
});

const statusByMode = {
  folder: "Выберите папку на этом компьютере…",
  vm: "Готовим виртуальную машину Ubuntu…",
  container: "Создаём контейнер на VPS…",
};
async function choose(mode: ResourceMode) {
  if (active.value) return;
  active.value = true;
  retry.value = null;
  grantId = "";
  error.value = "";
  status.value = statusByMode[mode];
  try {
    if (mode === "container") {
      const workspace = await request<Workspace>("/manage/projects", "POST", {
        name: "Контейнер " + new Date().toLocaleString("ru-RU"),
      });
      if (mounted) emit("done", workspace);
    } else {
      const grant = await request<ResourceGrant>("/devices/automatic", "POST", {
        mode,
      });
      if (!mounted) return;
      grantId = grant.id;
      const params = new URLSearchParams({
        ...grant,
        appearance: document.documentElement.dataset.appearance || "light",
      });
      location.assign("/desktop/folder?" + params);
    }
  } catch (e) {
    error.value = String(e);
    status.value = "";
    active.value = false;
  }
}
</script>

<template>
  <section class="connect-form">
    <div class="side-heading">
      <h2>Где работать?</h2>
      <button type="button" :disabled="active" @click="emit('cancel')">
        Закрыть
      </button>
    </div>
    <button
      class="resource-pick"
      :disabled="!desktop || active"
      @click="choose('folder')"
    >
      <Folder aria-hidden="true" />
      <span
        ><strong>Папка на этом ПК</strong
        ><small>Выбрать рабочее окружение или папку в проводнике</small></span
      >
    </button>
    <button
      class="resource-pick"
      :disabled="!desktop || active"
      @click="choose('vm')"
    >
      <Monitor aria-hidden="true" />
      <span
        ><strong>Виртуальная машина</strong
        ><small>Выбрать существующую Ubuntu или создать новую</small></span
      >
    </button>
    <button
      class="resource-pick"
      :disabled="active"
      @click="choose('container')"
    >
      <Server aria-hidden="true" />
      <span
        ><strong>Контейнер на VPS</strong
        ><small>Создать пустой проект на сервере</small></span
      >
    </button>
    <a v-if="!desktop" href="/download/windows"
      >Открывать локальные папки и создавать ВМ в приложении Windows</a
    >
    <button
      v-for="ws in registeredHosts"
      :key="ws.id"
      class="resource-pick"
      :disabled="active"
      @click="emit('done', ws)"
    >
      <HardDrive aria-hidden="true" />
      <span
        ><strong>{{ ws.name }}</strong
        ><small>Подключённый компьютер</small></span
      >
    </button>
    <p v-if="status" role="status">
      <progress :aria-label="status" /> {{ status }}
    </p>
    <p v-if="error" role="alert">{{ error }}</p>
    <button v-if="error && retry" :disabled="active" @click="register(retry)">
      Повторить подключение
    </button>
  </section>
</template>
