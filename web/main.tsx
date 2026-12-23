import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { z } from 'zod';
import type { Profile, cartResult } from '../src/schema.ts';
import { VoiceInput } from './VoiceInput.tsx';
import { OrderHistory, orderLabels, type Order } from './OrderHistory.tsx';
import './style.css';

type Cart = z.output<typeof cartResult>;
type Message = { role: 'user' | 'genie'; text: string };
const initial: Profile = { city: 'Bengaluru', diet: 'veg', allergens: [], budget: 500, address: '' };
const cities = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'] as const;
const prompts = ['Something spicy under ₹300', 'A light Jain lunch', 'Show me South Indian dishes'];
const pages = { chat: 'Chat', orders: 'Orders', profile: 'Profile' } as const;
type Page = keyof typeof pages;
function currentPage(): Page {
  const hash = window.location.hash.slice(1);
  return Object.hasOwn(pages, hash) ? (hash as Page) : 'chat';
}
const currency = (value: number) => '₹' + value.toLocaleString('en-IN');
async function api<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message ?? 'Something went wrong.');
  return result;
}
function ProfileFields({ value, change }: { value: Profile; change: (p: Profile) => void }) {
  return (
    <>
      <label>
        Delivery address
        <input
          required
          minLength={3}
          value={value.address}
          onChange={(e) => change({ ...value, address: e.target.value })}
          placeholder="Flat, street and neighbourhood"
        />
      </label>
      <div className="form-row">
        <label>
          City
          <select
            value={value.city}
            onChange={(e) =>
              change({ ...value, city: e.target.value as Profile['city'], location: undefined })
            }
          >
            {cities.map((city) => (
              <option key={city}>{city}</option>
            ))}
          </select>
        </label>
        <label>
          Diet
          <select
            value={value.diet}
            onChange={(e) => change({ ...value, diet: e.target.value as Profile['diet'] })}
          >
            <option value="veg">Vegetarian</option>
            <option value="jain">Jain</option>
            <option value="eggetarian">Eggetarian</option>
            <option value="nonveg">Non-vegetarian</option>
          </select>
        </label>
      </div>
      <label>
        Allergens
        <select
          multiple
          value={value.allergens}
          onChange={(e) =>
            change({
              ...value,
              allergens: Array.from(
                e.target.selectedOptions,
                (option) => option.value,
              ) as Profile['allergens'],
            })
          }
        >
          {['peanut', 'tree_nut', 'dairy', 'egg', 'gluten', 'soy', 'shellfish'].map((name) => (
            <option key={name} value={name}>
              {name.replace('_', ' ')}
            </option>
          ))}
        </select>
      </label>
      <label>
        Default budget (₹)
        <input
          type="number"
          required
          min={1}
          max={100000}
          value={value.budget}
          onChange={(e) => change({ ...value, budget: Number(e.target.value) })}
        />
      </label>
    </>
  );
}
function App() {
  const [profile, setProfile] = useState<Profile>();
  const [draft, setDraft] = useState(initial);
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('signup');
  const [page, setPage] = useState(currentPage);
  const [saved, setSaved] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [key, setKey] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [voiceActive, setVoiceActive] = useState(false);
  const [voiceDraft, setVoiceDraft] = useState('');
  const [cart, setCart] = useState<Cart>();
  const [quote, setQuote] = useState<Cart>();
  const [pending, setPending] = useState(false);
  const [tools, setTools] = useState<{ name: string; status: string }[]>([]);
  const [planner, setPlanner] = useState<'model' | 'local' | 'fallback'>();
  const [choices, setChoices] = useState<
    { id: string; name: string; price: number; eta_minutes: number }[]
  >([]);
  const [order, setOrder] = useState<Order>();
  const editing = Boolean(profile) && page === 'profile';
  const mode = editing ? 'profile' : authMode;
  const bottom = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLInputElement>(null);
  const inFlight = useRef(false);
  useEffect(() => {
    const onNavigate = () => {
      setPage(currentPage());
      setError('');
      setSaved(false);
    };
    window.addEventListener('hashchange', onNavigate);
    return () => window.removeEventListener('hashchange', onNavigate);
  }, []);
  useEffect(() => {
    api<{ profile: Profile }>('/api/profile')
      .then((data) => {
        setProfile(data.profile);
        setDraft(data.profile);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => {
    if (profile)
      void api<Cart>('/api/cart')
        .then(setCart)
        .catch(() => {});
  }, [profile]);
  useEffect(() => {
    if (!order || ['CANCELLED', 'DELIVERED'].includes(order.status)) return;
    const source = new EventSource('/api/orders/' + order.order_id + '/events');
    source.onmessage = (event) => {
      const next: Order = JSON.parse(event.data);
      setOrder(next);
      if (['CANCELLED', 'DELIVERED'].includes(next.status)) source.close();
    };
    return () => source.close();
  }, [order?.order_id]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [messages, quote, choices]);
  async function auth(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    const form = new FormData(event.currentTarget);
    try {
      const result =
        mode === 'profile'
          ? await api<{ profile: Profile }>('/api/profile', 'PUT', draft)
          : await api<{ profile: Profile }>('/api/' + mode, 'POST', {
              email: form.get('email'),
              password: form.get('password'),
              ...(mode === 'signup' ? { profile: draft } : {}),
            });
      setProfile(result.profile);
      setDraft(result.profile);
      if (editing) setSaved(true);
      setQuote(undefined);
      setPending(false);
    } catch (problem) {
      setError((problem as Error).message);
    }
  }
  async function removeCartItem(id: string) {
    if (inFlight.current || voiceActive) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      setCart(await api<Cart>('/api/cart', 'POST', { action: 'remove', dish_id: id }));
      setQuote(undefined);
      setPending(false);
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      setBusy(false);
      inFlight.current = false;
    }
  }
  async function send(raw: string, label = raw) {
    const text = raw.trim();
    if (!text || inFlight.current || voiceActive) return;
    inFlight.current = true;
    setBusy(true);
    setInput('');
    setQuote(undefined);
    setChoices([]);
    setPlanner(undefined);
    setPending(false);
    setError('');
    setMessages((previous) => [...previous, { role: 'user', text: label.trim() }]);
    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      if (!response.ok || !response.body)
        throw new Error((await response.json()).message ?? 'Chat is unavailable.');
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += value;
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          const { event, data } = JSON.parse(line);
          if (event === 'text') {
            setMessages((previous) => [...previous, { role: 'genie', text: data }]);
            if (/\?$/.test(data) && /confirm|place this order|for this cart|^cancel your/i.test(data))
              setPending(true);
          }
          if (event === 'cart') setCart(data);
          if (event === 'preview') {
            setQuote(data);
            setPending(true);
          }
          if (event === 'choices') setChoices(data);
          if (event === 'planner') setPlanner(data.source);
          if (event === 'order') setOrder(data);
          if (event === 'tool')
            setTools((previous) =>
              data.status === 'running'
                ? [...previous, data].slice(-16)
                : previous.map((tool, index) => (index === previous.length - 1 ? data : tool)),
            );
        }
      }
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      setBusy(false);
      inFlight.current = false;
    }
  }
  if (loading) return <main className="loading">Loading Twiggy…</main>;
  return (
    <>
      <header>
        <a className="brand" href="#chat" aria-label="Twiggy Genie chat">
          <span className="mark" aria-hidden="true">
            ✦
          </span>
          <div>
            Twiggy <b>Genie</b>
          </div>
        </a>
        {profile && (
          <>
            <nav aria-label="Main navigation" className="app-nav">
              {(Object.keys(pages) as Page[]).map((item) => (
                <a key={item} href={'#' + item} aria-current={page === item ? 'page' : undefined}>
                  {pages[item]}
                </a>
              ))}
            </nav>
            <div className="account-nav">
              <span>{profile.city}</span>
              <button
                className="quiet"
                onClick={async () => {
                  try {
                    await api('/api/logout', 'POST');
                    location.reload();
                  } catch (problem) {
                    setError((problem as Error).message);
                  }
                }}
              >
                Sign out
              </button>
            </div>
          </>
        )}
      </header>
      {(!profile || editing) && (
        <main className={'account' + (editing ? ' profile-page' : '')}>
          <section className="welcome">
            <span aria-hidden="true">✦</span>
            <h1>{profile ? 'Your profile' : 'What sounds good today?'}</h1>
            <p>
              {profile
                ? 'Manage your delivery address and food preferences.'
                : 'Tell Genie what you’re craving. It finds dishes that fit your diet, budget and delivery time.'}
            </p>
            {editing && (
              <a className="profile-orders-link" href="#orders">
                View order history
              </a>
            )}
          </section>
          <form className="auth" onSubmit={auth}>
            <h2>
              {mode === 'signup'
                ? 'Create an account'
                : mode === 'login'
                  ? 'Sign in'
                  : 'Delivery profile'}
            </h2>
            {mode !== 'profile' && (
              <>
                <label>
                  Email
                  <input name="email" type="email" required autoComplete="email" />
                </label>
                <label>
                  Password
                  <input
                    name="password"
                    type="password"
                    minLength={8}
                    required
                    autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                  />
                </label>
              </>
            )}
            {mode !== 'login' && (
              <ProfileFields
                value={draft}
                change={(next) => {
                  setDraft(next);
                  setSaved(false);
                }}
              />
            )}
            {error && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
            <button className="primary">
              {mode === 'signup' ? 'Create account' : mode === 'login' ? 'Sign in' : 'Save preferences'}
            </button>
            {saved && (
              <p className="muted" role="status">
                Preferences saved.
              </p>
            )}
            {mode !== 'profile' && (
              <button
                type="button"
                className="quiet"
                onClick={() => {
                  setAuthMode(mode === 'signup' ? 'login' : 'signup');
                  setError('');
                }}
              >
                {mode === 'signup' ? 'Already have an account? Sign in' : 'Create an account'}
              </button>
            )}
            {mode === 'profile' && (
              <details className="profile-tools">
                <summary>Connect an MCP client</summary>
                <button
                  type="button"
                  className="quiet"
                  onClick={async () => {
                    try {
                      setKey((await api<{ token: string }>('/api/mcp/token', 'POST')).token);
                    } catch (problem) {
                      setError((problem as Error).message);
                    }
                  }}
                >
                  Create MCP token
                </button>
                {key && (
                  <label>
                    Copy your token
                    <input value={key} readOnly onFocus={(e) => e.target.select()} />
                  </label>
                )}
                <button
                  type="button"
                  className="quiet"
                  onClick={async () => {
                    try {
                      await api('/api/mcp/token', 'DELETE');
                      setKey('');
                    } catch (problem) {
                      setError((problem as Error).message);
                    }
                  }}
                >
                  Revoke MCP tokens
                </button>
              </details>
            )}
          </form>
        </main>
      )}
      {profile && page === 'orders' && <OrderHistory />}
      {profile && page === 'chat' && (
        <main className="layout">
          <section className="chat" aria-label="Genie chat">
            <div className="chat-body">
              {!messages.length && (
                <div className="hero">
                  <span className="hero-icon" aria-hidden="true">
                    ✦
                  </span>
                  <h1>What sounds good today?</h1>
                  <p>Tell me what you’re craving and I’ll find a dish that fits.</p>
                  <div className="chips">
                    {prompts.map((prompt) => (
                      <button key={prompt} onClick={() => void send(prompt)}>
                        {prompt}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {messages.map((message, index) => (
                <div className={'message ' + message.role} key={index}>
                  {message.text}
                </div>
              ))}
              {choices.length > 0 && (
                <div className="choices">
                  {choices.map((item) => (
                    <button
                      key={item.id}
                      disabled={busy || voiceActive}
                      onClick={() => void send('add ' + item.id, 'Add ' + item.name)}
                    >
                      {item.name}
                      <small>
                        {currency(item.price)} · {item.eta_minutes} min
                      </small>
                    </button>
                  ))}
                </div>
              )}
              {quote && (
                <div className="checkout">
                  <h3>Order preview</h3>
                  {quote.lines.map((item) => (
                    <p key={item.id}>
                      {item.quantity} × {item.name} <b>{currency(item.quantity * item.price)}</b>
                    </p>
                  ))}
                  <p>Deliver to {quote.address}</p>
                  <strong>
                    {currency(quote.total)} · {quote.eta_minutes} min
                  </strong>
                </div>
              )}
              {pending && (
                <div className="chips">
                  <button disabled={busy} onClick={() => void send('yes')}>
                    Yes, confirm
                  </button>
                  <button disabled={busy} onClick={() => void send('no')}>
                    No
                  </button>
                </div>
              )}
              {order && (
                <div className="tracking" aria-live="polite">
                  <strong>{orderLabels[order.status]}</strong>
                  <a href="#orders" className="order-history-link">
                    View orders
                  </a>
                  <p>{order.quote.lines.map((line) => line.name).join(', ')}</p>
                  <small>Order {order.order_id.slice(0, 8)}</small>
                </div>
              )}
              {busy && (
                <p className="muted" role="status">
                  Genie is working…
                </p>
              )}
              {error && (
                <p role="alert" className="error">
                  {error}
                </p>
              )}
              <div ref={bottom} />
            </div>
            <form
              className="compose"
              onSubmit={(event) => {
                event.preventDefault();
                void send(input);
              }}
            >
              <div className="composer-field">
                <input
                  ref={composer}
                  aria-label="Message Genie"
                  placeholder="Ask Genie for something to eat"
                  value={
                    voiceActive
                      ? [input.trim(), voiceDraft].filter(Boolean).join(' ').slice(0, 1000)
                      : input
                  }
                  readOnly={voiceActive}
                  maxLength={1000}
                  onChange={(e) => setInput(e.target.value)}
                />
                <VoiceInput
                  disabled={busy}
                  onActive={setVoiceActive}
                  onPreview={setVoiceDraft}
                  onTranscript={(text) => {
                    setInput((previous) =>
                      [previous.trim(), text].filter(Boolean).join(' ').slice(0, 1000),
                    );
                    setVoiceDraft('');
                    composer.current?.focus();
                  }}
                />
                <button
                  className="send-button"
                  disabled={busy || voiceActive || !input.trim()}
                  aria-label="Send message"
                  title="Send message"
                >
                  <span aria-hidden="true">↑</span>
                </button>
              </div>
            </form>
          </section>
          <aside>
            <h2>Your cart</h2>
            {cart?.lines.length ? (
              <>
                <ul>
                  {cart.lines.map((line) => (
                    <li key={line.id}>
                      <span>
                        {line.quantity} × {line.name}
                      </span>
                      <span className="cart-line-actions">
                        <b>{currency(line.quantity * line.price)}</b>
                        <button
                          type="button"
                          className="quiet"
                          disabled={busy || voiceActive}
                          aria-label={'Remove ' + line.name}
                          onClick={() => void removeCartItem(line.id)}
                        >
                          Remove
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="total">
                  <span>Total</span>
                  <b>{currency(cart.total)}</b>
                </p>
                <p className="muted">{cart.eta_minutes} min estimated delivery</p>
                <button disabled={busy} className="primary" onClick={() => void send('checkout')}>
                  Review order
                </button>
              </>
            ) : (
              <p className="muted">Your cart is empty.</p>
            )}
            {(planner || tools.length > 0) && (
              <details>
                <summary>Tool activity</summary>
                {planner && (
                  <p className="muted">
                    {planner === 'model'
                      ? 'Model-assisted planning'
                      : planner === 'fallback'
                        ? 'Built-in rules used after a model error'
                        : 'Built-in rules'}
                  </p>
                )}
                <ul>
                  {tools.map((tool, i) => (
                    <li key={i}>
                      <code>{tool.name}</code>
                      <span>{tool.status}</span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </aside>
        </main>
      )}
    </>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
