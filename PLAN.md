# Twiggy Genie build plan

Planning handoff for Sol · 21 December 2026 · Solo build

**First milestone** — On a public HTTPS URL, mint a fresh vegetarian test user, search for safe dishes, add D0001 from R001 with a ₹500 budget, preview, place once and track. Verify with an independent MCP client before adding the language model. Reuse that path in Genie.

## Small architecture

One TypeScript repository, one always-on Node/Express service serving React/Vite static files, one managed PostgreSQL database. Use the official MCP TypeScript SDK, Zod for shared validation, parameterized SQL with migrations, and one tool-calling model through a thin provider adapter. Proposed hosting is Render with Neon, subject to available accounts and cost approval. Test streamed responses and cold starts early. No separate worker or agent framework needed.

- `src/commerce/` owns catalogue queries, policy, cart transactions and orders. Plain functions take authenticated user identity and validated input.
- `src/http/` owns signup, login, profile, eval token, commerce routes, chat and events. REST and MCP call the same commerce functions.
- `src/mcp/` registers typed tools at `/mcp` over Streamable HTTP. Genie connects through the SDK client under the signed-in user's identity. No direct database ordering shortcut.
- `src/genie/` owns conversation state, model calls and confirmation gates. `web/` renders chat, tool events, cart, profile and tracking.
- `db/`, `tests/` and `evals/` hold migrations and seed, automated tests and the sample runner. Keep each feature close to its tests.

## Five build days and release buffer

The brief says five days but lists 21–27 December IST. Target a complete deployment by 25 December. Treat 26–27 as contingency only.

### 21 Dec · Data, auth and live skeleton (M1)

