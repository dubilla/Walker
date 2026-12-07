# Walker

Live PGA Tour leaderboards as JSON. Walker reads ESPN's public golf feeds, reshapes them into a small, stable format, and serves them from Cloudflare Workers.

## Endpoints

### `GET /tournaments`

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
curl "https://walker.cherryroad.workers.dev/tournaments?season=2025&status=final"
```

Notes on season listings:

- Ids work with `GET /tournaments/:id`. Match play and team cups, such as the Ryder Cup, return `501` there.
- Listings follow ESPN's schedule, which can include exhibitions, placeholders and Q-School.
- This week's events carry their live status and dates. Other events take their status from their dates, and their dates come from ESPN's schedule, which can differ by a few hours from the event's own.
- Season data goes back to 2001. A few old events have broken data upstream; for example, the 2003 Honda Classic (`123`) shows every score as `"E"`.

### `GET /tournaments/:id`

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

Errors are JSON: `{ "error": "..." }`. An invalid `season` or `status` returns `400`. An unknown tournament returns `404`. Formats Walker can't represent as a leaderboard, such as the Presidents Cup's match play, return `501`. If ESPN is down or changes its format, Walker returns `502`.

Responses from ESPN are cached at the edge for 60 seconds.

## Running locally

Requires Node 24+.

```sh
npm install
npm run dev        # http://localhost:8788, logs to logs/dev.log
```

```sh
npm run typecheck
npm run lint       # Biome; npm run format to fix
npm test           # Vitest in the Workers runtime, against recorded fixtures
```

## Deploying

Pushes to `main` deploy via GitHub Actions. The repo needs `CLOUDFLARE_API_TOKEN` (from the "Edit Cloudflare Workers" token template) and `CLOUDFLARE_ACCOUNT_ID` secrets. To deploy by hand, run `npx wrangler login` and then `npm run deploy`.
