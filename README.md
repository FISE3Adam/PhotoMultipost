
## Watch the Tutorial for docker-compose install:
[https://m.youtube.com/watch?v=A6CjAmJOWvA&t=5s](https://m.youtube.com/watch?v=A6CjAmJOWvA&t=5s)

## Warning
If you are upgrading from Postiz old version, please make sure you update your docker compose, you can read more here:
https://docs.postiz.com/installation/migration

### Configuration uses environment variables

The docker containers for Postiz are entirely configured with environment variables.

- **Option A** - environment variables in your `docker-compose.yml` file
- **Option B** - environment variables in a `postiz.env` file mounted in `/config` for the Postiz container only
- **Option C** - environment variables in a `.env` file next to your `docker-compose.yml` file (not recommended).

... or a mixture of the above options!

There is a [configuration reference](https://docs.postiz.com/configuration/reference) page with a list
of configuration settings.

### Start and stop

```
cp .env.example .env         # first time only, then fill it in
scripts/pf postiz            # start; checks and shows each step, with a time limit
scripts/pf postiz stop       # stop; all data is kept
scripts/pf postiz status | restart | logs [service]
scripts/pf postiz --doctor   # read-only diagnosis, changes nothing
scripts/pf postiz --help     # every option
```

- From PowerShell or cmd: `scripts\pf.cmd postiz …`, same options. Inside a
  `\\wsl.localhost\…` folder it runs the command in WSL; elsewhere it uses Node.js
  for Windows.
- To type `pf postiz` from anywhere in WSL: `ln -s "$PWD/scripts/pf" ~/.local/bin/pf`.
- `scripts/postiz.sh` and `scripts/start.sh` still work; they call the same program.

The app answers at the public address of `FRONTEND_URL` (through the Cloudflare
tunnel) and, on this computer only, at http://localhost:4007.

If Docker Desktop is closed it is opened once, then its engine is polled with a
6 second limit per attempt, 180 seconds in total (`--timeout`). Nothing is ever
restarted or shut down for you. The full log, secrets masked, is in
`.cache/logs/postiz-start.log`.

In WSL2, only the Linux `docker` command is used. While Docker Desktop is closed its
link is broken, and Windows' own `docker` answers instead, with a Windows address
(`desktop-linux`, `npipe://…`): it is ignored. The same address coming from
`DOCKER_HOST`, `DOCKER_CONTEXT` or `~/.docker/config.json` is set aside for that run
only; the script says where it comes from and how to remove it, and never rewrites
your Docker settings. If Docker Desktop runs but its WSL integration is off, the
script stops within seconds and names the box to tick.

| Exit code | Meaning |
|---|---|
| 0 | ready |
| 2 | invalid command or option |
| 10 | environment: missing tool or setting, disk full |
| 12 | port already in use (the program is named) |
| 20 | WSL or Docker |
| 30 | a container failed (its last log lines are shown) |
| 40 | time limit reached |
| 50 | containers run but the app does not answer |
| 130 | interrupted with Ctrl+C |

### Profiles

`docker-compose.yaml` only includes the files of `compose/`:

| Profile | Services | Memory at rest |
|---|---|---|
| core (always on) | Postiz, PostgreSQL, Redis, Temporal with its database and Elasticsearch, Cloudflare tunnel | about 2.2 GB |
| `timing` | best times to post | about 40 MB |
| `extras` | Spotlight (http://localhost:8969) | |
| `debug` | Temporal UI (:8080), Temporal command line, Adminer (:8081) | |

Set `COMPOSE_PROFILES` in `.env`, or use `--profile core|timing|full` for one start.
Services outside the chosen profiles are stopped, their data stays.

Elasticsearch stays in the core because Postiz searches Temporal workflows by
custom attributes. So does the tunnel: Postiz sets secure cookies, so signing in
only works through the public address.

Ports are published on `127.0.0.1` only. Memory limits, ports and log rotation are
settings in `.env` (see `.env.example`). Secrets reach the containers as files, so
`docker inspect` does not show them.

### Best times to post

With the `timing` profile, the composer shows how good the current hour is for the
selected channel, the next good slot, and a "Use this slot" button. A date you picked
yourself is only replaced after you confirm. "Details" opens the week as a heatmap,
by channel, content type and target audience.

Three layers, shown separately and never mixed up:

- **Community (historical)**: an index of every hour of the week, computed from five
  public studies (Iconosquare, Buffer, Sprout Social, Metricool, Hootsuite). A dated
  file with its sources, `timing-advisor/data/benchmarks/instagram-photo-community.json`.
  Nothing is read from Instagram for it, and it is never a number of people connected
  now. The studies cover all kinds of Instagram accounts: none publishes figures for
  photography alone. Other networks use general guidelines instead, named as such.
- **My account (real)**: your own posts, and when your followers are online if
  Instagram gives it (professional account, 100 followers). Hours without data are
  hatched, not guessed.
- **Calendar**: the time zones of your audiences, French public holidays (read as a
  Sunday) and holiday periods (August, 24 December to 1 January: halfway). This is a
  convention, not a measurement; it is shown apart, in points.

The combined estimate can be checked by hand from the tooltip:

```
score = (P x (community + calendar) + N x account) / (P + N)
```

`P` is `TIMING_PRIOR_POSTS` (15). `N` is the weight of your posts around that hour:
half as much every 60 days, less for neighbouring hours and other days. Because `N` is
counted per hour, it grows slowly: about fifty posts over a year weigh 15 % at most.
Lower `P` to let your account decide sooner. An average post of yours is given the
average value of the reference at the hours you post, so that both use one scale.
Confidence is low, medium or high from `N` and how much your results vary; the `±` is a
95 % interval on your account's part, and is absent below three posts.

To update the community index, no code and no restart:

```
node timing-advisor/scripts/benchmark.mjs check
node timing-advisor/scripts/benchmark.mjs import study.csv --source "Study 2027" --period 2027
node timing-advisor/scripts/benchmark.mjs --help     # CSV grid, JSON, or Meta export
```

`timing-advisor/` reads the statistics of your own channels through the official APIs
(Instagram, Facebook, Pinterest, TikTok, YouTube, Reddit; not Threads or Tumblr),
every 6 hours. It keeps dates and counters in its own SQLite volume, never text,
images or tokens. Its PostgreSQL role is read-only and limited to the columns it
needs; Postiz alone renews tokens. If a network fails, the last known data stays with
its date and the reason is shown. If the service is off, the banner is hidden and
Postiz works as before.

To turn it off: `ENABLE_TIMING_ADVISOR=false` in `.env`, then start again.

### Backup and restore

```
scripts/pf postiz backup                       # about a minute offline
scripts/pf postiz restore 2026-12-27_021152    # asks for confirmation
```

A backup is a folder in `backups/`: every volume (databases, media, queue, timing
history), `.env` and the Compose files, with checksums. It contains your accounts'
access tokens: keep it private. `restore` checks every file first and backs up the
current data before replacing it. A different `.env` is never overwritten, it is
written next to it as `.env.restored`.

### The local image

`postiz/` adds a few fixes to the official, pinned Postiz image. The source changes
are in `postiz/patches/`: `0001` smart close of the composer, `0002` best times to
post. It is built on the first start only: about five minutes and 4 GB of free
memory. Editing `.env` or the Compose files never rebuilds it.

- To update Postiz: change `POSTIZ_VERSION` in `postiz/Dockerfile` and the tag in
  `compose/core.yaml`. If a patch no longer applies, the build stops there.
- To remove a change: delete its patch, raise the suffix of the tag (`…-4`), start.
- To go back to an earlier version: `git checkout <commit>`, start. For a version
  that changed the database, restore the backup made before it.

### Tests

```
node --test scripts/test/pipeline.test.mjs     # start-up scenarios, with a fake docker
cd timing-advisor && npm ci && npm test
```
