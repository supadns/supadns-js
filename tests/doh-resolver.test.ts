import { describe, it, expect, beforeEach, vi } from "vitest";
import {
    encodeDnsQuery,
    decodeDnsResponse,
    getCached,
    setCache,
    clearCache,
    isSupabaseDomain,
} from "../src/doh-resolver.js";
import { Buffer } from "node:buffer";

describe("doh-resolver", () => {
    // ---- DNS Wire-Format Tests ------------------------------------------------

    describe("encodeDnsQuery", () => {
        it("should encode a valid DNS A query", () => {
            const buf = encodeDnsQuery("example.com");

            // Header is 12 bytes
            expect(buf.length).toBeGreaterThan(12);

            // Transaction ID
            expect(buf.readUInt16BE(0)).toBe(0x0001);

            // Flags: RD = 1
            expect(buf.readUInt16BE(2)).toBe(0x0100);

            // QDCOUNT = 1
            expect(buf.readUInt16BE(4)).toBe(1);

            // ANCOUNT = 0
            expect(buf.readUInt16BE(6)).toBe(0);
        });

        it("should encode multi-label domains correctly", () => {
            const buf = encodeDnsQuery("my.project.supabase.co");
            // Should contain 4 labels: my, project, supabase, co
            expect(buf.length).toBeGreaterThan(12);
        });
    });

    describe("decodeDnsResponse", () => {
        it("should return null for a response with no A records", () => {
            // Minimal valid DNS response with 0 answers
            const buf = Buffer.from([
                0x00, 0x01, // ID
                0x81, 0x80, // Flags: QR=1, RD=1, RA=1
                0x00, 0x01, // QDCOUNT = 1
                0x00, 0x00, // ANCOUNT = 0
                0x00, 0x00, // NSCOUNT = 0
                0x00, 0x00, // ARCOUNT = 0
                // Question: example.com A IN
                0x07, ...Buffer.from("example"), 0x03, ...Buffer.from("com"), 0x00,
                0x00, 0x01, // QTYPE = A
                0x00, 0x01, // QCLASS = IN
            ]);

            expect(decodeDnsResponse(buf)).toBeNull();
        });

        it("should decode an A record from a valid response", () => {
            // Build a response with 1 A record for example.com → 93.184.216.34
            const buf = Buffer.from([
                0x00, 0x01, // ID
                0x81, 0x80, // Flags
                0x00, 0x01, // QDCOUNT = 1
                0x00, 0x01, // ANCOUNT = 1
                0x00, 0x00, // NSCOUNT = 0
                0x00, 0x00, // ARCOUNT = 0
                // Question: example.com A IN
                0x07, ...Buffer.from("example"), 0x03, ...Buffer.from("com"), 0x00,
                0x00, 0x01, 0x00, 0x01,
                // Answer: pointer to name, type A, class IN, TTL=300, IP=93.184.216.34
                0xc0, 0x0c, // name pointer → offset 12
                0x00, 0x01, // TYPE = A
                0x00, 0x01, // CLASS = IN
                0x00, 0x00, 0x01, 0x2c, // TTL = 300
                0x00, 0x04, // RDLENGTH = 4
                93, 184, 216, 34, // RDATA
            ]);

            const result = decodeDnsResponse(buf);
            expect(result).not.toBeNull();
            expect(result!.ip).toBe("93.184.216.34");
            expect(result!.ttl).toBe(300);
        });
    });

    // ---- Cache Tests ----------------------------------------------------------

    describe("cache", () => {
        beforeEach(() => {
            clearCache();
        });

        it("should return null for uncached hostnames", () => {
            expect(getCached("unknown.supabase.co")).toBeNull();
        });

        it("should store and retrieve cached entries", () => {
            setCache("test.supabase.co", "1.2.3.4", 600);
            expect(getCached("test.supabase.co")).toBe("1.2.3.4");
        });

        it("should expire entries after TTL", () => {
            vi.useFakeTimers();
            setCache("test.supabase.co", "1.2.3.4", 60);
            expect(getCached("test.supabase.co")).toBe("1.2.3.4");

            // Advance past TTL
            vi.advanceTimersByTime(61_000);
            expect(getCached("test.supabase.co")).toBeNull();

            vi.useRealTimers();
        });

        it("should enforce minimum TTL of 30 seconds", () => {
            vi.useFakeTimers();
            setCache("test.supabase.co", "1.2.3.4", 1); // TTL = 1s, but MIN is 30s

            vi.advanceTimersByTime(5_000); // 5s later
            expect(getCached("test.supabase.co")).toBe("1.2.3.4"); // still cached

            vi.advanceTimersByTime(26_000); // 31s total
            expect(getCached("test.supabase.co")).toBeNull(); // expired at 30s

            vi.useRealTimers();
        });
    });

    // ---- Domain Detection Tests -----------------------------------------------

    describe("isSupabaseDomain", () => {
        it("should match *.supabase.co", () => {
            expect(isSupabaseDomain("myproject.supabase.co")).toBe(true);
            expect(isSupabaseDomain("auth.myproject.supabase.co")).toBe(true);
            expect(isSupabaseDomain("supabase.co")).toBe(true);
        });

        it("should not match non-Supabase domains", () => {
            expect(isSupabaseDomain("google.com")).toBe(false);
            expect(isSupabaseDomain("supabase.com")).toBe(false);
            expect(isSupabaseDomain("notsupabase.co")).toBe(false);
        });
    });
});
