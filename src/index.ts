import { type Context, Hono } from "hono";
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

async function digest(value: string): Promise<ArrayBuffer> {
	return crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
}

async function keyMatches(given: string, expected: string): Promise<boolean> {
	const [a, b] = await Promise.all([digest(given), digest(expected)]);
	return crypto.subtle.timingSafeEqual(a, b);
}

const BEARER = /^Bearer +(\S+) *$/i;

const v1 = new Hono<{ Bindings: Env }>();

v1.use(async (c, next) => {
	const expected = c.env?.API_KEY;
	if (!expected) {
		console.error("API_KEY is not configured");
		return c.json({ error: "Internal error" }, 500);
	}
	const given = c.req.header("Authorization")?.match(BEARER)?.[1];
	if (!given) {
		return c.json({ error: "Missing API key" }, 401);
	}
	if (!(await keyMatches(given, expected))) {
		return c.json({ error: "Invalid API key" }, 401);
	}
	await next();
});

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

const app = new Hono<{ Bindings: Env }>();

app.use(async (c, next) => {
	const url = new URL(c.req.url);
	if (url.pathname === "/" || !url.pathname.endsWith("/")) return next();
	const path = url.pathname.replace(/\/+$/, "") || "/";
	return c.redirect(`${path}${url.search}`, 308);
});

app.use(async (c, next) => {
	await next();
	if (c.res.status >= 400) c.res.headers.set("Cache-Control", "no-store");
});

app.use(
	etag({
		retainedHeaders: [
			...RETAINED_304_HEADERS,
			UPSTREAM_CACHE_HEADER.toLowerCase(),
		],
	}),
);

app.get("/", (c) => {
	c.header("Cache-Control", "no-store");
	return c.json({ name: "Walker", status: "ok" });
});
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
