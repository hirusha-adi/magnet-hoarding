# Magnet

A small, key-only library for magnet URLs. The app stores links, notes, images and comments in SQLite. **Open magnet** hands a link to the visitor’s torrent client. The server never downloads torrent content.

## Access

| Capability | Member key | Admin key |
| --- | --- | --- |
| Search titles, descriptions, URLs and tags, view images, open and copy links | Yes | Yes |
| Browse tag counts and filter the library by tag | Yes | Yes |
| Post comments | Yes | Yes |
| Add, edit and delete magnets, their images and their tags | No | Yes |
| Delete comments and manage member keys and agent tokens | No | Yes |

Set `ADMIN_KEY` in `.env` to choose the administrator key. Sign in with it, then open **Admin panel → Create key**. The optional display name appears on comments. Copy the new key before closing the dialog. Anyone with the key can sign in, so share it privately.

Keys are case-sensitive, preserve whitespace and can be any nonempty, unique text. There are no length minimums or character rules. SQLite stores scrypt digests of keys. Sessions last 30 days. Revoking a member key immediately invalidates its sessions and keeps previous comments. To rotate the admin key, edit `.env` and recreate the container with `docker compose up -d`. This signs out the old administrator sessions.

## Adding magnets through an agent

1. Sign in as admin and open **Admin panel → Agent tokens → Create token**. Give each agent its own name. Copy the token before closing the dialog. Only its digest is stored.
2. Set `MAGNET_BASE_URL` to `https://magnets.plzhack.me` (or `http://127.0.0.1:3984` locally) and `MAGNET_AGENT_TOKEN` to the new token in the **agent's environment**. Keep secrets out of chat, shell history and Git. The server needs no new environment variables.
3. Install the [magnet-add skill](skills/magnet-add/SKILL.md) on the agent host with Node.js 24 or newer. For Codex, run the following from the repository root and start a new session.

   ```sh
   skill_dir="${CODEX_HOME:-$HOME/.codex}/skills"
   mkdir -p "$skill_dir"
   cp -R skills/magnet-add "$skill_dir/"
   ```

Ask the agent to “Use $magnet-add to save this link with the tags Linux and ISO” and include the magnet URL. The helper also works directly from this repository with the same environment settings. Pass one JSON object on standard input, replacing the example URI with your own.

```sh
node skills/magnet-add/scripts/add-magnet.mjs <<'JSON'
{"uri":"magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=Example","title":"Example","tags":["Linux","ISO"]}
JSON
```

The helper returns a link to the entry. Agent tokens can only submit magnets. They cannot sign in, list entries, edit, delete, comment or manage keys. **Revoke** stops access immediately and keeps existing submissions. Changing `ADMIN_KEY` revokes all agent tokens on restart.

### HTTP API

Send `POST /api/agent/magnets` with `Authorization: Bearer <agent-token>` and `Content-Type: application/json`. No session cookie or browser header is needed. Submit one JSON object per request.

| Field | Accepted value |
| --- | --- |
| `uri` | Required magnet URL with a nonempty `xt` parameter, up to 32,768 characters |
| `title` | Up to 250 characters. Omit to use the decoded `dn` parameter if present |
| `description` | Optional text, up to 10,000 characters |
| `tags` | Optional array of up to 32 distinct tag names, each up to 64 characters |

The API returns **201** with `{"id":42,"created":true}` for a new entry. Sending the same URL after trimming surrounding whitespace returns **200** with `{"id":42,"created":false}` and preserves all metadata. Parameter order and encoding matter. Use the exact same URL for retries. Open `/#magnet/42` when signed in to view the entry or attach images as an admin.

Invalid data returns **400**, a missing or revoked token returns **401**, and other content types return **415**. On **429**, wait for the number of seconds in `Retry-After`.

## Tags

In **Add magnet** or **Edit magnet**, type a tag and press Enter or comma. The plus button also adds a tag. Saving the magnet also adds any tag still in the field. Use the × on a tag to remove it from that magnet. A magnet can have up to 32 tags of 64 characters each.

**Tags** lists every tag in use, ordered by magnet count from highest to lowest, with ties sorted alphabetically. A magnet counts once per tag, even if you enter the same tag with different capitalization. Removing the last magnet associated with a tag removes it from the directory.

Select a tag in the directory, on a magnet or in the **All tags** menu to filter the library. You can search and sort within the results. The selected tag stays in the URL when you open and close a magnet.

## Rate limits

Limits apply automatically. Each allowance starts full and refills evenly over the period shown. For example, a member can post six comments in a burst, then earns one more every ten seconds while the hourly allowance lasts. Requests must fit every applicable limit.

