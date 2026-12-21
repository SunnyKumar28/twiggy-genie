import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Request, Response } from 'express';
import { Problem, type Commerce } from './commerce.ts';
import {
  filter,
  edit,
  restaurantResult,
  cartResult,
  previewResult,
  placementResult,
  orderResult,
} from './schema.ts';

const orderId = z.object({ order_id: z.string().min(1).max(100) });
function register<I extends z.ZodObject, O extends z.ZodObject>(
  server: McpServer,
  name: string,
  description: string,
  inputSchema: I,
  outputSchema: O,
  operation: (input: z.output<I>) => Promise<z.input<O>>,
) {
  server.registerTool(
    name,
    { description, inputSchema: inputSchema as z.ZodObject, outputSchema: outputSchema as z.ZodObject },
    async (input) => {
      try {
        const result = outputSchema.parse(await operation(input as z.output<I>)) as Record<
          string,
          unknown
        >;
        return { structuredContent: result, content: [{ type: 'text', text: JSON.stringify(result) }] };
      } catch (error) {
        if (!(error instanceof Problem))
          console.error('Tool failure', name, error instanceof Error ? error.name : 'Error');
        const result =
          error instanceof Problem
            ? { code: error.code, message: error.message }
            : { code: 'INTERNAL', message: 'Twiggy could not complete this request.' };
        return { isError: true, content: [{ type: 'text', text: JSON.stringify(result) }] };
      }
    },
  );
}
export async function serveMcp(req: Request, res: Response, owner: string, api: Commerce) {
  const server = new McpServer({ name: 'twiggy-genie', version: '1.0.0' });
  const collection = z.object({ restaurants: z.array(restaurantResult) });
  register(
    server,
    'search_restaurants',
    'Find open restaurants and matching safe dishes.',
    filter,
    collection,
    async (input) => ({ restaurants: await api.search(owner, input) }),
  );
  register(
    server,
    'get_menu',
    'Read safe menu items for a restaurant.',
    filter.extend({ restaurant_id: z.string().max(32) }),
    collection,
    async (input) => ({ restaurants: await api.search(owner, input, true) }),
  );
  register(
    server,
    'add_to_cart',
    'Add, set, remove or atomically swap a dish. Ask before switching restaurants.',
    edit,
    cartResult,
    (input) => api.edit(owner, input),
  );
  register(
    server,
    'view_cart',
    'Read the itemized cart and check budget or policy issues.',
    z.object({}),
    cartResult,
    () => api.view(owner),
  );
  register(
    server,
    'preview_order',
    'Display the cart quote. Set approve_budget only after explicit user approval of the displayed over-budget total.',
    z.object({ approve_budget: z.boolean().optional(), expected_revision: z.number().int().optional() }),
    previewResult,
    (input) => api.preview(owner, input.approve_budget, input.expected_revision),
  );
  register(
    server,
    'place_order',
    'Call only after the user explicitly approves the shown preview. If a second confirmation is returned, display it and ask again.',
    z.object({ confirmation_id: z.string().min(1).max(100) }),
    placementResult,
    (input) => api.place(owner, input.confirmation_id),
  );
  register(server, 'track_order', 'Track your order.', orderId, orderResult, (input) =>
    api.track(owner, input.order_id),
  );
  register(
    server,
    'cancel_order',
    'Cancel your order before preparation starts.',
    orderId,
    orderResult,
    (input) => api.cancel(owner, input.order_id),
  );
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  res.on('close', () => {
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}
export async function connectMcp(url: string, bearer: string) {
  const client = new Client({ name: 'twiggy-client', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: 'Bearer ' + bearer } },
    }),
  );
  return client;
}
