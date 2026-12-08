import { afterEach, describe, expect, it, vi } from "vitest";
import app from "../src/index";
import masters from "./fixtures/leaderboard-masters-2026.json";
import scoreboard from "./fixtures/scoreboard.json";
import season2025 from "./fixtures/season-2025.json";

function stubEspn(handler: (url: URL) => Response | Promise<Response>) {
	return vi
		.spyOn(globalThis, "fetch")
		.mockImplementation(async (input) =>
			handler(new URL(input instanceof Request ? input.url : String(input))),
		);
}

function espn(url: URL): Response {
	if (url.pathname.endsWith("/golf/pga/scoreboard")) {
		const dates = url.searchParams.get("dates");
		if (dates === "20250101") return Response.json(season2025);
		if (dates)
			return Response.json({ leagues: [{ calendar: [] }], events: [] });
		return Response.json(scoreboard);
	}
	if (url.searchParams.get("event") === "401811941") {
		return Response.json(masters);
	}
	return Response.json({ events: [] });
}

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

function liveHoustonOpen() {
	const data = structuredClone(scoreboard);
	const event = data.events[0];
	if (!event) throw new Error("fixture has no event");
	Object.assign(event, {
		id: "401703502",
		name: "Texas Children's Houston Open",
		date: "2025-03-27T04:00Z",
		endDate: "2025-03-30T04:00Z",
	});
	event.status.type.state = "in";
	return data;
}

