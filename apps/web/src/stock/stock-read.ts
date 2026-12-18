export async function getJson<T>(
  token: string,
  url: string,
  is: (value: unknown) => value is T,
  code: string,
  signal: AbortSignal | undefined,
  fetchImpl: typeof fetch,
): Promise<T> {
  const response = await fetchImpl(url, {
    headers: { authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`${code}_${response.status}`);
  const body: unknown = await response.json();
  if (!is(body)) throw new Error(`${code}_SHAPE`);
  return body;
}

export function withSearch(path: string, entries: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(entries)) if (value !== undefined && value !== "") search.set(key, value);
  return search.size === 0 ? path : `${path}?${search.toString()}`;
}
