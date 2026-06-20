# AI Blocker Pro — Production Setup Guide

## Project structure

```
ai-blocker-pro/
├── extension/           # Chrome extension (load unpacked or submit to Web Store)
│   ├── manifest.json
│   ├── background.js
│   ├── config.js        ← update your Supabase URL + anon key here
│   ├── rules.json       # default AI blocklist
│   ├── icons/
│   └── popup/
│       ├── popup.html
│       └── popup.js
├── supabase/
│   ├── migrations/
│   │   └── 001_initial_schema.sql   # run this first
│   └── functions/
│       ├── verify-subscription/     # checks JWT + returns tier
│       ├── create-checkout/         # creates Stripe checkout session
│       └── stripe-webhook/          # syncs Stripe events → DB
└── landing/
    └── index.html                   # deploy to Netlify / Vercel
```

---

## Step 1 — Supabase

1. Create a project at https://supabase.com
2. Go to SQL Editor → paste and run `supabase/migrations/001_initial_schema.sql`
3. Note your **Project URL** and **anon key** (Settings → API)

### Deploy edge functions

```bash
npm install -g supabase
supabase login
supabase link --project-ref YOUR_PROJECT_REF

supabase functions deploy verify-subscription
supabase functions deploy create-checkout
supabase functions deploy stripe-webhook
```

### Set edge function secrets

```bash
supabase secrets set STRIPE_SECRET_KEY=sk_live_...
supabase secrets set STRIPE_PRICE_ID=price_...
supabase secrets set STRIPE_WEBHOOK_SECRET=whsec_...
supabase secrets set SITE_URL=https://yourdomain.com
```

---

## Step 2 — Stripe

1. Create account at https://stripe.com
2. Create a product: "AI Blocker Pro" → Recurring price → $4/month
3. Copy the **Price ID** (starts with `price_`)
4. Go to Developers → Webhooks → Add endpoint:
   - URL: `https://YOUR_PROJECT.supabase.co/functions/v1/stripe-webhook`
   - Events to listen for:
     - `customer.subscription.created`
     - `customer.subscription.updated`
     - `customer.subscription.deleted`
     - `invoice.payment_failed`
     - `invoice.payment_succeeded`
5. Copy the **Webhook signing secret** (starts with `whsec_`)

---

## Step 3 — Extension

1. Open `extension/config.js` and update:
   ```js
   SUPABASE_URL: "https://YOUR_PROJECT.supabase.co",
   SUPABASE_ANON_KEY: "YOUR_ANON_KEY",
   SITE_URL: "https://yourdomain.com",
   ```
2. Load unpacked in Chrome:
   - Go to `chrome://extensions`
   - Enable Developer mode
   - Click "Load unpacked" → select the `extension/` folder

### Submitting to Chrome Web Store
- Pay the one-time $5 developer fee
- Zip the `extension/` folder
- Upload at https://chrome.google.com/webstore/devconsole
- Fill in description, screenshots, privacy policy URL
- Submit for review (usually 1–3 business days)

---

## Step 4 — Landing page

Update `landing/index.html`:
- Replace all `https://chrome.google.com/webstore` links with your actual Web Store URL
- Replace `support@yourdomain.com` with your support email
- Deploy to Netlify (drag and drop the `landing/` folder) or Vercel

---

## Free vs Pro feature breakdown

| Feature | Free | Pro |
|---|---|---|
| 20 AI endpoints blocked | ✓ | ✓ |
| On/off toggle | ✓ | ✓ |
| No account needed | ✓ | — |
| Custom block rules | — | ✓ |
| Allowlist domains | — | ✓ |
| Auto-updated blocklist | — | ✓ |
| Sync across devices | — | ✓ |

---

## How subscription checks work

1. User signs up / logs in → Supabase issues a JWT
2. Extension stores JWT in `chrome.storage.local`
3. On every popup open → extension calls `verify-subscription` edge function
4. Edge function checks JWT validity + Stripe subscription status in DB
5. Returns `{ tier: "free" | "pro" }` → extension enables/disables Pro features
6. Stripe webhooks keep DB in sync when subscriptions change

---

## Env variables reference

| Variable | Where set |
|---|---|
| `STRIPE_SECRET_KEY` | Supabase secrets |
| `STRIPE_PRICE_ID` | Supabase secrets |
| `STRIPE_WEBHOOK_SECRET` | Supabase secrets |
| `SITE_URL` | Supabase secrets |
| `SUPABASE_URL` | extension/config.js |
| `SUPABASE_ANON_KEY` | extension/config.js |
