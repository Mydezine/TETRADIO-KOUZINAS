// Supabase Edge Function "billing": subscriptions with Stripe.
//  - POST {action:"checkout", plan, period}  (signed-in user) → Stripe Checkout link
//  - POST {action:"portal"}                  (signed-in user) → Stripe customer portal link
//  - POST {action:"setup"} + x-setup-token    → creates the products, prices and webhook once
//  - Stripe webhooks (stripe-signature header) → updates public.subscriptions
// Needs the secret STRIPE_SECRET_KEY. Verify JWT must be OFF (the function checks the user itself).

const STRIPE_VERSION = "2024-06-20";
const APP_URL = "https://mydezine.github.io/TETRADIO-KOUZINAS/";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const STRIPE_KEY = Deno.env.get("STRIPE_SECRET_KEY") ?? "";

// Prices include VAT (24%). lookup_key → product and price.
const CATALOG: Record<string, { product: string; name: string; amount: number; interval?: "month" | "year" }> = {
  pro_month: { product: "pro", name: "MyRecipes.gr Pro", amount: 399, interval: "month" },
  pro_year: { product: "pro", name: "MyRecipes.gr Pro", amount: 2900, interval: "year" },
  kitchen_month: { product: "kitchen", name: "MyRecipes.gr Κουζίνα", amount: 1900, interval: "month" },
  season_once: { product: "season", name: "MyRecipes.gr Σεζόν (Απρίλιος–Οκτώβριος)", amount: 9900 },
};

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });

// ---------- helpers ----------
function form(obj: Record<string, unknown>, prefix = "", out: string[] = []): string {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((x, i) => typeof x === "object" ? form(x as Record<string, unknown>, `${key}[${i}]`, out) : out.push(`${encodeURIComponent(`${key}[${i}]`)}=${encodeURIComponent(String(x))}`));
    else if (typeof v === "object") form(v as Record<string, unknown>, key, out);
    else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
  }
  return out.join("&");
}
async function stripe(method: string, path: string, body?: Record<string, unknown>) {
  const res = await fetch(`https://api.stripe.com/v1/${path}`, {
    method,
    headers: { Authorization: `Bearer ${STRIPE_KEY}`, "Stripe-Version": STRIPE_VERSION, "Content-Type": "application/x-www-form-urlencoded" },
    body: body ? form(body) : undefined,
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`stripe ${path}: ${json?.error?.message ?? res.status}`);
  return json;
}
const dbHeaders = (): Record<string, string> => SERVICE_KEY.startsWith("eyJ")
  ? { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json" }
  : { apikey: SERVICE_KEY, "Content-Type": "application/json" };
async function db(method: string, path: string, body?: unknown, prefer?: string) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { method, headers: prefer ? { ...dbHeaders(), Prefer: prefer } : dbHeaders(), body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error(`db ${path}: ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json().catch(() => null);
}
async function secret(name: string): Promise<string | null> {
  const rows = await db("GET", `billing_secrets?name=eq.${name}&select=value`);
  return rows?.[0]?.value ?? null;
}
const setSecret = (name: string, value: string) => db("POST", "billing_secrets?on_conflict=name", { name, value }, "resolution=merge-duplicates");
async function priceId(lookup: string): Promise<string | null> {
  const rows = await db("GET", `billing_prices?lookup_key=eq.${lookup}&select=price_id`);
  return rows?.[0]?.price_id ?? null;
}

// ---------- one-time setup: products, prices, webhook, portal ----------
async function setup() {
  const done: string[] = [];
  const products: Record<string, string> = {};
  for (const [lookup, c] of Object.entries(CATALOG)) {
    if (await priceId(lookup)) continue;
    const found = await stripe("GET", `prices?lookup_keys[]=${lookup}&active=true`);
    let pid = found.data?.[0]?.id;
    if (!pid) {
      if (!products[c.product]) {
        const p = await stripe("POST", "products", { name: c.name, metadata: { app: "myrecipes", plan: c.product } });
        products[c.product] = p.id;
      }
      const price = await stripe("POST", "prices", {
        product: products[c.product], currency: "eur", unit_amount: c.amount, lookup_key: lookup, tax_behavior: "inclusive",
        ...(c.interval ? { recurring: { interval: c.interval } } : {}),
      });
      pid = price.id;
    }
    await db("POST", "billing_prices?on_conflict=lookup_key", { lookup_key: lookup, price_id: pid }, "resolution=merge-duplicates");
    done.push(lookup);
  }
  if (!(await secret("webhook_secret"))) {
    const wh = await stripe("POST", "webhook_endpoints", {
      url: `${SUPABASE_URL}/functions/v1/billing`, api_version: STRIPE_VERSION,
      enabled_events: ["checkout.session.completed", "customer.subscription.updated", "customer.subscription.deleted"],
    });
    await setSecret("webhook_secret", wh.secret);
    done.push("webhook");
  }
  if (!(await secret("portal_config"))) {
    const cfg = await stripe("POST", "billing_portal/configurations", {
      business_profile: { headline: "MyRecipes.gr" },
      features: { invoice_history: { enabled: true }, payment_method_update: { enabled: true }, subscription_cancel: { enabled: true, mode: "at_period_end" } },
    });
    await setSecret("portal_config", cfg.id);
    done.push("portal");
  }
  return done;
}

// ---------- users ----------
async function currentUser(req: Request) {
  const auth = req.headers.get("authorization") ?? "";
  const apikey = req.headers.get("apikey") ?? "";
  if (!auth.startsWith("Bearer ")) return null;
  const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { authorization: auth, apikey } });
  return r.ok ? await r.json() : null;
}
async function subscriptionRow(uid: string) {
  const rows = await db("GET", `subscriptions?user_id=eq.${uid}&select=*`);
  return rows?.[0] ?? null;
}
async function customerFor(user: { id: string; email: string }) {
  const row = await subscriptionRow(user.id);
  if (row?.stripe_customer_id) return row.stripe_customer_id as string;
  const c = await stripe("POST", "customers", { email: user.email, metadata: { user_id: user.id } });
  if (row) await db("PATCH", `subscriptions?user_id=eq.${user.id}`, { stripe_customer_id: c.id });
  else await db("POST", "subscriptions", { user_id: user.id, plan: "free", status: "active", stripe_customer_id: c.id });
  return c.id as string;
}

// ---------- webhook ----------
async function verifySignature(payload: string, header: string, whSecret: string) {
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=", 2) as [string, string]));
  const t = parts["t"];
  const sigs = header.split(",").filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
  if (!t || !sigs.length || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(whSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${payload}`)));
  const hex = Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
  return sigs.some((s) => s.length === hex.length && [...s].every((ch, i) => ch === hex[i]));
}
const seasonEnd = () => { const now = new Date(); const y = now.getUTCMonth() >= 10 ? now.getUTCFullYear() + 1 : now.getUTCFullYear(); return new Date(Date.UTC(y, 9, 31, 23, 59, 59)).toISOString(); };
async function saveSub(uid: string, fields: Record<string, unknown>) {
  await db("POST", "subscriptions?on_conflict=user_id", { user_id: uid, granted_by_admin: false, updated_at: new Date().toISOString(), ...fields }, "resolution=merge-duplicates");
}
async function webhook(req: Request) {
  const payload = await req.text();
  const whSecret = await secret("webhook_secret");
  if (!whSecret || !(await verifySignature(payload, req.headers.get("stripe-signature") ?? "", whSecret))) return reply({ error: "bad_signature" }, 400);
  const event = JSON.parse(payload);
  const obj = event.data?.object ?? {};
  if (event.type === "checkout.session.completed") {
    const uid = obj.client_reference_id || obj.metadata?.user_id;
    const plan = obj.metadata?.plan;
    if (!uid || !plan) return reply({ ok: true, skipped: true });
    if (obj.mode === "payment") {
      await saveSub(uid, { plan: "season", status: "active", period_end: seasonEnd(), stripe_customer_id: obj.customer ?? null });
    } else if (obj.subscription) {
      const sub = await stripe("GET", `subscriptions/${obj.subscription}`);
      await saveSub(uid, { plan, status: sub.status, period_end: new Date(sub.current_period_end * 1000).toISOString(), stripe_customer_id: obj.customer, stripe_subscription_id: sub.id });
    }
  } else if (event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
    const uid = obj.metadata?.user_id;
    if (!uid) return reply({ ok: true, skipped: true });
    const ended = event.type === "customer.subscription.deleted" || ["canceled", "unpaid", "incomplete_expired"].includes(obj.status);
    await saveSub(uid, ended
      ? { plan: "free", status: "active", period_end: null, stripe_subscription_id: null }
      : { plan: obj.metadata?.plan ?? "pro", status: obj.status, period_end: new Date(obj.current_period_end * 1000).toISOString(), stripe_subscription_id: obj.id });
  }
  return reply({ ok: true });
}