| Scope | Action | Default allowance | .env setting |
| --- | --- | --- | --- |
| IP | All requests except the health check | 600 per minute | `RATE_LIMIT_REQUESTS` |
| IP | Sign-in attempts, including successes | 12 per minute | `RATE_LIMIT_LOGIN` |
| IP | Failed sign-ins | 30 per 15 minutes | `RATE_LIMIT_FAILURES` |
| Key | Search, tags, magnet details and key lists | 120 per minute | `RATE_LIMIT_READS` |
| Key | Images and thumbnails | 300 per minute | `RATE_LIMIT_IMAGES` |
| Key | Comment submissions | 6 per minute | `RATE_LIMIT_COMMENTS` |
| Key | Comment submissions over time | 30 per hour | `RATE_LIMIT_COMMENTS_HOURLY` |
| Admin key | Magnet changes, comment deletion and key or token changes | 40 per minute | `RATE_LIMIT_ADMIN` |
| Agent token | Magnet submissions, including duplicates | 40 per minute | `RATE_LIMIT_ADMIN` |
| Admin key | Member key and agent token creation combined | 12 per minute | `RATE_LIMIT_KEYS` |

IP limits apply to one IPv4 address or IPv6 /64 network. With an HTTPS `APP_ORIGIN`, the app expects [one proxy hop](https://expressjs.com/en/guide/behind-proxies/) and uses [Caddy’s forwarded client address](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#defaults). Keep the app port private and only allow trusted containers on the shared network. Direct local HTTP ignores forwarded addresses.

All sessions of a key share its allowances. Invalid submissions count toward their action limits. To bound peak resource use, the process also handles at most four simultaneous key checks or creations and two simultaneous magnet saves. A blocked request returns [HTTP 429](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/429) with `Retry-After` in seconds. Sign-in and comment forms keep the text and show a countdown.

To tune a limit, set a positive integer in `.env` and run `docker compose up -d`. Counters live in memory for this single-container deployment. They reset on restart and are separate for each replica.

## Local use

Use Node.js 24 or newer. In a fresh checkout, copy `.env.example` to `.env`, set `ADMIN_KEY` and keep the other settings commented out.

```sh
npm ci
npm run build
npm start
```

Open [127.0.0.1:3984](http://127.0.0.1:3984). For development with hot reload, use `npm run dev` to serve both the frontend and the API on the URL printed by Vite. Run `npm test` for the HTTP and SQLite integration tests, which use temporary databases.

## Deploy at magnets.plzhack.me

1. Put the project in `/srv/hirusha-magnets/` on the Docker host. Copy `.env.example` to `.env`, set a unique `ADMIN_KEY` and run `chmod 600 .env`. Keep the key out of Git.
2. Confirm that the shared external network `intranet_1` exists and that Caddy is connected. The Compose defaults suit the rootless Docker host. On rootful Docker, set `APP_USER` in `.env` to the numeric UID and GID of the owner of `./database`, for example `1000:1000`.
3. From the project directory, run the following as the Docker user.

   ```sh
   docker compose up -d --build --wait
   docker compose ps
   ```

4. Point the hostname at the Caddy host. Add the [site block](Caddyfile.example) to the existing `/etc/caddy/Caddyfile`.

   ```caddyfile
   magnets.plzhack.me {
       reverse_proxy hirusha-magnets:3000
   }
   ```

5. Validate the configuration, reload Caddy and check the endpoint.

   ```sh
   docker exec caddy caddy validate --config /etc/caddy/Caddyfile &&
     docker exec caddy caddy reload --config /etc/caddy/Caddyfile
   curl --fail https://magnets.plzhack.me/healthz
   ```

Caddy terminates HTTPS. The app exposes port 3000 only to the Docker network. Compose sets `APP_ORIGIN=https://magnets.plzhack.me` for origin checks and secure cookies. If the hostname changes, update both Caddy and `APP_ORIGIN`.

## Data and images

The app creates `./database/magnets.sqlite` on first run. Compose mounts the whole directory at `/database`, including SQLite’s WAL and shared-memory files. For a consistent offline backup, stop the service, copy the entire directory, then start the service. Keep `.env` separately protected.

In **Add magnet** or **Edit magnet**, choose files, drag them in or paste from the clipboard. Use the pencil on an image to replace it in place. Each magnet can hold up to 10 JPEG, PNG, WebP or GIF files, each up to 8 MiB and 40 megapixels. The app saves WebP stills with a maximum long edge of 4096 pixels and creates smaller previews for browsing. Animated uploads use their first frame.
