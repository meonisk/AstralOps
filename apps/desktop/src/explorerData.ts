import { computed, shallowRef, watch, type WatchSource } from "vue";
import { request } from "./vpsRequest";

export type FileTab = "file" | "history";
export type Entry = {
  name: string;
  kind: "dir" | "file" | "link" | "special";
  size: number;
};
export type Listing = {
  entries: Entry[];
  truncated: boolean;
  total?: number;
  next_offset?: number;
};
export type Preview = { text: string | null; truncated: boolean; size: number };
export type DirectoryStatus = {
  entries: Record<string, { kind: string; stamp: string }>;
  cache?: {
    state: string;
    files: number;
    bytes: number;
    omitted: number;
  } | null;
};
const cache = new Map<string, { data: Promise<unknown>; until: number }>();

export function cached<T>(url: string, ttl: number) {
  const hit = cache.get(url);
  if (hit && hit.until > Date.now()) return hit.data as Promise<T>;
  if (cache.size >= 96) cache.delete(cache.keys().next().value!);
  const data = request<T>(url).catch((error) => {
    if (cache.get(url)?.data === data) cache.delete(url);
    throw error;
  });
  cache.set(url, { data, until: Date.now() + ttl });
  return data;
}
export function clearProjectCache(id: string) {
  for (const key of cache.keys())
    if (key.startsWith("/manage/" + id + "/")) cache.delete(key);
}
export function clearFileCache(url: string) {
  cache.delete(url);
}

export function useDirectoryStatus(
  id: () => string,
  path: () => string,
  revision: WatchSource<number>,
  visible: WatchSource<boolean>,
) {
  const url = computed(
    () => "/manage/" + id() + "/file-status?path=" + encodeURIComponent(path()),
  );
  const result = shallowRef<{
    url: string;
    data?: DirectoryStatus;
    failed?: boolean;
  }>();
  watch(
    [url, revision, visible],
    ([address, , enabled], _, cleanup) => {
      if (!enabled) return;
      const project = id();
      let live = true,
        reading = false;
      let timer: ReturnType<typeof setTimeout>;
      async function read() {
        if (reading) return;
        clearTimeout(timer);
        reading = true;
        try {
          if (!document.hidden) {
            const data = await request<DirectoryStatus>(address);
            if (live) result.value = { url: address, data };
          }
        } catch {
          if (live)
            result.value = {
              url: address,
              data:
                result.value?.url === address ? result.value.data : undefined,
              failed: true,
            };
        } finally {
          reading = false;
          if (live) timer = setTimeout(read, 6000);
        }
      }
      function onEdit(event: Event) {
        const workspace = (event as CustomEvent).detail;
        if (!workspace || workspace === project) void read();
      }
      window.addEventListener("astralops:chat-edits", onEdit);
      void read();
      cleanup(() => {
        live = false;
        clearTimeout(timer);
        window.removeEventListener("astralops:chat-edits", onEdit);
      });
    },
    { immediate: true },
  );
  return computed(() =>
    result.value?.url === url.value ? result.value : undefined,
  );
}
