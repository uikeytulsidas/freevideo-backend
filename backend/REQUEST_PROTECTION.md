# FreeVideo API rollout

Use Node 22 or later. Run `node --test test/access.test.js` from the backend directory. The integration test uses a local server, a temporary file and simulated provider responses.

## Deployment order

1. Deploy the matching frontend first. Configure PUBLIC_API_URL for the HTTPS API origin. It must point to this service. The browser sends each request once and uses a single API origin.
2. Deploy this API to one worker with local download storage. Old analysis results and old file URLs expire during the change. Refresh the page and analyze again.
3. For managed bot checks, register the actual frontend hostnames in Cloudflare Turnstile. Set PUBLIC_TURNSTILE_SITE_KEY in the frontend build environment and rebuild. Check the widget loads. Then store TURNSTILE_SECRET_KEY in the backend host's secret settings and set TURNSTILE_REQUIRED=true. Restart the API. Never put the secret in Git, browser code or a PUBLIC_ variable.
4. Confirm a permitted test video can be analyzed, downloaded and reopened through the manual link. Confirm the live browser receives a new challenge after analysis. Check the API rate limit headers with two separate visitor networks.

When a secret is present, the server verifies every analysis with Cloudflare. Required mode rejects requests if configuration is missing. Without either setting, rate limits and tickets apply but automated clients can still request analyses. The origin check is a browser policy, not authentication.

## Operational limits

Each IP gets up to 60 API requests, 20 analyses and 6 download attempts per 15 minutes. Lower those limits with API_RATE_LIMIT, ANALYSIS_RATE_LIMIT and DOWNLOAD_RATE_LIMIT. Render uses one trusted proxy hop when RENDER=true. For another host, review the proxy topology before enabling forwarding. FRONTEND_URL accepts additional trusted HTTPS origins separated by commas. Local browser development requires NODE_ENV=development.

Unused analysis tickets have no time limit and work across network changes. They are single-use and tied to the origin, URL and format choices. The worker keeps up to 5,000 tickets. If it restarts or evicts an old ticket, the form can request another analysis. Provider metadata is discarded after five minutes without invalidating the ticket. Download links are temporary bearer links. Anyone with a link can retrieve the file until it expires. Avoid logging these URLs at the reverse proxy. Restarting clears all tickets, file handles and counters. Before scaling out, move the counters, atomic ticket consumption and file registry to shared storage and provide shared file access.

The initial submitted URL must be HTTPS on a listed host. Enforce outbound network restrictions separately at the hosting layer for provider redirects and media requests.
