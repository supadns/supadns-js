import * as https from "node:https";
import * as tls from "node:tls";
import type { Duplex } from "node:stream";
import { resolveDoH, isSupabaseDomain } from "./doh-resolver.js";

// Custom HTTPS Agent that resolves Supabase domains via DoH
// and connects to the resolved IP with correct TLS SNI.
export class SmartAgent extends https.Agent {
    constructor(options?: https.AgentOptions) {
        super({ ...options, keepAlive: true });
    }

    createConnection(
        options: Record<string, any>,
        callback?: (err: Error | null, stream: Duplex) => void,
    ): Duplex | null | undefined {
        const hostname: string = options.host || options.servername || "";
        const port: number = options.port || 443;

        if (!isSupabaseDomain(hostname)) {
            return super.createConnection(options, callback);
        }

        resolveDoH(hostname)
            .then((resolvedIp) => {
                const socket = tls.connect(
                    {
                        host: resolvedIp,
                        port,
                        servername: hostname, // SNI must match the real hostname
                        rejectUnauthorized: options.rejectUnauthorized ?? true,
                        ALPNProtocols: options.ALPNProtocols,
                        ca: options.ca,
                        cert: options.cert,
                        key: options.key,
                    },
                    () => callback?.(null, socket),
                );
                socket.on("error", (err: Error) => callback?.(err, socket));
            })
            .catch((err: unknown) => {
                callback?.(err instanceof Error ? err : new Error(String(err)), null as any);
            });

        return undefined;
    }
}

let _sharedAgent: SmartAgent | null = null;

export function getSharedAgent(): SmartAgent {
    if (!_sharedAgent) _sharedAgent = new SmartAgent();
    return _sharedAgent;
}
