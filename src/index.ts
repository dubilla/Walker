import { Hono } from "hono";
import {
	EspnError,
	getLeaderboard,
	getTournaments,
	UnsupportedFormatError,
} from "./espn";

const app = new Hono();

app.get("/", (c) =>
	c.json({
		name: "Walker",
		description: "Live PGA Tour leaderboards as JSON",
		endpoints: ["/tournaments", "/tournaments/:id"],
	}),
);

app.get("/tournaments", async (c) => {
	return c.json(await getTournaments());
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
