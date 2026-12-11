# Walker

Live PGA Tour leaderboards as JSON. Walker reads ESPN's public golf feeds, reshapes them into a small, stable format, and serves them from Cloudflare Workers.

## Endpoints

Base URL: `https://caddyapi.com`. The API lives under `/v1` and needs an API key (see [Authentication](#authentication)). `GET /` is an open health check. Responses are bare JSON. The unversioned paths from before (`/tournaments`, `/tournaments/:id`) redirect to `/v1` with a `308`.

### Authentication

Every `/v1` request needs the API key as a Bearer token:

```sh
curl -H "Authorization: Bearer $WALKER_API_KEY" https://caddyapi.com/v1/tournaments
```

A missing or wrong key returns `401`. Walker is for server-side clients only: keep the key out of browser code. Walker sends no CORS headers, so browsers can't call it directly.

### `GET /v1/tournaments`

This week's PGA Tour events.

```json
[
  {
    "id": "401850982",
    "name": "Hero World Challenge",
    "startDate": "2026-12-03T05:00Z",
    "endDate": "2026-12-06T05:00Z",
    "status": "final"
  }
]
```

`status` is `scheduled`, `in_progress` or `final`.

Query parameters, which can be combined:

- `season=YYYY` lists a whole PGA Tour season instead of this week, in schedule order. Seasons that span two years, such as 2022's (September 2021 to August 2022), go by the year they end. Seasons ESPN has no data for return `[]`.
- `status=scheduled|in_progress|final` keeps only events with that status.

```sh
curl -H "Authorization: Bearer $WALKER_API_KEY" \
  "https://caddyapi.com/v1/tournaments?season=2025&status=final"
```

Notes on season listings:

- Ids work with `GET /v1/tournaments/:id`. Match play and team cups, such as the Ryder Cup, return `501` there.
- Listings follow ESPN's schedule, which can include exhibitions, placeholders and Q-School.
- This week's events carry their live status and dates. Other events take their status from their dates, and their dates come from ESPN's schedule, which can differ by a few hours from the event's own.
- Season data goes back to 2001. A few old events have broken data upstream; for example, the 2003 Honda Classic (`123`) shows every score as `"E"`.

### `GET /v1/tournaments/:id`

One event's leaderboard, in leaderboard order. Ids are ESPN event ids, so past events work too. A scheduled event returns an empty `competitors` list until the field is posted. Team events, such as the Zurich Classic, list each team as one competitor named "A. Player / B. Player".

```json
{
  "id": "401811941",
  "name": "Masters Tournament",
  "startDate": "2026-04-09T04:00Z",
  "endDate": "2026-04-12T04:00Z",
  "status": "final",
  "major": true,
  "competitors": [
    {
      "name": "Rory McIlroy",
      "position": "1",
      "score": "-12",
      "scoreToPar": -12,
      "status": "finished",
      "thru": 18
    }
  ]
}
```

- `position` is the leaderboard position (`"1"`, `"T3"`). It is `null` for players who missed the cut, withdrew or were disqualified.
- `score` is the display score (`"-12"`, `"E"`, `"+3"`). `scoreToPar` is the same score as a number. Both are `null` when there is no score, such as for a player who did not start.
- `status` is `active`, `finished`, `cut`, `wd` or `dq`. `finished` means the player has completed their current round, so during an event it can mean done for the day. Players who did not start are reported as `wd`.
- `thru` is holes completed in the current round. It is `null` for players no longer in the field.

### Errors

Errors are JSON: `{ "error": "..." }`. A missing or wrong API key returns `401`. An invalid `season` or `status` returns `400`. An unknown tournament returns `404`. Formats Walker can't represent as a leaderboard, such as the Presidents Cup's match play, return `501`. If ESPN is down or changes its format, Walker returns `502`.

Error responses are never cached (`Cache-Control: no-store`).

## Using Walker from an app

**Caching.** Every successful response has an `ETag` and a `Cache-Control` max-age that depends on how fast the data changes:

| Response | `max-age` |
|---|---|
| Leaderboard, `in_progress` | 30 seconds |
| Leaderboard, `scheduled` | 5 minutes |
| Leaderboard, `final` | 1 day |
| This week's events, or a season still in play | 1 minute |
| A finished season | 1 day |

Clients can send the last `ETag` back as `If-None-Match` and get an empty `304 Not Modified` when nothing has changed. Walker refreshes leaderboards from ESPN at most every 30 seconds, so polling faster than that gets nothing new.

**Upstream.** Walker caches ESPN's responses at the edge: leaderboards for 30 seconds, listings for 60, and seasons from previous years for a day. ESPN errors are never cached. The `X-Upstream-Cache` header is a debugging aid that carries Cloudflare's cache status for each ESPN fetch behind the response (`HIT`, `MISS`, `EXPIRED`), comma-separated when there were two, as for a season in play. It is absent when Cloudflare reports nothing.

## Running locally

Requires Node 24+.

```sh
npm install
echo "API_KEY=$(openssl rand -hex 32)" > .dev.vars   # gitignored
npm run dev        # http://localhost:8788, logs to logs/dev.log
```

`wrangler dev` reads the key from `.dev.vars`. Tests set their own key in `vitest.config.ts`.

```sh
npm run typecheck
npm run lint       # Biome; npm run format to fix
npm test           # Vitest in the Workers runtime, against recorded fixtures
```

## Deploying

Pushes to `main` deploy via GitHub Actions. The repo needs `CLOUDFLARE_API_TOKEN` (from the "Edit Cloudflare Workers" token template) and `CLOUDFLARE_ACCOUNT_ID` secrets. To deploy by hand, run `npx wrangler login` and then `npm run deploy`.

The API key is a Worker secret. Set or rotate it with `npx wrangler secret put API_KEY`. Without it, every `/v1` request returns `500`.