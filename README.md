# Twiggy Genie

Order from six cities through Genie’s web chat or an authenticated MCP client. This app simulates commerce and delivery.

## Run locally

Requires Node.js 22.12+.

```sh
npm ci
npm run build
npm start
```

Open http://localhost:3000. Embedded PostgreSQL data persists in `.local/db`. Set `DATABASE_URL` to use an external PostgreSQL instance. The official catalogue is bundled under `data/` and validated at startup. To refresh it, run `npm run seed`. [Official Twiggy release](https://github.com/neeraj0786/aiopen-r2-datasets/releases/tag/twiggy-v1)

Copy `.env.example` to `.env` to configure an OpenAI-compatible provider. Set `LLM_API_KEY`, `LLM_MODEL` and, when applicable, `LLM_BASE_URL`. The app uses a local intent parser when a provider is unavailable. Try “something spicy under ₹300 that arrives in 30 minutes, no peanuts, I’m vegetarian”, “make it two”, and “checkout”.

## Get a test token and connect MCP

```sh
curl -sS http://localhost:3000/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Use the returned token in `Authorization: Bearer <token>` with Streamable HTTP at `http://localhost:3000/mcp`. Replace the base URL for a deployed service. Tokens last 24 hours. Each request creates a fresh isolated account. Signed-in users can issue or revoke their tokens from Profile.

To inspect manually, run `npx @modelcontextprotocol/inspector`. Select Streamable HTTP, enter the endpoint, and configure Bearer authentication. The HTTP integration tests use an independent instance of the official SDK client. See the SDK's server guide for transport details. [MCP TypeScript SDK](https://ts.sdk.modelcontextprotocol.io/server)

| Tool | Minimum input |
| --- | --- |
| `search_restaurants` | `{}` |
| `get_menu` | `{"restaurant_id":"R001"}` |
| `add_to_cart` | `{"dish_id":"D0001","quantity":1}` |
| `view_cart` | `{}` |
| `preview_order` | `{}` |
| `place_order` | `{"confirmation_id":"<from preview>"}` |
| `track_order` | `{"order_id":"<from placement>"}` |
| `cancel_order` | `{"order_id":"<from placement>"}` |

The preview response contains the current items, total, expiry and address. Display it and ask the user before calling placement. A successful stage-one call above ₹2,000 returns a second quote and creates no order. Display it and obtain another explicit approval. The web UI implements both gates. A client that only accepts OAuth needs an integration that can supply the bearer header.

## Verify and evaluate

```sh
npm run check
npm test
npm run build
npx playwright install chromium
npm run test:browser
npm run eval
```

The eval runner starts an isolated local service, issues test tokens and drives Genie over chat with real MCP calls. It runs all 40 sample profiles, grouped into 13 request texts. It reports sample results, trace counts, latency, token usage and estimated cost in `eval-report.json`. Set the input and output price environment variables to estimate cost for a configured model.

| Local eval metric | Result |
| --- | ---: |
| Task success | 35 / 40 |
| Recorded constraint violations | 0 |
| Mean tool calls | 3.35 |
| Mean elapsed time | 32 ms |
| p95 elapsed time | 58 ms |
| Model cost | $0 |

These results used the local parser and embedded database. They don’t measure hosted network latency or model quality. Five cases lacked a matching selection. Case 5 requests ten paneer biryanis in Pune. The open catalogue there has no exact match, so Genie asks for a different dish or restaurant. The first startup test also found spice level zero in the official JSON, which the field summary missed. The schema now preserves zero as a valid value. The integration suite uses seven ₹343 dosas to exercise the feasible ₹2,401 flow, including the default-budget approval and the second confirmation. Case 6 requests Spice House 7 while R007 is Dosa Junction 7. The injection regression inspects R007 directly and verifies raw descriptions stay out of the tool result.

## Deploy

The repository includes a Render Blueprint. Connect the public repo in Render, configure `DATABASE_URL` with a managed PostgreSQL connection string, then add model environment variables. Express binds to Render’s assigned `PORT`. Render supplies the HTTPS origin, or you can set `PUBLIC_ORIGIN` for a custom domain. The Blueprint uses the free web plan, which can pause when idle. [Render web services](https://render.com/docs/web-services) · [Render free plan](https://render.com/docs/free)

Run the token example against the deployed address and exercise MCP discovery and checkout with a separate client. Current verification was local. See [ARCHITECTURE.md](ARCHITECTURE.md) for data ownership, confirmation logic, limitations and the walkthrough.
