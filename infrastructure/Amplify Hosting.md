# Amplify Hosting - Instructions

The score can still go up without leaving Amplify. I added Amplify Hosting compute so that `/` and missing pages return Markdown to agents that ask for it and stay HTML for browsers. It works locally, but it can't go live until someone with AWS access switches the app to the compute platform. Until then, merging the `amplify.yml` change will likely break that branch's deploy.

**Why the earlier options didn't help:** the live site is still plain Amplify static hosting. Neither `customHttp.yml` nor rewrite rules can choose a response body based on `Accept`. The CloudFront and Cloudflare Worker setups already in `infrastructure/` were never deployed. Amplify compute uses a deploy manifest and needs no extra CDN or DNS changes.

**How it works:**

- **Routing:** requests for `/` go to a small Node server with no dependencies. Every other path is served as static files, and the server only steps in when a file is missing.
- **Homepage:** agents that prefer Markdown get the existing `index.md` as `text/markdown`; browsers and `*/*` get the HTML page. Both send `Vary: Accept` and `Cache-Control: private, no-cache`, so the shared cache can't mix them up.
- **Missing pages:** they still return 404. Agents asking for Markdown get a short Markdown error linking to the homepage, `llms.txt` and the sitemap; everyone else gets the existing `404.html`.
- **Other pages:** if the static layer doesn't serve directory index pages, the server serves `/about/` itself and redirects `/about` to `/about/`, as the site does today.
- **Security headers:** the server's responses reuse the HSTS, CSP and other site-wide headers from `customHttp.yml`.
- **Build:** `amplify.yml` now runs `build-amplify-hosting.mjs`, which packages the committed `dist/` and the server into a gitignored `.amplify-hosting/` folder. No `pnpm install` is needed during the Amplify build.

The server code is in `handler.mjs` and `server.mjs`. The new tests are in `amplify-compute.test.mjs`, and setup and rollback steps are in the `README`. I also added `pnpm test` and `pnpm build:amplify` scripts and pointed the older CloudFront and Worker READMEs to this option.

**Verification:**

- All 13 tests pass with `pnpm test`, including one that builds a bundle and runs the real server. `pnpm lint` passes and my files pass Prettier.
- Repo-wide `pnpm format:check` fails, but the warnings come from the untracked local `podcast/.venv`.
- I didn't run `pnpm build` because no site source changed, and it would rewrite the tracked `dist`.
- Running the bundle built from the real `dist`, these return what the audit asks for:
  - `/` with `Accept: text/markdown`: 200, `text/markdown`, `Vary: Accept`, Markdown body.
  - `/` with `Accept: text/html` (and normal browser headers): 200, HTML.
  - The audit's probe path with `Accept: text/markdown`: 404, `text/markdown`, a 246-byte body with the links.

**What you need to do in AWS:**

1. Try it on a preview branch first, because Amplify applies `amplify.yml` to every branch.
2. Switch the platform with `aws amplify update-app --app-id <APP_ID> --platform WEB_COMPUTE`.
3. Remove any catch-all 404 rewrite rule in the console.
4. Run the curl checks in the README against the branch URL.

**Things to know before switching:**

- The homepage and 404s now run a small function on each request, so expect some cold-start delay and a little cost. All other files stay cached as before.
- I couldn't confirm whether Amplify adds `customHttp.yml` headers to the server's responses as well. The server already sets the same values, so a duplicate would be harmless, but check that on the preview branch.
- `https://jdonado.com` still redirects to `http://www.jdonado.com` through your domain registrar's forwarding service (UD Forwarding), before a second hop to HTTPS. It should be a single HTTPS 301 to `https://www.jdonado.com/`, and that has to be fixed at the registrar.

I tried to save a repository note about the new build path, but saving failed because repository memories aren't available here.
