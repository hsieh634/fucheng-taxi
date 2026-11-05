export type Role = 'passenger' | 'driver' | 'admin';

const KEY = (r: Role) => `fucheng.token.${r}`;

export function getToken(role: Role): string | null {
  try {
    return localStorage.getItem(KEY(role));
  } catch {
    return null;
  }
}
export function setToken(role: Role, token: string | null) {
  try {
    if (token) localStorage.setItem(KEY(role), token);
    else localStorage.removeItem(KEY(role));
  } catch {
    /* 無痕模式等情況下無法儲存 */
  }
}

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export async function api<T = any>(role: Role | null, method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  const token = role ? getToken(role) : null;
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  } catch {
    throw new ApiError(0, 'network', '網路連線不穩，請確認手機有連上網路');
  }
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (!res.ok) {
    if (res.status === 401 && role) setToken(role, null);
    throw new ApiError(res.status, data?.error?.code ?? 'error', data?.error?.message ?? '發生錯誤，請稍後再試');
  }
  return data as T;
}

/** 下載需要登入的檔案（例如後台匯出 CSV） */
export async function download(role: Role, path: string, filename: string) {
  const res = await fetch(path, { headers: { Authorization: `Bearer ${getToken(role)}` } });
  if (!res.ok) throw new ApiError(res.status, 'download', '下載失敗');
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
