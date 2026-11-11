# Amplify Hosting compute negotiation (no extra CDN)

Static Amplify hosting cannot pick a response body from `Accept`. This directory adds a
small, dependency-free Node server that runs as an **Amplify Hosting compute resource**
next to the unchanged static files, using the
[deployment specification](https://docs.aws.amazon.com/amplify/latest/userguide/ssr-deployment-specification.html).

`scripts/build-amplify-hosting.mjs` (run by `amplify.yml`) packages the committed `dist/`
into `.amplify-hosting/`:

- `static/`: the full `dist/` output, served as before.
- `compute/default/`: `server.mjs` and `handler.mjs`, the built HTML pages plus `index.md`,
  and `headers.json` (the `'**'` security headers from `customHttp.yml`).
- `deploy-manifest.json`: `/` → compute; `/*` → static, with compute as the fallback
  when static returns a 404.

Behavior:

- `GET`/`HEAD /` with `Accept` preferring `text/markdown` returns `index.md` as
  `text/markdown; charset=utf-8`. Any other `Accept` (including browsers and `*/*`)
  returns the HTML homepage. Both responses send `Vary: Accept` and
  `Cache-Control: private, no-cache` so the shared CDN never mixes them up.
- Unknown paths keep a 404 status. They return a Markdown body linking to `llms.txt`
  and the sitemap only when Markdown is preferred, and `404.html` otherwise.
- If the static primitive doesn't resolve directory indexes, compute serves
  `/path/` → `path/index.html` and redirects `/path` → `/path/`.

## One-time AWS setup (requires account access)

1. Test on a **non-production branch first**: Amplify applies `amplify.yml` to every
   branch, and the `.amplify-hosting` artifact only works on the compute platform.
2. Switch the app platform:
   `aws amplify update-app --app-id <APP_ID> --platform WEB_COMPUTE`.
   Keep the domain, branch and WAF settings as they are.
3. In _Hosting → Rewrites and redirects_, remove any catch-all 404 rewrite
   (for example `/<*>` → `/404.html`, 404). Compute now produces the 404 responses.
4. Deploy and check the branch URL:

```sh
curl -sS -L -i -H 'Accept: text/markdown' https://<branch>.<app>.amplifyapp.com/
curl -sS -L -i -H 'Accept: text/html' https://<branch>.<app>.amplifyapp.com/
curl -sS -L -i -H 'Accept: text/markdown' https://<branch>.<app>.amplifyapp.com/__missing
curl -sS -L -i https://<branch>.<app>.amplifyapp.com/about
curl -sS -L -i https://<branch>.<app>.amplifyapp.com/llms.txt
```

Confirm that the `/` variants differ in `Content-Type` and both include `Vary: Accept`.
Check that HSTS and CSP still appear, and that pages, assets, `robots.txt`,
`sitemap-index.xml` and `rss.xml` are unchanged. If Amplify replaces the compute
`Cache-Control` with the `customHttp.yml` value, confirm repeated requests with
alternating `Accept` values never return the wrong representation.

To roll back, revert `amplify.yml` to deploy `/dist` and set `--platform WEB`.

Locally: `pnpm test`, then `pnpm build:amplify` and
`cd .amplify-hosting/compute/default && PORT=3999 node server.mjs`.
