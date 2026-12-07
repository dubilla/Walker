import { Hono } from "hono";
import {
	EspnError,
	getLeaderboard,
	getSeason,
	getTournaments,
	type TournamentStatus,
	UnsupportedFormatError,
} from "./espn";

const app = new Hono();

app.get("/", (c) =>
	c.json({
		name: "Walker",
		description: "Live PGA Tour leaderboards as JSON",
		endpoints: [
			"/tournaments",
			"/tournaments?season=YYYY",
			"/tournaments?status=scheduled|in_progress|final",
			"/tournaments/:id",
		],
	}),
);

const STATUSES = Object.keys({
	scheduled: true,
	in_progress: true,
	final: true,
} satisfies Record<TournamentStatus, true>);

app.get("/tournaments", async (c) => {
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
	const tournaments =
		season === undefined
			? await getTournaments()
			: await getSeason(Number(season));
	return c.json(
		status === undefined
			? tournaments
			: tournaments.filter((t) => t.status === status),
	);
});

app.get("/tournaments/:id", async (c) => {
	const id = c.req.param("id");
	const leaderboard = /^\d+$/.test(id) ? await getLeaderboard(id) : null;
	if (!leaderboard) {
		return c.json({ error: `Tournament ${id} not found` }, 404);
	}
	return c.json(leaderboard);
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
