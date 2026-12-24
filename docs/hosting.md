# Hosting

The site is static files on Cloudflare Workers Static Assets. There is no server code. Limits below were read from Cloudflare's documentation on 2026-12-24.

| Free plan limit           | Allowed         | This site                |
| ------------------------- | --------------- | ------------------------ |
| Requests for static files | Unlimited       | About 14 files per visit |
| Files per version         | 20,000          | 13                       |
| Largest file              | 25 MiB          | About 3 MiB              |
| Build time                | 3,000 min/month | One build per push       |

## Files

- [`wrangler.jsonc`](../wrangler.jsonc): site name, build folder, and preview addresses turned off.
- [`apps/web/public/_headers`](../apps/web/public/_headers): caching and security headers. The security policy only allows files from the site itself, so a new outside font, image, script or data source must be added there or browsers will block it.

## First setup

1. Sign in to the Cloudflare account that owns the `jeyep.workers.dev` subdomain. The free plan is enough.
2. Open **Workers & Pages** and check that no Worker there is already named `naga-traffic-sandbox`, because deploying would replace it.
3. Create a Worker by importing a GitHub repository. When GitHub asks, give Cloudflare access to **only** this repository. It can stay private.
4. Use these settings:

   | Setting                            | Value                         |
   | ---------------------------------- | ----------------------------- |
   | Worker name                        | `naga-traffic-sandbox`        |
   | Production branch                  | `master`                      |
   | Build command                      | `pnpm build`                  |
   | Deploy command                     | `npx wrangler@4.177.0 deploy` |
   | Root directory                     | leave empty                   |
   | Builds for non-production branches | off                           |

5. Deploy. **This makes the site public** at `https://naga-traffic-sandbox.jeyep.workers.dev`.

## Afterwards

- Every push to `master` publishes a new version. Cloudflare does not wait for the GitHub checks, so merge only after they pass on the branch.
- To undo a bad version, roll back to an earlier one under the Worker's **Deployments**.

## Test locally

These need no account and upload nothing:

```powershell
pnpm build
npx wrangler@4.177.0 deploy --dry-run
npx wrangler@4.177.0 dev --port 4185
```
