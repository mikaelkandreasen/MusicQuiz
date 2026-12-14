export class ApiError extends Error {
  constructor(status, code, data) { super(code); this.status = status; this.code = code; this.data = data; }
}
export async function api(method, url, body) {
  let r;
  try {
    r = await fetch(url, { method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  } catch {
    throw new ApiError(0, 'network');
  }
  let data = null;
  try { data = await r.json(); } catch { /* tomt svar */ }
  if (!r.ok) throw new ApiError(r.status, data?.error || 'generic', data);
  return data;
}
export const get = (u) => api('GET', u);
export const post = (u, b = {}) => api('POST', u, b);
export const put = (u, b = {}) => api('PUT', u, b);
export const del = (u) => api('DELETE', u);
// Rå upload af en fil (mp3, zip). Filnavnet sendes URL-kodet i X-Filename.
export async function upload(url, file, onProgress) {
  let r;
  try {
    r = await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(file.name || 'fil') }, body: file });
  } catch { throw new ApiError(0, 'network'); }
  let data = null;
  try { data = await r.json(); } catch { /* tomt svar */ }
  if (!r.ok) throw new ApiError(r.status, data?.error || 'generic', data);
  onProgress?.(1);
  return data;
}
