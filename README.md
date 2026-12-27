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
│   │   ├── 002_profiles_write_access.sql
│   │   └── 003_blocklist_and_settings_sync.sql
│   ├── blocklist_starter.sql        # first online blocklist entries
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
7. Sign-ins last an hour, so the extension renews them with the refresh token

---

## Adding a site to the auto-updated blocklist

Open the `blocklist_domains` table in the Supabase Table Editor and insert a row:

- `domain`: the site name only, such as `example.com`. Subdomains are blocked too.
- `service`: the name of the AI service.

Pro users get it within about six hours, or when they open the popup if the last
check was over an hour ago. Untick `active` to stop blocking a site.

## How settings sync works

- Custom rules and the allowlist are saved to `user_settings`, one row per user.
  The on/off switch stays separate on each device.
- The extension syncs after each change, when the popup opens, and every six hours.
- Edits made on two devices are merged: additions and removals from both are kept.
- Row-level security limits people to their own row, and saving needs Pro.

