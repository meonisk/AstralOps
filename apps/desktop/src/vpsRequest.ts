export type ResourceMode = "vm" | "folder" | "container";

export type Connection = {
  device: string;
  name: string;
  hostKey: string;
  transportKey: string;
};

export type Registration = Connection & { deviceName: string };
export type ResourceGrant = {
  id: string;
  key: string;
  mode: string;
  port: string;
  pin: string;
};

export type ProjectInfo = {
  device?: string;
  mode?: string;
  running: boolean;
  files: string[];
  publicKey: string;
};

export async function request<T>(
  path: string,
  method = "GET",
  data?: object | File,
): Promise<T> {
  const file = data instanceof File;
  const response = await fetch(path, {
    method,
    signal: method === "GET" ? AbortSignal.timeout(45000) : undefined,
    headers: data && !file ? { "Content-Type": "application/json" } : {},
    body: file ? data : data ? JSON.stringify(data) : undefined,
  });
  if (response.status === 401) {
    location.assign("/login");
    throw Error("Войдите снова");
  }
  if (!response.ok) {
    const body = await response.text();
    let message = body;
    try {
      const parsed = JSON.parse(body);
      if (typeof parsed?.message === "string" && parsed.message)
        message = parsed.message;
    } catch {
      /* The server can return a plain-text error. */
    }
    throw Error(message);
  }
  return response.json();
}
