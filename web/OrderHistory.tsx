import { useEffect, useState } from 'react';
import type { z } from 'zod';
import type { orderResult } from '../src/schema.ts';

export type Order = z.output<typeof orderResult>;
export const orderLabels: Record<Order['status'], string> = {
  PLACED: 'Order placed',
  ACCEPTED: 'Accepted',
  PREPARING: 'Preparing',
  OUT_FOR_DELIVERY: 'Out for delivery',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};
const terminal = (order: Order) => ['DELIVERED', 'CANCELLED'].includes(order.status);
const money = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 0,
});
const date = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const pageSize = 20;

function OrderCard({ order }: { order: Order }) {
  return (
    <article className="order-card">
      <div className="order-card-header">
        <div>
          <h2>Order #{order.order_id.slice(0, 8)}</h2>
          <time dateTime={new Date(order.placed_at).toISOString()}>{date.format(order.placed_at)}</time>
        </div>
        <span className="order-status" data-state={order.status}>
          {orderLabels[order.status]}
        </span>
      </div>
      <ul className="order-items">
        {order.quote.lines.map((line) => (
          <li key={line.id}>
            <span>
              {line.quantity} × {line.name}
            </span>
            <span>{money.format(line.price * line.quantity)}</span>
          </li>
        ))}
      </ul>
      <div className="order-card-footer">
        <details>
          <summary>Delivery details</summary>
          <p>{order.quote.address}</p>
          <p>Original estimate: {order.quote.eta_minutes} min</p>
        </details>
        <strong>{money.format(order.quote.total)}</strong>
      </div>
    </article>
  );
}

export function OrderHistory() {
  const [orders, setOrders] = useState<Order[]>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [page, setPage] = useState(0);
  const [more, setMore] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    async function refresh() {
      try {
        const response = await fetch(`/api/orders?limit=${pageSize + 1}&offset=${page * pageSize}`, {
          signal: controller.signal,
        });
        if (!response.ok) throw new Error();
        const result = (await response.json()) as Order[];
        if (controller.signal.aborted) return;
        setOrders(result.slice(0, pageSize));
        setMore(result.length > pageSize);
        setError('');
        if (result.some((order) => !terminal(order))) timer = window.setTimeout(refresh, 3000);
      } catch {
        if (!controller.signal.aborted) setError('Couldn’t load your orders. Please try again.');
      }
    }
    void refresh();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [retry, page]);

  function changePage(next: number) {
    setOrders(undefined);
    setMore(false);
    setPage(next);
    window.scrollTo(0, 0);
  }

  return (
    <main className="orders-page">
      <div className="page-heading">
        <div>
          <h1>Your orders</h1>
          <p>Track deliveries and review past orders.</p>
        </div>
        <a className="primary nav-action" href="#chat">
          Start an order
        </a>
      </div>
      {error && (
        <div className="order-empty" role="alert">
          {error}{' '}
          <button className="quiet" onClick={() => setRetry(retry + 1)}>
            Try again
          </button>
        </div>
      )}
      {!orders && !error && (
        <p className="order-empty" role="status">
          Loading orders…
        </p>
      )}
      {orders?.length === 0 && !error && (
        <p className="order-empty">Orders will appear here after checkout.</p>
      )}
      {orders && orders.length > 0 && (
        <div className="order-list">
          {orders.map((order) => (
            <OrderCard key={order.order_id} order={order} />
          ))}
        </div>
      )}
      {(page > 0 || more) && (
        <nav className="order-pagination" aria-label="Order history pages">
          <button
            className="quiet"
            disabled={page === 0 || !orders}
            onClick={() => changePage(page - 1)}
          >
            Newer orders
          </button>
          <button className="quiet" disabled={!more || !orders} onClick={() => changePage(page + 1)}>
            Older orders
          </button>
        </nav>
      )}
    </main>
  );
}
