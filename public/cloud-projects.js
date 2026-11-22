export const cloudMode = document.documentElement.dataset.projectStore === 'cloud';

export async function cloudRequest(path, { method = 'GET', body } = {}) {
  const response = await fetch('/api/projects' + path, {
    method,
    ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(25000),
  });
  if (response.status === 204) return null;
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || 'Could not reach project storage.'), { status: response.status });
  return result;
}
