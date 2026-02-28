export { createSmartClient, type SmartClientOptions } from "./supabase-wrapper.js";
export { smartFetch } from "./connection-manager.js";
export {
    resolveDoH,
    isSupabaseDomain,
    clearCache,
    getCached,
    setCache,
} from "./doh-resolver.js";
export { SmartAgent, getSharedAgent } from "./smart-agent.js";
