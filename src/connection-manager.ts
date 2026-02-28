import * as https from "node:https";
import { isSupabaseDomain, resolveDoH } from "./doh-resolver.js";
import { SmartAgent } from "./smart-agent.js";

const INITIAL_ATTEMPT_TIMEOUT_MS = 10_000;

const DNS_FAILURE_PATTERNS = [
    "ENOTFOUND",
    "EAI_AGAIN",
    "ECONNREFUSED",
    "ETIMEDOUT",
    "ECONNRESET",
    "UND_ERR_CONNECT_TIMEOUT",
    "getaddrinfo",
    "dns",
    "fetch failed",
    "network error",
] as const;

function isDnsOrConnectionError(err: unknown): boolean {
    if (!(err instanceof Error)) return false;
    const msg = `${err.message} ${"code" in err ? err.code : ""}`.toLowerCase();
    return DNS_FAILURE_PATTERNS.some((pat) => msg.includes(pat.toLowerCase()));
}

export interface SmartFetchOptions {
    initialTimeoutMs?: number;
}

// Drop-in fetch() replacement. Tries system DNS first,
// falls back to DoH for Supabase domains on DNS failure.
export async function smartFetch(
    input: string | URL | Request,
    init?: RequestInit,
    options?: SmartFetchOptions,
): Promise<Response> {
    const timeoutMs = options?.initialTimeoutMs ?? INITIAL_ATTEMPT_TIMEOUT_MS;

    try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);

        const callerSignal = init?.signal;
        const mergedInit: RequestInit = { ...init, signal: controller.signal };

        if (callerSignal) {
            callerSignal.addEventListener(
                "abort",
                () => controller.abort(callerSignal.reason),
                { once: true },
            );
        }

        const res = await fetch(input, mergedInit);
        clearTimeout(timer);
        return res;
    } catch (err) {
        const url = parseUrl(input);
        if (!url || !isSupabaseDomain(url.hostname) || !isDnsOrConnectionError(err)) {
            throw err;
        }
        return await fetchViaDoH(url, init);
    }
}

function parseUrl(input: string | URL | Request): URL | null {
    try {
        if (input instanceof Request) return new URL(input.url);
        return new URL(input.toString());
    } catch {
        return null;
    }
}

let _fallbackAgent: SmartAgent | null = null;
function getFallbackAgent(): SmartAgent {
    if (!_fallbackAgent) _fallbackAgent = new SmartAgent();
    return _fallbackAgent;
}

// DoH fallback: resolve via DoH, connect with node:https + SmartAgent for correct TLS SNI
async function fetchViaDoH(url: URL, init?: RequestInit): Promise<Response> {
    const resolvedIp = await resolveDoH(url.hostname);
    const agent = getFallbackAgent();

    return new Promise<Response>((resolve, reject) => {
        const headers: Record<string, string> = {};

        if (init?.headers) {
            const h = new Headers(init.headers);
            h.forEach((value, key) => { headers[key] = value; });
        }

        if (!headers["host"] && !headers["Host"]) {
            headers["Host"] = url.host;
        }

        const reqOptions: https.RequestOptions = {
            hostname: resolvedIp,
            port: url.port ? parseInt(url.port) : 443,
            path: url.pathname + url.search,
            method: (init?.method || "GET").toUpperCase(),
            headers,
            agent,
            servername: url.hostname,
        };

        const req = https.request(reqOptions, (res) => {
            const chunks: Buffer[] = [];

            res.on("data", (chunk: Buffer) => chunks.push(chunk));
            res.on("end", () => {
                const body = Buffer.concat(chunks);
                const responseHeaders = new Headers();
                for (const [key, value] of Object.entries(res.headers)) {
                    if (value) {
                        if (Array.isArray(value)) {
                            value.forEach((v) => responseHeaders.append(key, v));
                        } else {
                            responseHeaders.set(key, value);
                        }
                    }
                }

                resolve(new Response(body, {
                    status: res.statusCode || 200,
                    statusText: res.statusMessage || "",
                    headers: responseHeaders,
                }));
            });

            res.on("error", reject);
        });

        req.on("error", reject);

        if (init?.body) {
            if (typeof init.body === "string") {
                req.write(init.body);
            } else if (init.body instanceof ArrayBuffer) {
                req.write(Buffer.from(init.body));
            } else if (init.body instanceof Uint8Array) {
                req.write(init.body);
            } else {
                req.write(String(init.body));
            }
        }

        req.end();
    });
}
