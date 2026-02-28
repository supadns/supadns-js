import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

describe("connection-manager: smartFetch", () => {
    const originalFetch = globalThis.fetch;

    afterEach(() => {
        globalThis.fetch = originalFetch;
        vi.restoreAllMocks();
    });

    it("should pass through successful requests without fallback", async () => {
        const mockResponse = new Response(JSON.stringify({ ok: true }), {
            status: 200,
        });

        globalThis.fetch = vi.fn().mockResolvedValue(mockResponse);

        // Dynamic import so our mocked fetch is in place
        const { smartFetch } = await import("../src/connection-manager.js");

        const res = await smartFetch("https://example.com/api");
        expect(res.status).toBe(200);
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    });

    it("should throw non-DNS errors for non-Supabase domains", async () => {
        const dnsError = new Error("getaddrinfo ENOTFOUND example.com");
        (dnsError as any).code = "ENOTFOUND";

        globalThis.fetch = vi.fn().mockRejectedValue(dnsError);

        const { smartFetch } = await import("../src/connection-manager.js");

        // Non-Supabase domain → should NOT fallback, just throw
        await expect(
            smartFetch("https://example.com/api"),
        ).rejects.toThrow("ENOTFOUND");
    });

    it("should preserve request method and headers across attempts", async () => {
        const mockResponse = new Response("ok", { status: 200 });
        const fetchSpy = vi.fn().mockResolvedValue(mockResponse);
        globalThis.fetch = fetchSpy;

        const { smartFetch } = await import("../src/connection-manager.js");

        await smartFetch("https://example.com/api", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ key: "value" }),
        });

        const [, init] = fetchSpy.mock.calls[0];
        expect(init.method).toBe("POST");
        expect(init.headers).toEqual({ "Content-Type": "application/json" });
        expect(init.body).toBe('{"key":"value"}');
    });
});
