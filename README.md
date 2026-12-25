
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

Fill in `.env`, then:
```
scripts/postiz.sh            # start; prints the address once everything is ready
scripts/postiz.sh stop       # stop; all data is kept
scripts/postiz.sh restart | status | logs
```

The app answers at the public address of `FRONTEND_URL` (through the Cloudflare
tunnel) and, on this computer only, at http://localhost:4007.

### The local image

`postiz/` adds a few fixes to the official, pinned Postiz image (`postiz/patches/`
holds the source changes). It is built on the first start only: about five minutes
and 4 GB of free memory. Editing `.env` or `docker-compose.yaml` never rebuilds it.

To update Postiz, change `POSTIZ_VERSION` in `postiz/Dockerfile` and the tag in
`docker-compose.yaml`. If a patch no longer applies, the build stops there.
