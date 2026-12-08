const SCOREBOARD_URL =
	"https://site.api.espn.com/apis/site/v2/sports/golf/pga/scoreboard";
const LEADERBOARD_URL =
	"https://site.api.espn.com/apis/site/v2/sports/golf/leaderboard";
const LIVE_TTL_SECONDS = 60;
const LEADERBOARD_TTL_SECONDS = 30;
const SETTLED_TTL_SECONDS = 24 * 60 * 60;
const DAY_MS = 24 * 60 * 60 * 1000;
export const FIRST_SEASON = 2001;
const FETCH_TIMEOUT_MS = 8000;

export type TournamentStatus = "scheduled" | "in_progress" | "final";
export type CompetitorStatus = "active" | "finished" | "cut" | "wd" | "dq";

export interface Tournament {
	id: string;
	name: string;
	startDate: string;
	endDate: string;
	status: TournamentStatus;
}

export interface Competitor {
	name: string;
	position: string | null;
	score: string | null;
	scoreToPar: number | null;
	status: CompetitorStatus;
	thru: number | null;
}

export interface Leaderboard extends Tournament {
	major: boolean;
	competitors: Competitor[];
}

export interface Fetched<T> {
	data: T;
	upstreamCache: string | null;
}

export class EspnError extends Error {
	override name = "EspnError";
}

export class UnsupportedFormatError extends EspnError {
	override name = "UnsupportedFormatError";
}

type Json = Record<string, unknown>;

function obj(value: unknown, path: string): Json {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new EspnError(`Expected object at ${path}`);
	}
	return value as Json;
}

function arr(value: unknown, path: string): unknown[] {
	if (!Array.isArray(value)) throw new EspnError(`Expected array at ${path}`);
	return value;
}

function str(value: unknown, path: string): string {
	if (typeof value !== "string") {
		throw new EspnError(`Expected string at ${path}`);
	}
	return value;
}

function tournamentStatus(status: unknown, path: string): TournamentStatus {
	const state = str(obj(obj(status, path).type, `${path}.type`).state, path);
	if (state === "pre") return "scheduled";
	if (state === "in") return "in_progress";
	if (state === "post") return "final";
	throw new EspnError(`Unknown event state "${state}" at ${path}`);
}

const SHORT_DETAIL_STATUS: Record<string, CompetitorStatus> = {
	WD: "wd",
	DNS: "wd",
	DQ: "dq",
	CUT: "cut",
	MDF: "finished",
	F: "finished",
};

function competitorStatus(type: Json): CompetitorStatus {
	const shortDetail = String(type.shortDetail ?? "").toUpperCase();
	const known = SHORT_DETAIL_STATUS[shortDetail];
	if (known) return known;
	const code = String(type.name ?? "").toUpperCase();
	if (code.includes("WITHDR")) return "wd";
	if (code.includes("DISQUAL")) return "dq";
	if (code.includes("CUT")) return "cut";
	if (code.includes("FINISH")) return "finished";
	return "active";
}

function parseScoreToPar(score: string | null): number | null {
	if (score === null) return null;
	if (score === "E") return 0;
	const n = Number(score);
	return Number.isFinite(n) ? n : null;
}

function competitorName(c: Json, path: string): string {
	const entrant = c.athlete ?? c.team;
	return str(obj(entrant, `${path}.athlete`).displayName, `${path}.athlete`);
}

export function parseScoreboard(data: unknown): Tournament[] {
	const events = arr(obj(data, "scoreboard").events, "events");
	return events.map((raw, i) => {
		const path = `events[${i}]`;
		const event = obj(raw, path);
		return {
			id: str(event.id, `${path}.id`),
			name: str(event.name, `${path}.name`),
			startDate: str(event.date, `${path}.date`),
			endDate: str(event.endDate, `${path}.endDate`),
			status: tournamentStatus(event.status, `${path}.status`),
		};
	});
}

export function parseSeason(data: unknown, season: number): Tournament[] {
	const root = obj(data, "scoreboard");
	const league = obj(arr(root.leagues, "leagues")[0], "leagues[0]");
	const calendar = arr(league.calendar ?? [], "leagues[0].calendar");
	if (root.season === undefined && calendar.length === 0) return [];
	const year = obj(root.season, "season").year;
	if (year !== season) {
		throw new EspnError(`Asked for season ${season}, got ${String(year)}`);
	}
	return calendar.map((raw, i) => {
		const path = `calendar[${i}]`;
		const entry = obj(raw, path);
		const startDate = str(entry.startDate, `${path}.startDate`);
		const endDate = str(entry.endDate, `${path}.endDate`);
		return {
			id: str(entry.id, `${path}.id`),
			name: str(entry.label, `${path}.label`),
			startDate,
			endDate,
			status: statusFromDates(startDate, endDate, path),
		};
	});
}

function statusFromDates(
	startDate: string,
	endDate: string,
	path: string,
): TournamentStatus {
	const start = Date.parse(startDate);
	const end = Date.parse(endDate);
	if (Number.isNaN(start) || Number.isNaN(end)) {
		throw new EspnError(`Invalid dates at ${path}`);
	}
	const now = Date.now();
	if (now < start) return "scheduled";
	if (now < end + DAY_MS) return "in_progress";
	return "final";
}

