// Talking to the Worker. Every change carries the header the Worker checks against forged requests.

export class ApiError extends Error {
  constructor(status, data) {
    super(data?.error || `The server answered ${status}`);
    this.status = status;
    this.data = data || {};
  }
}

export async function api(method, path, body) {
  const opts = { method, headers: { 'x-requested-with': 'fetch' }, credentials: 'same-origin' };
  if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers['content-type'] = 'application/json'; }
  let res;
  try { res = await fetch(path, opts); }
  catch { throw new ApiError(0, { error: 'No connection to the server. Check your internet and try again' }); }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

// Photos and screenshots are made smaller before upload: at most 2560 px on the long side,
// as WebP. It saves the site's storage and the uploader's data. GIFs stay as they are.
const SHRINK_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
export async function shrinkImage(file, maxSide = 2560) {
  if (!SHRINK_TYPES.includes(file.type) || typeof createImageBitmap !== 'function') return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size < 600_000) { bitmap.close(); return file; }
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise(r => canvas.toBlob(r, 'image/webp', 0.9));
    if (!blob || blob.type !== 'image/webp' || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.\w+$/, '') + '.webp', { type: 'image/webp' });
  } catch { return file; }
}

export async function uploadFile(original) {
  const file = await shrinkImage(original);
  const res = await fetch(`/api/uploads?name=${encodeURIComponent(file.name)}`, {
    method: 'PUT', body: file, headers: { 'x-requested-with': 'fetch' }, credentials: 'same-origin',
  }).catch(() => null);
  if (!res) throw new ApiError(0, { error: 'The upload did not get through' });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}
