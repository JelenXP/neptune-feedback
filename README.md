# NepTune Feedback

Bug reports and feature suggestions for [NepTune](https://github.com/justshivv/Opentune), in place of the Discord forum channels. People post bugs and ideas, vote on them and comment; contributors set the status, link pull requests and say which version brings the fix.

It runs on the Cloudflare Workers free plan: one Worker with static assets, D1 for data and R2 for screenshots and logs. Plain HTML, CSS and JavaScript modules, no framework and no build step, styled after the NepTune website.

## What it does

- Bug reports and suggestions, each with its own form. A bug report asks for steps, the platforms it happens on (with questions for each) and optional screenshots, a recording and the app log.
- Up and down votes, comments with Markdown and images, following a post, a bell and web push notifications.
- Statuses drawn as the player's seek bar, with notes, the version that fixes a bug, duplicates and linked pull requests.
- Sign-in with Discord or GitHub. Posts without an account are unlisted: only people with the link and the team see them.
- Roles: developers can do everything, contributors run the posts, users post, vote and comment. Signing in with GitHub gives contributors of the app's repository their role.
- Hard limits that keep storage, uploads and reads inside the free plan.

## Run it locally

```sh
npm install
npx wrangler d1 execute neptune-feedback --local --file schema.sql
echo DEV_LOGIN=1 > .dev.vars
npm run dev
```

`DEV_LOGIN=1` adds test sign-ins (user, contributor, developer) on localhost only.

Tests use Node's built-in runner and `node:sqlite`, so they need no Cloudflare account:

```sh
npm test
```

## Deploy your own

1. Create the database and the bucket, put their names and ID in `wrangler.jsonc`, then load the schema and any files in `migrations/`:
   ```sh
   npx wrangler d1 create neptune-feedback
   npx wrangler r2 bucket create neptune-feedback-files
   npx wrangler d1 execute neptune-feedback --remote --file schema.sql
   ```
2. Set `SITE_URL` and the other values in `wrangler.jsonc`, then `npm run deploy`.
3. Generate keys for push notifications with `npm run vapid`. The public key goes in `wrangler.jsonc`, the private one is a secret.
4. Add the secrets with `npx wrangler secret put <NAME>`:

| Secret | What it is |
| --- | --- |
| `VAPID_PRIVATE_KEY` | Private key for push notifications |
| `IP_SALT` | Any long random string; IP addresses are only stored hashed with it |
| `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET` | Discord OAuth app, redirect `<SITE_URL>/api/auth/callback/discord` |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | GitHub OAuth app, callback `<SITE_URL>/api/auth/callback/github` |
| `BOOTSTRAP_DEVELOPERS` | Accounts that are always developers, as `discord:<id>` or `github:<id>`, comma separated. `discord:<id>=contributor` gives a developer's rights but shows the person as a contributor |
| `TURNSTILE_SECRET` | Optional: Cloudflare Turnstile against bots, with `TURNSTILE_SITE_KEY` in `wrangler.jsonc` |

Developers change categories, statuses, platforms and form fields from the Inbox, without a deploy.

## Credits

The look, the logo, the cover wall and the liquid glass header come from the NepTune website. The font is [Outfit](https://fonts.google.com/specimen/Outfit), under the SIL Open Font License.

## License

[GPL-3.0](LICENSE), the same as NepTune.