function parseCompetitor(
	raw: unknown,
	path: string,
): Competitor & { sortOrder: number } {
	const c = obj(raw, path);
	const status = obj(c.status, `${path}.status`);
	const type = obj(status.type, `${path}.status.type`);
	const displayScore = c.score
		? obj(c.score, `${path}.score`).displayValue
		: null;
	const score =
		typeof displayScore === "string" && displayScore.trim() !== ""
			? displayScore
			: null;
	const position = status.position
		? (obj(status.position, `${path}.status.position`).displayName as unknown)
		: null;
	const competitorState = competitorStatus(type);
	const thru = typeof status.thru === "number" ? status.thru : null;

	return {
		sortOrder:
			typeof c.sortOrder === "number" ? c.sortOrder : Number.MAX_SAFE_INTEGER,
		name: competitorName(c, path),
		position:
			typeof position === "string" && position !== "-" ? position : null,
		score,
		scoreToPar: parseScoreToPar(score),
		status: competitorState,
		thru:
			competitorState === "active" || competitorState === "finished"
				? thru
				: null,
	};
}

export function parseLeaderboard(data: unknown): Leaderboard | null {
	const events = arr(obj(data, "leaderboard").events, "events");
	if (events.length === 0) return null;

	const event = obj(events[0], "events[0]");
	const competitions = event.competitions;
	const competition = Array.isArray(competitions) ? competitions[0] : null;
	if (
		typeof competition !== "object" ||
		competition === null ||
		Array.isArray(competition)
	) {
		throw new UnsupportedFormatError(
			`Event ${String(event.id)} has no stroke-play competition`,
		);
	}
	const rawCompetitors = (competition as Json).competitors ?? [];
	const competitors = arr(
		rawCompetitors,
		"events[0].competitions[0].competitors",
	)
		.map((c, i) => parseCompetitor(c, `competitors[${i}]`))
		.sort((a, b) => a.sortOrder - b.sortOrder)
		.map(({ sortOrder: _, ...c }) => c);
	const tournament = event.tournament
		? obj(event.tournament, "events[0].tournament")
		: {};

	return {
		id: str(event.id, "events[0].id"),
		name: str(event.name, "events[0].name"),
		startDate: str(event.date, "events[0].date"),
		endDate: str(event.endDate, "events[0].endDate"),
		status: tournamentStatus(event.status, "events[0].status"),
		major: tournament.major === true,
		competitors,
	};
}

async function fetchJson(
	url: string,
	cacheTtl = LIVE_TTL_SECONDS,
): Promise<Fetched<unknown>> {
	let response: Response;
	try {
		response = await fetch(url, {
			headers: { accept: "application/json" },
			signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
			cf: {
				cacheEverything: true,
				cacheTtlByStatus: { "200-299": cacheTtl, "300-599": 0 },
			},
		});
	} catch (error) {
		throw new EspnError(`ESPN request failed: ${(error as Error).message}`);
	}
	if (!response.ok) {
		throw new EspnError(`ESPN responded ${response.status}`);
	}
	const upstreamCache = response.headers.get("cf-cache-status");
	try {
		return { data: await response.json(), upstreamCache };
	} catch {
		throw new EspnError("ESPN returned invalid JSON");
	}
}

export async function getTournaments(): Promise<Fetched<Tournament[]>> {
	const { data, upstreamCache } = await fetchJson(SCOREBOARD_URL);
	return { data: parseScoreboard(data), upstreamCache };
}

export async function getSeason(
	season: number,
): Promise<Fetched<Tournament[]>> {
	if (season < FIRST_SEASON) return { data: [], upstreamCache: null };
	const settled = season < new Date().getUTCFullYear();
	const calendar = await fetchJson(
		`${SCOREBOARD_URL}?dates=${season}0101`,
		settled ? SETTLED_TTL_SECONDS : LIVE_TTL_SECONDS,
	);
	const tournaments = parseSeason(calendar.data, season);
	const first = tournaments[0];
	const last = tournaments.at(-1);
	const now = Date.now();
	const seasonIsCurrent =
		first !== undefined &&
		last !== undefined &&
		now >= Date.parse(first.startDate) - 7 * DAY_MS &&
		now <= Date.parse(last.endDate) + 7 * DAY_MS;
	if (!seasonIsCurrent) {
		return { data: tournaments, upstreamCache: calendar.upstreamCache };
	}
	const live = await getTournaments();
	const byId = new Map(live.data.map((t) => [t.id, t]));
	return {
		data: tournaments.map((t) => byId.get(t.id) ?? t),
		upstreamCache:
			[calendar.upstreamCache, live.upstreamCache]
				.filter((s) => s !== null)
				.join(", ") || null,
	};
}

export async function getLeaderboard(
	id: string,
): Promise<Fetched<Leaderboard | null>> {
	const url = `${LEADERBOARD_URL}?league=pga&event=${encodeURIComponent(id)}`;
	const { data, upstreamCache } = await fetchJson(url, LEADERBOARD_TTL_SECONDS);
	return { data: parseLeaderboard(data), upstreamCache };
}
