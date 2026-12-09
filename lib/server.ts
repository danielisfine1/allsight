import "server-only";

// Calls from the web app to the server (server/src/index.ts). The server is a
// separate process; SERVER_HOST, SERVER_PORT and SERVER_INTERNAL_TOKEN in .env
// say where it is and prove the call comes from us. Only server code calls it,
// after checking who's signed in: the server trusts the userId it's given
// because of the shared token.

export class ServerError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function serverUrl(path: string): string {
  const host = process.env.SERVER_HOST && process.env.SERVER_HOST !== "0.0.0.0" ? process.env.SERVER_HOST : "127.0.0.1";
  return `http://${host}:${process.env.SERVER_PORT || 4050}${path}`;
}

/**
 * Calls the server and returns its JSON. GET without a body, POST with one.
 * Its errors come back as ServerErrors with the same code; a server that
 * isn't running is status 503, code "unavailable", and one that takes longer
 * than timeoutMs (15 s unless the call says) is 504, code "timeout".
 */
export async function callServer<T>(path: string, body?: Record<string, unknown>, options: { timeoutMs?: number } = {}): Promise<T> {
  const token = process.env.SERVER_INTERNAL_TOKEN;
  if (!token) throw new ServerError(503, "unavailable", "SERVER_INTERNAL_TOKEN is empty in .env.");
  const timeoutMs = options.timeoutMs ?? 15_000;
  let res: Response;
  try {
    res = await fetch(serverUrl(path), {
      method: body ? "POST" : "GET",
      headers: { "content-type": "application/json", "x-internal-token": token },
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new ServerError(504, "timeout", `The server didn't answer within ${Math.round(timeoutMs / 1000)} seconds.`);
    }
    throw new ServerError(503, "unavailable", `The server isn't answering at ${serverUrl("")}. Start it with npm run server:dev.`);
  }
  const json = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
  if (!res.ok) {
    throw new ServerError(res.status, json?.error?.code ?? "server_error", json?.error?.message ?? `The server answered ${res.status}.`);
  }
  return json as T;
}
