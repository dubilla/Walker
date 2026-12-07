import { afterEach, describe, expect, it, vi } from "vitest";
import {
	EspnError,
	parseLeaderboard,
	parseScoreboard,
	parseSeason,
	UnsupportedFormatError,
} from "../src/espn";
import hero from "./fixtures/leaderboard-hero-2026.json";
import masters from "./fixtures/leaderboard-masters-2026.json";
import sentry from "./fixtures/leaderboard-sentry-2027-scheduled.json";
import zurich from "./fixtures/leaderboard-zurich-2026.json";
import scoreboard from "./fixtures/scoreboard.json";
import season2025 from "./fixtures/season-2025.json";

type Fixture = typeof hero;

function liveHero(): Fixture {
	const data = structuredClone(hero) as Fixture;
	const event = data.events[0];
	if (!event) throw new Error("fixture has no event");
	event.status.type.state = "in";
	const leader = event.competitions[0]?.competitors.find(
		(c) => c.sortOrder === 1,
	);
	if (!leader) throw new Error("fixture has no leader");
	Object.assign(leader.status, { thru: 9 });
	Object.assign(leader.status.type, {
		name: "STATUS_IN_PROGRESS",
		shortDetail: "9",
	});
	return data;
}

describe("parseScoreboard", () => {
	it("lists the current week's events", () => {
		expect(parseScoreboard(scoreboard)).toEqual([
			{
				id: "401850982",
				name: "Hero World Challenge",
				startDate: "2026-12-03T05:00Z",
				endDate: "2026-12-06T05:00Z",
				status: "final",
			},
		]);
	});

	it("rejects an unexpected shape", () => {
		expect(() => parseScoreboard({ events: "nope" })).toThrow(EspnError);
		expect(() => parseScoreboard(null)).toThrow(EspnError);
	});
});

describe("parseLeaderboard", () => {
	it("returns null for an unknown event", () => {
		expect(parseLeaderboard({ events: [] })).toBeNull();
	});

	it("sorts competitors by ESPN's sort order and flags majors", () => {
		const board = parseLeaderboard(masters);
		expect(board).toMatchObject({
			id: "401811941",
			name: "Masters Tournament",
			status: "final",
			major: true,
		});
		expect(board?.competitors).toHaveLength(91);
		expect(board?.competitors[0]).toEqual({
			name: "Rory McIlroy",
			position: "1",
			score: "-12",
			scoreToPar: -12,
			status: "finished",
			thru: 18,
		});
	});

	it("puts missed-cut players last with no position", () => {
		const competitors = parseLeaderboard(masters)?.competitors ?? [];
		const cut = competitors.filter((c) => c.status === "cut");
		expect(cut).toHaveLength(37);
		expect(competitors.slice(-37)).toEqual(cut);
		for (const c of cut) {
			expect(c.position).toBeNull();
			expect(c.thru).toBeNull();
		}
	});

	it("handles a no-cut event", () => {
		const board = parseLeaderboard(hero);
		expect(board?.major).toBe(false);
		expect(board?.competitors).toHaveLength(20);
		expect(
			board?.competitors.filter((c) => c.status === "finished"),
		).toHaveLength(19);
	});

	it("reads ESPN's CUT-coded withdrawals as withdrawals", () => {
		const withdrawn = parseLeaderboard(hero)?.competitors.at(-1);
		expect(withdrawn).toMatchObject({
			status: "wd",
			position: null,
			thru: null,
		});
	});

	it("reports an event in progress", () => {
		const board = parseLeaderboard(liveHero());
		expect(board?.status).toBe("in_progress");
		expect(board?.competitors[0]).toMatchObject({ status: "active", thru: 9 });
	});

	it("normalizes withdrawals and disqualifications", () => {
		const data = structuredClone(hero) as Fixture;
		const [first, second] = data.events[0]?.competitions[0]?.competitors ?? [];
		if (!first || !second) throw new Error("fixture too small");
		Object.assign(first.status.type, {
			name: "STATUS_WITHDRAWN",
			shortDetail: "WD",
		});
		Object.assign(second.status.type, {
			name: "STATUS_DISQUALIFIED",
			shortDetail: "DQ",
		});
		const statuses = parseLeaderboard(data)?.competitors.map((c) => c.status);
		expect(statuses).toContain("wd");
		expect(statuses).toContain("dq");
	});

	it("returns an empty field for a scheduled event", () => {
		expect(parseLeaderboard(sentry)).toMatchObject({
			name: "The Sentry",
			status: "scheduled",
			competitors: [],
		});
	});

	it("names teams in team events", () => {
		expect(parseLeaderboard(zurich)?.competitors[0]).toMatchObject({
			name: "M. Fitzpatrick / A. Fitzpatrick",
			position: "1",
			score: "-31",
		});
	});

	it("reads did-not-start as a withdrawal and made-cut-did-not-finish as finished", () => {
		const data = structuredClone(hero) as Fixture;
		const [first, second] = data.events[0]?.competitions[0]?.competitors ?? [];
		if (!first || !second) throw new Error("fixture too small");
		Object.assign(first.status.type, {
			name: "STATUS_CUT",
			shortDetail: "DNS",
		});
		first.score.displayValue = "";
		Object.assign(second.status.type, {
			name: "STATUS_CUT",
			shortDetail: "MDF",
		});
		const competitors = parseLeaderboard(data)?.competitors ?? [];
		const byName = (name: string) => competitors.find((c) => c.name === name);
		expect(byName(first.athlete.displayName)).toMatchObject({
			status: "wd",
			score: null,
			scoreToPar: null,
		});
		expect(byName(second.athlete.displayName)?.status).toBe("finished");
	});

	it("flags formats it cannot represent", () => {
		const matchPlay = { events: [{ id: "1", competitions: [[{ id: "m1" }]] }] };
		expect(() => parseLeaderboard(matchPlay)).toThrow(UnsupportedFormatError);
		expect(() => parseLeaderboard({ events: [{ id: "1" }] })).toThrow(
			UnsupportedFormatError,
		);
	});

	it("rejects an unexpected shape", () => {
		expect(() =>
			parseLeaderboard({
				events: [{ id: "1", competitions: [{ competitors: "nope" }] }],
			}),
		).toThrow(EspnError);
	});
});

