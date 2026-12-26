# AI Blocker Pro — Production Setup Guide

## Project structure

```
ai-blocker-pro/
├── extension/           # Chrome extension 
│   ├── manifest.json
│   ├── background.js
│   ├── config.js        
│   ├── rules.json       
│   ├── icons/
│   └── popup/
│       ├── popup.html
│       └── popup.js
├── supabase/
│   ├── migrations/
│   │   ├── 001_initial_schema.sql
│   │   └── 002_profiles_write_access.sql
│   └── functions/
│       ├── verify-subscription/     # checks JWT + returns tier
│       ├── create-checkout/         # creates Stripe checkout session
│       └── stripe-webhook/          # syncs Stripe events → DB
└── landing/
    └── index.html                   # deploy to Netlify / Vercel
```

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

