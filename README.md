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
| Detects new AI tools by their requests | — | ✓ |
| Custom block rules | — | ✓ |
| Allowlist domains | — | ✓ |
| Auto-updated blocklist | — | ✓ |
| Sync across devices | — | ✓ |

---

## Releasing yearly and lifetime

In this order, so nobody is offered a plan that doesn't work yet:

1. **Stripe:** add a yearly price ($19.99) and a one-time price ($39.99) to the Pro product. Add `checkout.session.completed` and `charge.refunded` to the webhook's events.
2. **Secrets:** `supabase secrets set STRIPE_PRICE_ID_YEARLY=price_... STRIPE_PRICE_ID_LIFETIME=price_...`
3. **Database:** run `supabase/migrations/004_lifetime.sql`. The functions need its columns.
4. **Functions:** deploy `create-checkout`, `stripe-webhook`, `verify-subscription` and `verify-apple-iap`. Use the same JWT setting each one has now. Stripe can't send a user token, so `stripe-webhook` needs `--no-verify-jwt`.
   Also run `supabase/migrations/005_trial.sql`, and deploy `billing-portal` and `delete-account`.
   In Stripe, turn on the **customer portal** (Settings → Billing), with cancelling allowed, and the **trial ending** reminder emails.
5. **App Store Connect:** add `com.laurasedra.aiblockerpro.pro.yearly` to the existing subscription group, and `com.laurasedra.aiblockerpro.pro.lifetime` as a non-consumable. Attach both to version 1.2. On monthly and yearly, add an introductory offer: free, 3 days, new subscribers.
6. **Test** a purchase of each, then submit iPhone 1.2 and extension 2.2.0.
7. **Merge** to main when 2.2.0 is approved. That publishes the new prices on the site.

---

## How subscription checks work

1. User signs up / logs in → Supabase issues a JWT
2. Extension stores JWT in `chrome.storage.local`
3. On every popup open → extension calls `verify-subscription` edge function
4. Edge function checks JWT validity + lifetime access or subscription status in DB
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
- On iPhone and iPad the lists are edited in the app, not in Safari's menu. The app
  saves to the account, and the extension picks it up within about a minute, or when its menu opens.
- Edits made on two devices are merged: additions and removals from both are kept.
- Row-level security limits people to their own row, and saving needs Pro.

