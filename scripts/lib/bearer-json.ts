/**
 * One JSON request against the Ashlr API with a bearer token, shared by the
 * genome cloud scripts (keygen, team-init, push).
 *
 * Never throws on a non-2xx status or a non-JSON body: the caller gets the
 * status, the parsed body (null when the body is empty or not JSON) and the
 * raw text, and decides what to report. Network errors still throw.
 */
export interface BearerJsonResponse<T> {
  status: number;
  body: T | null;
  text: string;
}

export async function bearerJson<T>(
  method: string,
  url: string,
  token: string,
  body?: unknown,
): Promise<BearerJsonResponse<T>> {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  const init: RequestInit = { method, headers };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const res = await fetch(url, init);
  const text = await res.text();
  let j: T | null = null;
  try { j = text ? (JSON.parse(text) as T) : null; } catch { /* non-JSON */ }
  return { status: res.status, body: j, text };
}
