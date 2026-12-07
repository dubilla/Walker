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

describe("GET /tournaments", () => {
	it("lists this week's events", async () => {
		stubEspn(espn);
		const res = await app.request("/tournaments");
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual([
			expect.objectContaining({ id: "401850982", status: "final" }),
		]);
	});

	it("filters this week's events by status", async () => {
		stubEspn(espn);
		const final = await app.request("/tournaments?status=final");
		expect(await final.json()).toHaveLength(1);
		const live = await app.request("/tournaments?status=in_progress");
		expect(await live.json()).toEqual([]);
	});

	it("lists a past season with ids that open with /tournaments/:id", async () => {
		const fetch = stubEspn(espn);
		const res = await app.request("/tournaments?season=2025");
		expect(res.status).toBe(200);
		const season = (await res.json()) as { id: string; name: string }[];
		expect(season).toHaveLength(49);
		const masters2025 = season.find((t) => t.name === "Masters Tournament");
		expect(masters2025?.id).toBe("401703504");

		await app.request(`/tournaments/${masters2025?.id}`);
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
			"/tournaments?season=2025&status=in_progress",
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
		const res = await app.request("/tournaments?season=2025");
		expect(res.status).toBe(200);
		expect(await res.json()).toHaveLength(49);
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it("returns an empty list for a season ESPN doesn't have", async () => {
		const fetch = stubEspn(espn);
		const future = await app.request("/tournaments?season=2099");
		expect(future.status).toBe(200);
		expect(await future.json()).toEqual([]);
		const early = await app.request("/tournaments?season=0001");
		expect(early.status).toBe(200);
		expect(await early.json()).toEqual([]);
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it("returns 502 when the season calendar fails", async () => {
		stubEspn(() => new Response("oops", { status: 503 }));
		const res = await app.request("/tournaments?season=2025");
		expect(res.status).toBe(502);
	});

	it("rejects an invalid season or status without calling ESPN", async () => {
		const fetch = stubEspn(espn);
		const badSeason = await app.request("/tournaments?season=last");
		expect(badSeason.status).toBe(400);
		expect(await badSeason.json()).toEqual({
			error: "season must be a four-digit year",
		});
		const badStatus = await app.request("/tournaments?status=done");
		expect(badStatus.status).toBe(400);
		expect(await badStatus.json()).toEqual({
			error: "status must be one of scheduled, in_progress, final",
		});
		for (const query of ["season=", "status="]) {
			expect((await app.request(`/tournaments?${query}`)).status).toBe(400);
		}
		expect(fetch).not.toHaveBeenCalled();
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
