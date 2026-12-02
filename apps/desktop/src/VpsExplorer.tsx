import { useEffect, useState } from "react";
import { ChevronRight, FileText, Folder, Link2, RotateCw } from "lucide-react";
import { request } from "./VpsProjects";

type Entry = {
  name: string;
  kind: "dir" | "file" | "link" | "special";
  size: number;
};
type Listing = { entries: Entry[]; truncated: boolean; next_offset?: number };
type Preview = { text: string | null; truncated: boolean; size: number };

function Branch({
  id,
  path,
  choose,
  selected,
}: {
  id: string;
  path: string;
  choose: (path: string) => void;
  selected: string;
}) {
  const [data, setData] = useState<Listing | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<string[]>(() => {
    const prefix = path ? path + "/" : "";
    if (!selected.startsWith(prefix)) return [];
    const tail = selected.slice(prefix.length).split("/");
    return tail.length > 1 ? [prefix + tail[0]] : [];
  });
  useEffect(() => {
    let live = true;
    request<Listing>("/manage/" + id + "/tree?path=" + encodeURIComponent(path))
      .then((result) => {
        if (live) setData(result);
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [id, path]);
  const [loadingMore,setLoadingMore] = useState(false);
  const [pageError,setPageError] = useState("");
  if (error) return <p role="alert">{error}</p>;
  if (!data) return <small>Чтение каталога…</small>;
  return (
    <ul className="file-branch">
      {!path && <li><small>Папка доступна · показано {data.entries.length}</small></li>}
      {data.entries.length === 0 && (
        <li>
          <small>Папка пуста</small>
        </li>
      )}
      {data.entries.map((entry) => {
        const child = path ? path + "/" + entry.name : entry.name;
        const directory = entry.kind === "dir",
          expanded = open.includes(child);
        return (
          <li key={child}>
            <button
              type="button"
              className="file-entry"
              aria-expanded={directory ? expanded : undefined}
              aria-current={selected === child ? "true" : undefined}
              disabled={!directory && entry.kind !== "file"}
              title={child}
              onClick={() =>
                directory
                  ? setOpen((old) =>
                      expanded
                        ? old.filter((p) => p !== child)
                        : [...old, child],
                    )
                  : choose(child)
              }
            >
              {directory ? (
                <>
                  <ChevronRight
                    size={13}
                    style={{
                      transform: expanded ? "rotate(90deg)" : undefined,
                    }}
                  />
                  <Folder size={15} />
                </>
              ) : entry.kind === "file" ? (
                <FileText size={15} />
              ) : (
                <Link2 size={15} />
              )}
              <span>{entry.name}</span>
            </button>
            {directory && expanded && (
              <Branch
                id={id}
                path={child}
                choose={choose}
                selected={selected}
              />
            )}
          </li>
        );
      })}
      {data.truncated && (
        <li>
          <button disabled={loadingMore || data.next_offset === undefined} onClick={async () => {
            setLoadingMore(true);
            setPageError("");
            try {
              const more = await request<Listing>("/manage/"+id+"/tree?path="+encodeURIComponent(path)+"&offset="+data.next_offset);
              const entries = new Map([...data.entries,...more.entries].map(entry => [entry.name,entry]));
              setData({...more, entries:[...entries.values()]});
            } catch (e) { setPageError(String(e)); }
            finally { setLoadingMore(false); }
          }}>Показать ещё</button>
          {loadingMore && <progress aria-label="Чтение каталога"/>}
          {pageError && <p role="alert">{pageError}</p>}
        </li>
      )}
    </ul>
  );
}
export function FileTree({
  id,
  selected,
  choose,
  revision,
}: {
  id: string;
  selected: string;
  choose: (p: string) => void;
  revision: number;
}) {
  const [version, setVersion] = useState(0);
  return (
    <section className="explorer">
      <div className="side-heading">
        <h2>Файлы проекта</h2>
        <button
          aria-label="Обновить дерево"
          onClick={() => setVersion((v) => v + 1)}
        >
          <RotateCw size={15} />
        </button>
      </div>
      <Branch
        key={id + ":" + version + ":" + revision}
        id={id}
        path=""
        choose={choose}
        selected={selected}
      />
    </section>
  );
}
export function FilePreview({ id, path }: { id: string; path: string }) {
  const [data, setData] = useState<Preview | null>(null),
    [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    request<Preview>("/manage/" + id + "/file?path=" + encodeURIComponent(path))
      .then((d) => {
        if (live) setData(d);
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [id, path]);
  return (
    <section className="preview">
      <h2>{path}</h2>
      {error ? (
        <p role="alert">{error}</p>
      ) : data ? (
        <>
          <small>
            {data.size.toLocaleString("ru")} байт
            {data.truncated ? " · предпросмотр первых 64 КиБ" : ""}
          </small>
          {data.text === null ? (
            <p>Для этого формата текстовый просмотр недоступен.</p>
          ) : (
            <pre>{data.text || "Пустой файл"}</pre>
          )}
        </>
      ) : (
        <p>Загрузка…</p>
      )}
    </section>
  );
}
