import { createClient, type SupabaseClient, type SupabaseClientOptions } from "@supabase/supabase-js";
import { smartFetch } from "./connection-manager.js";

export interface SmartClientOptions extends SupabaseClientOptions<string> {
    initialDnsTimeoutMs?: number;
}

// Drop-in replacement for createClient with automatic DoH fallback.
export function createSmartClient(
    supabaseUrl: string,
    supabaseKey: string,
    options?: SmartClientOptions,
): SupabaseClient {
    const { initialDnsTimeoutMs, ...supabaseOptions } = options ?? ({} as SmartClientOptions);

    const wrappedFetch: typeof globalThis.fetch = (input, init) => {
        return smartFetch(input, init, { initialTimeoutMs: initialDnsTimeoutMs });
    };

    const mergedOptions: SupabaseClientOptions<string> = {
        ...supabaseOptions,
        global: {
            ...supabaseOptions.global,
            fetch: wrappedFetch,
        },
    };

    return createClient(supabaseUrl, supabaseKey, mergedOptions) as SupabaseClient;
}