describe("GET /v1/tournaments", () => {
	it("lists this week's events", async () => {
		stubEspn(espn);
		const res = await app.request("/v1/tournaments");
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual([
			expect.objectContaining({ id: "401850982", status: "final" }),
		]);
	});

	it("filters this week's events by status", async () => {
		stubEspn(espn);
		const final = await app.request("/v1/tournaments?status=final");
		expect(await final.json()).toHaveLength(1);
		const live = await app.request("/v1/tournaments?status=in_progress");
		expect(await live.json()).toEqual([]);
	});

	it("lists a past season with ids that open with /tournaments/:id", async () => {
		const fetch = stubEspn(espn);
		const res = await app.request("/v1/tournaments?season=2025");
		expect(res.status).toBe(200);
		const season = (await res.json()) as { id: string; name: string }[];
		expect(season).toHaveLength(49);
		const masters2025 = season.find((t) => t.name === "Masters Tournament");
		expect(masters2025?.id).toBe("401703504");

		await app.request(`/v1/tournaments/${masters2025?.id}`);
		expect(String(fetch.mock.calls.at(-1)?.[0])).toContain("event=401703504");
	});

	it("uses the live scoreboard for this week's events", async () => {
		vi.useFakeTimers({ now: new Date("2025-03-31T12:00Z") });
		stubEspn((url) =>
			url.searchParams.has("dates")
				? Response.json(season2025)
				: Response.json(liveHoustonOpen()),
		);
		const res = await app.request(
			"/v1/tournaments?season=2025&status=in_progress",
		);
		expect(await res.json()).toEqual([
			{
				id: "401703502",
				name: "Texas Children's Houston Open",
				startDate: "2025-03-27T04:00Z",
				endDate: "2025-03-30T04:00Z",
				status: "in_progress",
			},
		]);
	});

	it("lists a past season without the live scoreboard", async () => {
		vi.useFakeTimers({ now: new Date("2026-12-06T12:00Z") });
		const fetch = stubEspn((url) =>
			url.searchParams.has("dates")
				? Response.json(season2025)
				: new Response("oops", { status: 503 }),
		);
		const res = await app.request("/v1/tournaments?season=2025");
		expect(res.status).toBe(200);
		expect(await res.json()).toHaveLength(49);
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it("returns an empty list for a season ESPN doesn't have", async () => {
		const fetch = stubEspn(espn);
		const future = await app.request("/v1/tournaments?season=2099");
		expect(future.status).toBe(200);
		expect(await future.json()).toEqual([]);
		const early = await app.request("/v1/tournaments?season=0001");
		expect(early.status).toBe(200);
		expect(await early.json()).toEqual([]);
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it("returns 502 when the season calendar fails", async () => {
		stubEspn(() => new Response("oops", { status: 503 }));
		const res = await app.request("/v1/tournaments?season=2025");
		expect(res.status).toBe(502);
	});

	it("rejects an invalid season or status without calling ESPN", async () => {
		const fetch = stubEspn(espn);
		const badSeason = await app.request("/v1/tournaments?season=last");
		expect(badSeason.status).toBe(400);
		expect(await badSeason.json()).toEqual({
			error: "season must be a four-digit year",
		});
		const badStatus = await app.request("/v1/tournaments?status=done");
		expect(badStatus.status).toBe(400);
		expect(await badStatus.json()).toEqual({
			error: "status must be one of scheduled, in_progress, final",
		});
		for (const query of ["season=", "status="]) {
			expect((await app.request(`/v1/tournaments?${query}`)).status).toBe(400);
		}
		expect(fetch).not.toHaveBeenCalled();
	});

	it("returns 502 when ESPN is down", async () => {
		stubEspn(() => new Response("oops", { status: 503 }));
		const res = await app.request("/v1/tournaments");
		expect(res.status).toBe(502);
		expect(await res.json()).toEqual({
			error: "Upstream data source unavailable",
		});
	});

	it("returns 502 when the network fails", async () => {
		stubEspn(() => {
			throw new TypeError("network down");
		});
		const res = await app.request("/v1/tournaments");
		expect(res.status).toBe(502);
	});

	it("returns 502 when ESPN changes shape", async () => {
		stubEspn(() => Response.json({ events: [{ id: 1 }] }));
		const res = await app.request("/v1/tournaments");
		expect(res.status).toBe(502);
	});
});

describe("GET /v1/tournaments/:id", () => {
	it("returns the leaderboard for an event", async () => {
		const fetch = stubEspn(espn);
		const res = await app.request("/v1/tournaments/401811941");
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
		const res = await app.request("/v1/tournaments/5000");
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ error: "Tournament 5000 not found" });
	});

	it("returns 501 for formats Walker cannot represent", async () => {
		stubEspn(() =>
			Response.json({ events: [{ id: "401824815", competitions: [[]] }] }),
		);
		const res = await app.request("/v1/tournaments/401824815");
		expect(res.status).toBe(501);
		expect(await res.json()).toEqual({
			error: "Tournament format not supported",
		});
	});

	it("returns 404 without calling ESPN for a malformed id", async () => {
		const fetch = stubEspn(espn);
		const res = await app.request("/v1/tournaments/abc");
		expect(res.status).toBe(404);
		expect(fetch).not.toHaveBeenCalled();
	});
});

it("returns JSON 404 for unknown routes", async () => {
	const res = await app.request("/nope");
	expect(res.status).toBe(404);
	expect(await res.json()).toEqual({ error: "Not found" });
});

describe("unversioned routes", () => {
	it("redirect to /v1 with the query string", async () => {
		const fetch = stubEspn(espn);
		const list = await app.request("/tournaments?season=2025&status=final");
		expect(list.status).toBe(308);
		expect(list.headers.get("location")).toBe(
			"/v1/tournaments?season=2025&status=final",
		);
		const one = await app.request("/tournaments/401811941");
		expect(one.status).toBe(308);
		expect(one.headers.get("location")).toBe("/v1/tournaments/401811941");
		expect(fetch).not.toHaveBeenCalled();
	});
});

describe("CORS", () => {
	it("allows any origin to read responses", async () => {
		stubEspn(espn);
		const res = await app.request("/v1/tournaments/401811941", {
			headers: { origin: "https://example.com" },
		});
		expect(res.headers.get("access-control-allow-origin")).toBe("*");
		expect(res.headers.get("access-control-expose-headers")).toContain("ETag");
	});

	it("answers preflight requests", async () => {
		const res = await app.request("/v1/tournaments", {
			method: "OPTIONS",
			headers: {
				origin: "https://example.com",
				"access-control-request-method": "GET",
			},
		});
		expect(res.status).toBe(204);
		expect(res.headers.get("access-control-allow-origin")).toBe("*");
		expect(res.headers.get("access-control-allow-methods")).toContain("GET");
	});
});

describe("HTTP caching", () => {
	it("returns 304 when the ETag still matches", async () => {
		stubEspn(espn);
		const first = await app.request("/v1/tournaments/401811941");
		const tag = first.headers.get("etag");
		expect(tag).toMatch(/^".+"$/);

		const again = await app.request("/v1/tournaments/401811941", {
			headers: { "if-none-match": tag ?? "", origin: "https://example.com" },
		});
		expect(again.status).toBe(304);
		expect(await again.text()).toBe("");
		expect(again.headers.get("etag")).toBe(tag);
		expect(again.headers.get("cache-control")).toBe("public, max-age=86400");
		expect(again.headers.get("access-control-allow-origin")).toBe("*");
	});

	it("returns 200 when the ETag has changed", async () => {
		stubEspn(espn);
		const res = await app.request("/v1/tournaments/401811941", {
			headers: { "if-none-match": '"stale"' },
		});
		expect(res.status).toBe(200);
	});

	it.each([
		["in", "public, max-age=30"],
		["pre", "public, max-age=300"],
		["post", "public, max-age=86400"],
	])("caches a leaderboard in state %s for %s", async (state, expected) => {
		const data = structuredClone(masters);
		const event = data.events[0];
		if (!event) throw new Error("fixture has no event");
		event.status.type.state = state;
		stubEspn(() => Response.json(data));
		const res = await app.request("/v1/tournaments/401811941");
		expect(res.headers.get("cache-control")).toBe(expected);
	});

	it("caches this week's events for a minute", async () => {
		stubEspn(espn);
		const res = await app.request("/v1/tournaments");
		expect(res.headers.get("cache-control")).toBe("public, max-age=60");
	});

	it("caches a finished season for a day, including from the edge", async () => {
		vi.useFakeTimers({ now: new Date("2026-12-06T12:00Z") });
		const fetch = stubEspn(espn);
		const res = await app.request("/v1/tournaments?season=2025");
		expect(res.headers.get("cache-control")).toBe("public, max-age=86400");
		const init = fetch.mock.calls[0]?.[1] as RequestInit & {
			cf: { cacheTtlByStatus: Record<string, number> };
		};
		expect(init.cf.cacheTtlByStatus).toEqual({
			"200-299": 86400,
			"300-599": 0,
		});
	});

	it("caches a season still in play for a minute", async () => {
		vi.useFakeTimers({ now: new Date("2025-03-31T12:00Z") });
		const fetch = stubEspn((url) =>
			url.searchParams.has("dates")
				? Response.json(season2025)
				: Response.json(liveHoustonOpen()),
		);
		const res = await app.request("/v1/tournaments?season=2025");
		expect(res.headers.get("cache-control")).toBe("public, max-age=60");
		const init = fetch.mock.calls[0]?.[1] as RequestInit & {
			cf: { cacheTtlByStatus: Record<string, number> };
		};
		expect(init.cf.cacheTtlByStatus["200-299"]).toBe(60);
		const finalOnly = await app.request(
			"/v1/tournaments?season=2025&status=final",
		);
		expect(finalOnly.headers.get("cache-control")).toBe("public, max-age=60");
	});

	it("never caches errors", async () => {
		stubEspn(() => new Response("oops", { status: 503 }));
		const down = await app.request("/v1/tournaments");
		expect(down.headers.get("cache-control")).toBe("no-store");
		const missing = await app.request("/v1/tournaments/abc");
		expect(missing.headers.get("cache-control")).toBe("no-store");
		const bad = await app.request("/v1/tournaments?season=last");
		expect(bad.headers.get("cache-control")).toBe("no-store");
	});

	it("reports both ESPN fetches for a season in play", async () => {
		vi.useFakeTimers({ now: new Date("2025-03-31T12:00Z") });
		stubEspn((url) => {
			const body = url.searchParams.has("dates")
				? season2025
				: liveHoustonOpen();
			const status = url.searchParams.has("dates") ? "HIT" : "MISS";
			return new Response(JSON.stringify(body), {
				headers: { "cf-cache-status": status },
			});
		});
		const res = await app.request("/v1/tournaments?season=2025");
		expect(res.headers.get("x-upstream-cache")).toBe("HIT, MISS");
	});

	it("matches a weak ETag and keeps headers on the 304", async () => {
		stubEspn(
			() =>
				new Response(JSON.stringify(masters), {
					headers: { "cf-cache-status": "HIT" },
				}),
		);
		const first = await app.request("/v1/tournaments/401811941");
		const res = await app.request("/v1/tournaments/401811941", {
			headers: { "if-none-match": `W/${first.headers.get("etag")}` },
		});
		expect(res.status).toBe(304);
		expect(res.headers.get("x-upstream-cache")).toBe("HIT");
	});

	it("answers HEAD on /v1 and on the old paths", async () => {
		stubEspn(espn);
		const head = await app.request("/v1/tournaments/401811941", {
			method: "HEAD",
		});
		expect(head.status).toBe(200);
		expect(head.headers.get("cache-control")).toBe("public, max-age=86400");
		const old = await app.request("/tournaments", { method: "HEAD" });
		expect(old.status).toBe(308);
	});

	it("caches preflights for a day", async () => {
		const res = await app.request("/v1/tournaments", {
			method: "OPTIONS",
			headers: {
				origin: "https://example.com",
				"access-control-request-method": "GET",
				"access-control-request-headers": "if-none-match",
			},
		});
		expect(res.headers.get("access-control-max-age")).toBe("86400");
		expect(res.headers.get("access-control-allow-headers")).toContain(
			"if-none-match",
		);
	});

	it("serves the index at / and /v1", async () => {
		for (const path of ["/", "/v1"]) {
			const res = await app.request(path);
			expect(res.status).toBe(200);
			expect(res.headers.get("cache-control")).toBe("public, max-age=86400");
		}
	});

	it("reports ESPN's edge cache status", async () => {
		stubEspn(
			() =>
				new Response(JSON.stringify(masters), {
					headers: { "cf-cache-status": "HIT" },
				}),
		);
		const res = await app.request("/v1/tournaments/401811941");
		expect(res.headers.get("x-upstream-cache")).toBe("HIT");
	});
});