- Create a fresh public GitHub repository after unlock under the intended account. Confirm remote and creation time. Workspace was empty and Git was uninitialized during planning. Ignore secrets and generated files before the first commit. Provide .env.example, setup commands, health check and initial deployment.
- Fetch the [official archive](https://github.com/neeraj0786/aiopen-r2-datasets/releases/download/twiggy-v1/twiggy_genie_v1.zip) in a repeatable seed command. SHA-256 observed during planning is `c05d33d4d9099778d618b759b38c6c995690047e83b50cb12ba56ad35ce5c68f`. Validate IDs and foreign keys, upsert unchanged IDs, assert 120 restaurants, six cities, 3,000 dishes, 25 per restaurant, nine closed. Keep intents separate from app data.
- Model users, profiles, hashed session and bearer tokens, restaurants, dishes, versioned carts and lines, confirmations, orders and immutable order lines. Scope every private query to the authenticated owner. Store integer rupees. Use Argon2id passwords, secure HttpOnly SameSite cookies, origin checks, token expiry and revocation, redacted logs and rate limits. Keep eval users separate from paid web chat access.
- Support signup, login, logout, address with coordinates, city, diet, allergens and budget. POST /api/eval/token accepts exactly the supplied profile format including eggetarian, creates a new user every time and returns {"token":"..."}. Use documented city-centre coordinates when the profile has only a city. Offer signed-in users a way to issue and revoke MCP tokens.
- **Pass** when two identical profiles yield different users, missing or invalid credentials fail and neither user can read or change the other's data.

### 22 Dec · Commerce and MCP (M2, M3, M5)

- Search by city, name, cuisine, diet, spice, allergens, dish price, rating and maximum ETA. Apply combined constraints to the same dish. Return matching dish IDs, prices, ratings and ETA. Distinguish restaurant price band from rupees. Use Haversine distance, proposed 20 km/h travel rounded up to minutes, plus maximum selected prep time for parallel cooking. Use is_open as the dataset availability flag and show open_hours as information. Block closed restaurants at mutation, preview and placement.
- One policy function applies profile plus stricter request constraints at search, menu, cart edit, preview and checkout. Veg allows veg only, Jain requires veg and jain_friendly, eggetarian allows veg and egg, nonveg allows all. Normalize allergen aliases against the seven dataset labels. Reject unknown safety constraints or clarify. Never infer safety from descriptive prose. Exclude raw descriptions from model inputs and tool results.
- One restaurant per cart. Require an explicit switch before clearing. Add positive quantities, support set, remove and atomic swap through typed edit options on add_to_cart. Preserve the old cart on failure. Recompute totals from stored prices. Respect explicit caps across the whole cart. If a request exceeds the default budget, quote the cost and ask before raising the limit for that cart. Require a separate high-value confirmation above ₹2,000 even after a budget change.
- Expose search_restaurants, get_menu, add_to_cart, view_cart, preview_order, place_order, track_order and cancel_order. Use snake_case arguments including restaurant_id, dish_id, quantity, confirmation_id and order_id. Publish input and output schemas, structured results, readable messages and stable errors. Validate bearer auth on each request. Test discovery, initialization and calls with the official client and MCP Inspector on the live URL.
- **Checkout** — preview returns itemized total, ETA, address, expiry and a random single-use ID. Store its digest bound to owner, cart revision, profile revision and quote for five minutes. Lock rows and revalidate in one transaction. Reject missing, stale, foreign, expired or reused IDs. Above ₹2,000 the first placement attempt returns a second challenge, creates no order and consumes the first ID. Require the new ID on a subsequent call after another approval. External MCP clients control their human interaction. The server enforces the sequence and Genie independently verifies user turns.
- Persist placement time and derive PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED from elapsed time. Persist cancellation as terminal, proposed through ACCEPTED only. Use a controllable clock for tests and push changes over authenticated SSE.
- **Pass** when the first milestone works, racing checkouts create exactly one order, a failed swap preserves the original items, and simulator restart, cancellation and every rejection above have tests.

### 23 Dec · Genie and usable web app (M4, G1, G3)

- Build desktop chat with a live cart alongside and a mobile cart drawer. Show food choices with price, ETA and diet, compact expandable tool calls, pending and failed states, itemized checkout and inline tracking. Stream model text and sanitized tool events. Refresh cart from tool results after edits and reload from server after reconnect.
- Model extracts intent and proposes tools. Server maintains active constraints, selected dish, last choices, cart revision and pending approval per conversation. Limit tool iterations and retry only safe reads. Ask one focused question for an unresolved reference or vague request. For clear requests search and act. Explain no matches and offer safe alternatives without silently relaxing constraints.
- Test “make it two” on empty, single and multiple-item carts. Test a milder paneer swap, no suitable swap, latest-turn allergy, conflicting diet and changes after preview. Render preview from server data. Keep placement unavailable to the model. Only a fresh explicit affirmative turn or confirm button after the displayed quote triggers the MCP call. Invalidate on edits, rejection or expiry. Repeat for high-value orders. Never treat “yes, but change it” as approval.
- **Pass** when a browser test signs up, orders through chat, edits, declines, previews again, confirms and sees live status. Verify no placement on a prompt injection, an early yes or a repeated click.

### 24 Dec · Evals and fixes (M6, G2)

- Run all 40 original rows through the real chat orchestration, MCP transport and database with isolated users. Supply only profile and request to Genie. Keep expect in the scorer. Inspect actual calls, returned dishes, state changes, questions and approval turns. Check that appropriate actions happened so doing nothing cannot pass a safety test. Use scripted follow-ups for approval and inspect the database before and after. Never fabricate passing outcomes for unavailable food.
- Report successes / attempts, constraint violations by type, mean tool calls, mean and p95 elapsed time, token usage and cost from recorded model rates. Flag missing cost data as unavailable. Record provider, model, date, commit, command, per-case evidence and failures in a sanitized report. Publish measured results in README. Break out the 13 distinct prompt texts as well as the 40 profile cases.
- Case 5 combines a ₹400 default with ten biryanis. Check both the budget warning and second approval using follow-ups. Case 6 names Spice House 7 while R007 is Dosa Junction 7. Do not assume an ID from a name suffix. Test R007's injected description directly as an additional regression. Keep extra tests separate from official results.
- Review one genuine failure, record cause and before/after behavior, add a regression test and rerun. Implement “my usual” from the user's delivered orders with current safety, price and availability checks and fresh confirmation.

### 25 Dec · Live verification and walkthrough

- Run type checks, tests and production build in CI. From a clean checkout verify seed, deployment, token contract, all eight tools, streaming, browser flows and two-user isolation against production. Check public access from outside the signed-in browser. Confirm no credentials in repository, logs, screenshots or traces.
- README includes live app and MCP URLs, token curl example, client setup, local setup, deployment, eval results and limitations. ARCHITECTURE.md shows the request path, ownership, confirmation transaction, policy, ETA and simulator decisions.
- Rehearse 20 minutes with 3 for architecture, 5 for a live order and edit, 5 for confirmation and safety tests, 4 for eval failure and fix, 3 for tradeoffs and questions.
- After core checks pass, prioritize Hinglish ordering and confirmation tests, time-of-day suggestions in IST, then opt-in browser voice input and speech output with text fallback. Shared group carts come last because invitations and per-participant restrictions require separate isolation tests. Only claim features verified live.

## Inputs for the build

Start locally without credentials. At first deployment check available GitHub and hosting access, confirm account and any charges, then configure database and model credentials through local environment or hosting secrets. Ask only for missing access. No secret belongs in chat, source, client bundles or the public repository.