// ---------- entry ----------
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ error: "method_not_allowed" }, 405);
  if (!STRIPE_KEY) return reply({ error: "not_configured" }, 503);
  try {
    if (req.headers.get("stripe-signature")) return await webhook(req);

    const body = await req.json().catch(() => ({}));
    if (body.action === "setup") {
      const token = await secret("setup_token");
      if (!token || req.headers.get("x-setup-token") !== token) return reply({ error: "not_allowed" }, 403);
      return reply({ ok: true, created: await setup() });
    }

    const user = await currentUser(req);
    if (!user) return reply({ error: "not_signed_in" }, 401);
    await setup();

    if (body.action === "checkout") {
      const lookup = body.plan === "pro" ? (body.period === "year" ? "pro_year" : "pro_month") : body.plan === "kitchen" ? "kitchen_month" : body.plan === "season" ? "season_once" : null;
      if (!lookup) return reply({ error: "bad_plan" }, 400);
      const price = await priceId(lookup);
      const customer = await customerFor(user);
      const plan = CATALOG[lookup].product;
      const recurring = !!CATALOG[lookup].interval;
      const session = await stripe("POST", "checkout/sessions", {
        mode: recurring ? "subscription" : "payment",
        customer, client_reference_id: user.id, locale: "el", allow_promotion_codes: true,
        line_items: [{ price, quantity: 1 }],
        metadata: { user_id: user.id, plan },
        ...(recurring ? { subscription_data: { metadata: { user_id: user.id, plan } } } : { invoice_creation: { enabled: true } }),
        success_url: `${APP_URL}?billing=success`, cancel_url: `${APP_URL}?billing=cancel`,
      });
      return reply({ url: session.url });
    }

    if (body.action === "portal") {
      const row = await subscriptionRow(user.id);
      if (!row?.stripe_customer_id) return reply({ error: "no_customer" }, 400);
      const session = await stripe("POST", "billing_portal/sessions", { customer: row.stripe_customer_id, return_url: APP_URL, configuration: (await secret("portal_config")) ?? undefined });
      return reply({ url: session.url });
    }
    return reply({ error: "bad_request" }, 400);
  } catch (e) {
    console.error(e);
    return reply({ error: "server_error" }, 500);
  }
});
