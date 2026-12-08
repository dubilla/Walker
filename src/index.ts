import { type Context, Hono } from "hono";
import { cors } from "hono/cors";
import { etag, RETAINED_304_HEADERS } from "hono/etag";
import {
	EspnError,
	type Fetched,
	getLeaderboard,
	getSeason,
	getTournaments,
	type Tournament,
	type TournamentStatus,
	UnsupportedFormatError,
} from "./espn";

const UPSTREAM_CACHE_HEADER = "X-Upstream-Cache";
const MINUTE = 60;
const DAY = 24 * 60 * MINUTE;

const LEADERBOARD_MAX_AGE: Record<TournamentStatus, number> = {
	in_progress: 30,
	scheduled: 5 * MINUTE,
	final: DAY,
};

function listingMaxAge(tournaments: Tournament[], isSeason: boolean): number {
	const settled =
		isSeason &&
		tournaments.length > 0 &&
		tournaments.every((t) => t.status === "final");
	return settled ? DAY : MINUTE;
}

function respond<T>(c: Context, fetched: Fetched<T>, maxAge: number) {
	c.header("Cache-Control", `public, max-age=${maxAge}`);
	if (fetched.upstreamCache) {
		c.header(UPSTREAM_CACHE_HEADER, fetched.upstreamCache);
	}
	return c.json(fetched.data);
}

const STATUSES = Object.keys({
	scheduled: true,
	in_progress: true,
	final: true,
} satisfies Record<TournamentStatus, true>);

const v1 = new Hono();

v1.get("/tournaments", async (c) => {
	const season = c.req.query("season");
	const status = c.req.query("status");
	if (season !== undefined && !/^\d{4}$/.test(season)) {
		return c.json({ error: "season must be a four-digit year" }, 400);
	}
	if (status !== undefined && !STATUSES.includes(status)) {
		return c.json(
			{ error: `status must be one of ${STATUSES.join(", ")}` },
			400,
		);
	}
	const fetched =
		season === undefined
			? await getTournaments()
			: await getSeason(Number(season));
	const maxAge = listingMaxAge(fetched.data, season !== undefined);
	const data =
		status === undefined
			? fetched.data
			: fetched.data.filter((t) => t.status === status);
	return respond(c, { ...fetched, data }, maxAge);
});

v1.get("/tournaments/:id", async (c) => {
	const id = c.req.param("id");
	const fetched = /^\d+$/.test(id) ? await getLeaderboard(id) : null;
	if (!fetched?.data) {
		return c.json({ error: `Tournament ${id} not found` }, 404);
	}
	return respond(c, fetched, LEADERBOARD_MAX_AGE[fetched.data.status]);
});

const app = new Hono();

app.use(
	cors({
		origin: "*",
		allowMethods: ["GET", "HEAD", "OPTIONS"],
		exposeHeaders: ["ETag", UPSTREAM_CACHE_HEADER],
		maxAge: DAY,
	}),
);

app.use(async (c, next) => {
	await next();
	if (c.res.status >= 400) c.res.headers.set("Cache-Control", "no-store");
});

app.use(
	etag({
		retainedHeaders: [
			...RETAINED_304_HEADERS,
			"access-control-allow-origin",
			"access-control-expose-headers",
			UPSTREAM_CACHE_HEADER.toLowerCase(),
		],
	}),
);

function index(c: Context) {
	c.header("Cache-Control", `public, max-age=${DAY}`);
	return c.json({
		name: "Walker",
		description: "Live PGA Tour leaderboards as JSON",
		docs: "https://github.com/dubilla/Walker#endpoints",
		endpoints: [
			"/v1/tournaments",
			"/v1/tournaments?season=YYYY",
			"/v1/tournaments?status=scheduled|in_progress|final",
			"/v1/tournaments/:id",
		],
	});
}

v1.get("/", index);
app.get("/", index);
app.route("/v1", v1);

app.get("/tournaments/*", (c) => {
	const url = new URL(c.req.url);
	return c.redirect(`/v1${url.pathname}${url.search}`, 308);
});

app.notFound((c) => c.json({ error: "Not found" }, 404));

app.onError((error, c) => {
	console.error(error);
	if (error instanceof UnsupportedFormatError) {
		return c.json({ error: "Tournament format not supported" }, 501);
	}
	if (error instanceof EspnError) {
		return c.json({ error: "Upstream data source unavailable" }, 502);
	}
	return c.json({ error: "Internal error" }, 500);
});

export default app;
