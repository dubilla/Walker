import { afterEach, describe, expect, it, vi } from "vitest";
import app from "../src/index";
import masters from "./fixtures/leaderboard-masters-2026.json";
import scoreboard from "./fixtures/scoreboard.json";

function stubEspn(handler: (url: URL) => Response | Promise<Response>) {
	return vi
		.spyOn(globalThis, "fetch")
		.mockImplementation(async (input) =>
			handler(new URL(input instanceof Request ? input.url : String(input))),
		);
}

function espn(url: URL): Response {
	if (url.pathname.endsWith("/golf/pga/scoreboard")) {
		return Response.json(scoreboard);
	}
	if (url.searchParams.get("event") === "401811941") {
		return Response.json(masters);
	}
	return Response.json({ events: [] });
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("GET /tournaments", () => {
	it("lists this week's events", async () => {
		stubEspn(espn);
		const res = await app.request("/tournaments");
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual([
			expect.objectContaining({ id: "401850982", status: "final" }),
		]);
	});

	it("returns 502 when ESPN is down", async () => {
		stubEspn(() => new Response("oops", { status: 503 }));
		const res = await app.request("/tournaments");
		expect(res.status).toBe(502);
		expect(await res.json()).toEqual({
			error: "Upstream data source unavailable",
		});
	});

	it("returns 502 when the network fails", async () => {
		stubEspn(() => {
			throw new TypeError("network down");
		});
		const res = await app.request("/tournaments");
		expect(res.status).toBe(502);
	});

	it("returns 502 when ESPN changes shape", async () => {
		stubEspn(() => Response.json({ events: [{ id: 1 }] }));
		const res = await app.request("/tournaments");
		expect(res.status).toBe(502);
	});
});

describe("GET /tournaments/:id", () => {
	it("returns the leaderboard for an event", async () => {
		const fetch = stubEspn(espn);
		const res = await app.request("/tournaments/401811941");
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			name: string;
			competitors: { name: string }[];
		};
		expect(body.name).toBe("Masters Tournament");
		expect(body.competitors[0]?.name).toBe("Rory McIlroy");
		expect(String(fetch.mock.calls[0]?.[0])).toContain("event=401811941");
	});

	it("returns 404 for an unknown event", async () => {
		stubEspn(espn);
		const res = await app.request("/tournaments/5000");
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ error: "Tournament 5000 not found" });
	});

	it("returns 501 for formats Walker cannot represent", async () => {
		stubEspn(() =>
			Response.json({ events: [{ id: "401824815", competitions: [[]] }] }),
		);
		const res = await app.request("/tournaments/401824815");
		expect(res.status).toBe(501);
		expect(await res.json()).toEqual({
			error: "Tournament format not supported",
		});
	});

	it("returns 404 without calling ESPN for a malformed id", async () => {
		const fetch = stubEspn(espn);
		const res = await app.request("/tournaments/abc");
		expect(res.status).toBe(404);
		expect(fetch).not.toHaveBeenCalled();
	});
});

it("returns JSON 404 for unknown routes", async () => {
	const res = await app.request("/nope");
	expect(res.status).toBe(404);
	expect(await res.json()).toEqual({ error: "Not found" });
});