describe("parseSeason", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("lists the season's calendar", () => {
		vi.useFakeTimers({ now: new Date("2026-12-06T00:00Z") });
		const season = parseSeason(season2025, 2025);
		expect(season).toHaveLength(49);
		expect(season[0]).toEqual({
			id: "401703489",
			name: "The Sentry",
			startDate: "2025-01-02T08:00Z",
			endDate: "2025-01-05T08:00Z",
			status: "final",
		});
		expect(season.every((t) => t.status === "final")).toBe(true);
	});

	it("derives status from the event dates", () => {
		const houstonOpen = (now: string) => {
			vi.useFakeTimers({ now: new Date(now) });
			return parseSeason(season2025, 2025).find((t) => t.id === "401703502")
				?.status;
		};
		expect(houstonOpen("2025-03-26T12:00Z")).toBe("scheduled");
		expect(houstonOpen("2025-03-28T12:00Z")).toBe("in_progress");
		expect(houstonOpen("2025-03-31T03:00Z")).toBe("in_progress");
		expect(houstonOpen("2025-03-31T08:00Z")).toBe("final");
	});

	it("returns nothing for a season ESPN has no data for", () => {
		expect(
			parseSeason({ leagues: [{ calendar: [] }], events: [] }, 2000),
		).toEqual([]);
		expect(parseSeason({ leagues: [{}], events: [] }, 2000)).toEqual([]);
	});

	it("rejects a response for a different season", () => {
		expect(() => parseSeason(season2025, 2024)).toThrow(EspnError);
		const stringYear = { ...season2025, season: { year: "2025" } };
		expect(() => parseSeason(stringYear, 2025)).toThrow(EspnError);
	});

	it("rejects an unexpected shape", () => {
		expect(() =>
			parseSeason({ season: { year: 2025 }, leagues: [] }, 2025),
		).toThrow(EspnError);
		expect(() =>
			parseSeason(
				{
					season: { year: 2025 },
					leagues: [
						{
							calendar: [
								{ id: "1", label: "X", startDate: "soon", endDate: "later" },
							],
						},
					],
				},
				2025,
			),
		).toThrow(EspnError);
	});
});
