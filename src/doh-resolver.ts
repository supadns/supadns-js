import { Buffer } from "node:buffer";

const DOH_ENDPOINTS = [
    "https://dns.quad9.net/dns-query",
    "https://cloudflare-dns.com/dns-query",
] as const;

const DOH_TIMEOUT_MS = 5_000;
const MIN_TTL_SECONDS = 30;

interface CacheEntry {
    ip: string;
    expiresAt: number;
}

const cache = new Map<string, CacheEntry>();

export function getCached(hostname: string): string | null {
    const entry = cache.get(hostname);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
        cache.delete(hostname);
        return null;
    }
    return entry.ip;
}

export function setCache(hostname: string, ip: string, ttl: number): void {
    const effectiveTtl = Math.max(ttl, MIN_TTL_SECONDS);
    cache.set(hostname, { ip, expiresAt: Date.now() + effectiveTtl * 1000 });
}

export function clearCache(): void {
    cache.clear();
}

// DNS wire-format encoding (RFC 1035) for a single A record query
export function encodeDnsQuery(hostname: string): Buffer {
    const id = Buffer.alloc(2);
    id.writeUInt16BE(0x0001);

    const header = Buffer.from([
        ...id,
        0x01, 0x00, // RD=1
        0x00, 0x01, // QDCOUNT=1
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    ]);

    const labels = hostname.split(".");
    const questionParts: Buffer[] = [];
    for (const label of labels) {
        const len = Buffer.alloc(1);
        len.writeUInt8(label.length);
        questionParts.push(len, Buffer.from(label, "ascii"));
    }
    questionParts.push(Buffer.from([0x00]));       // root
    questionParts.push(Buffer.from([0x00, 0x01])); // QTYPE=A
    questionParts.push(Buffer.from([0x00, 0x01])); // QCLASS=IN

    return Buffer.concat([header, ...questionParts]);
}

// Decode a DNS response, return first A record or null
export function decodeDnsResponse(
    buf: Buffer,
): { ip: string; ttl: number } | null {
    let offset = 12; // skip header

    const qdcount = buf.readUInt16BE(4);
    for (let i = 0; i < qdcount; i++) {
        while (buf[offset] !== 0x00) {
            if ((buf[offset]! & 0xc0) === 0xc0) { offset += 2; break; }
            offset += buf[offset]! + 1;
        }
        if (buf[offset] === 0x00) offset += 1;
        offset += 4; // QTYPE + QCLASS
    }

    const ancount = buf.readUInt16BE(6);
    for (let i = 0; i < ancount; i++) {
        if ((buf[offset]! & 0xc0) === 0xc0) {
            offset += 2;
        } else {
            while (buf[offset] !== 0x00) { offset += buf[offset]! + 1; }
            offset += 1;
        }

        const rtype = buf.readUInt16BE(offset); offset += 2;
        offset += 2; // rclass
        const ttl = buf.readUInt32BE(offset); offset += 4;
        const rdlength = buf.readUInt16BE(offset); offset += 2;

        if (rtype === 1 && rdlength === 4) {
            const ip = `${buf[offset]}.${buf[offset + 1]}.${buf[offset + 2]}.${buf[offset + 3]}`;
            return { ip, ttl };
        }
        offset += rdlength;
    }

    return null;
}

// Resolve hostname to IPv4 via DoH. Tries Quad9 first, then Cloudflare.
// Results are cached by TTL.
export async function resolveDoH(hostname: string): Promise<string> {
    const cached = getCached(hostname);
    if (cached) return cached;

    const query = encodeDnsQuery(hostname);
    const errors: Error[] = [];

    for (const endpoint of DOH_ENDPOINTS) {
        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), DOH_TIMEOUT_MS);

            const res = await fetch(endpoint, {
                method: "POST",
                headers: {
                    "Content-Type": "application/dns-message",
                    Accept: "application/dns-message",
                },
                body: new Uint8Array(query),
                signal: controller.signal,
            });

            clearTimeout(timer);

            if (!res.ok) throw new Error(`DoH HTTP ${res.status} from ${endpoint}`);

            const arrayBuf = await res.arrayBuffer();
            const answer = decodeDnsResponse(Buffer.from(arrayBuf));

            if (!answer) throw new Error(`No A record from ${endpoint}`);

            setCache(hostname, answer.ip, answer.ttl);
            return answer.ip;
        } catch (err) {
            errors.push(err instanceof Error ? err : new Error(String(err)));
        }
    }

    throw new Error(
        `All DoH endpoints failed for ${hostname}: ${errors.map((e) => e.message).join("; ")}`,
    );
}

export function isSupabaseDomain(hostname: string): boolean {
    return hostname.endsWith(".supabase.co") || hostname === "supabase.co";
}
