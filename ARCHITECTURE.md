# Twiggy Genie architecture

```mermaid
flowchart LR
    Web[React web app] -->|Session cookie| HTTP[Express]
    Client[External MCP client] -->|Bearer token| MCP[Streamable HTTP at /mcp]
    HTTP --> Genie[Genie intent and approval]
    Genie -->|Per-user bearer over localhost| MCP
    MCP --> Commerce[Commerce policy and transactions]
    HTTP --> Commerce
    Commerce --> Catalog[Validated official catalogue]
    Commerce --> DB[(PostgreSQL)]
    HTTP -->|Order status SSE| Web
```

## Request path

The model is an optional intent parser. It returns a typed plan with a requested action and filters. Genie resolves that plan to calls through the same MCP endpoint external clients use. The built-in parser runs without a provider and handles common requests. Tool events, cart data and the reply stream back as newline-delimited JSON. Order status is a separate server-sent event stream.

The profile and cart live in PostgreSQL. Local development uses embedded PGlite with the same migration and SQL. The read-only restaurant and dish catalogue loads from the supplied JSON, validates its identifiers and strips restaurant descriptions at startup. Description text never enters the model context or tool output. Short-lived approval UI state lives in memory, so restarting the process may require the user to preview again. Run one app instance with this design.

## Ownership and checkout

Users get Argon2id password hashes, expiring session cookies and separately scoped MCP tokens. The database stores token digests. Web chat creates a two-minute bearer for its MCP calls and revokes it after the turn. Eval tokens mint isolated accounts. Production chat accepts eval accounts only with an operator-configured eval secret.

1. The shared policy checks diet, catalogue allergens, restaurant availability and cart constraints. Updating profile or items increments the account revision.
2. Preview locks the account row, calculates the current quote and stores a five-minute hashed confirmation ID with its account, revision and stage. Over a default budget, Genie first asks approval of that cart total.
3. Checkout locks the same account row, checks the confirmation and revalidates the cart. A first placement call above ₹2,000 consumes the initial ID and issues a second challenge. The subsequent valid call inserts one order and clears the cart in a single transaction. Concurrent callers serialize on the account row.
4. Genie keeps placement outside the model’s plan and requires a new explicit affirmative turn after each displayed approval. External MCP clients are responsible for asking their human. The server verifies valid tokens, ownership, versions, expiry and the two-stage sequence.

## Data model and trade-offs

| Table | Purpose |
| --- | --- |
| `accounts` | Identity, password hash, profile JSONB, cart JSONB, and a revision advanced by edits |
| `credentials` | Digested browser session and MCP tokens with owner, kind, and expiry |
| `confirmations` | Digested single-use challenges bound to the owner, cart revision, quote digest, and approval stage |
| `orders` | Owned order records with the original quote, timestamp, and cancellation flag |

JSONB keeps a small cart and its restrictions together under one account row lock. Full orders retain a snapshot of the approved prices and address. A larger catalogue or payment system would benefit from normalized line items, stock reservations, and a dedicated order event log.

The stateless MCP transport authenticates each request independently. The web conversation state is in memory, so this deployment runs one server instance and may ask for a fresh preview after a restart. A shared session store would support multiple instances. The delivery timer and estimates are simulated and depend on catalogue data and a straight-line travel estimate.

## Catalogue and delivery

Diet and allergen rules derive from structured catalogue fields. A request can further restrict the saved diet and allergens. Search checks constraints against individual dishes. The explicit spending cap applies to the full cart. One restaurant serves each cart. A restaurant switch requires an explicit flag.

ETA is maximum dish preparation time plus travel at a simulated 20 km/h using straight-line distance. Use coordinates when provided and the selected city centre otherwise. The dataset availability flag controls ordering. The order simulator derives a status from the stored placement timestamp and reaches delivery after 65 seconds. Cancellation is allowed through ACCEPTED, and persists as terminal.

## Walkthrough

- Show one browser order with a quantity change and decline, then a fresh preview and confirmation.
- Trace preview and placement to the account lock in `src/commerce.ts`. Use the concurrent-placement integration test to show why confirmation belongs in code.
- Show the intent plans for “something nice” and “make it two”. With no item to resolve, Genie asks. With one item, it edits through MCP.
- Explain the eval failures on unavailable requests and why a separate feasible high-value regression proves the second approval path without changing the official sample.
