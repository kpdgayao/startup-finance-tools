# Startup Finance Toolkit

Free financial tools for startup founders in the Philippines, by IOL Inc.

Website: https://startupfinance.tools

## What is on the site

- **Fundraising:** valuation, pre- and post-money, SAFE, equity simulator and fundraising guide
- **Running the business:** startup costs, burn rate, break-even, cash flow forecast, unit economics, pricing, market sizing, financial model and MSME financial plan
- **Checks:** compliance checklist and self-assessment
- **Speaker quotation:** event organizers work out the cost of a speaking engagement from a published rate card
- **Learn:** short guides on the ideas behind the tools

Visitors don't need an account, and there is no database. Claude explains results when an API key is set.

## Stack

Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS with shadcn/ui, Recharts, the Claude API and Vitest.

## Run it

You need Node.js 22 and pnpm 10.28.2.

```bash
pnpm install
pnpm dev
```

Open http://localhost:3000. The calculators work without any settings. Put these in `.env.local` if you need them:

| Variable | What it does |
|---|---|
| `ANTHROPIC_API_KEY` | Turns on the AI features |
| `ANTHROPIC_MODEL` | Picks another Claude model |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | Checks that a visitor is human before AI use. Set both or neither. |
| `SPEAKER_CALENDAR_ICS_URL` | Private calendar feed for the speaker quotation. Treat it as a password. |
| `CLOUDFLARE_ORIGIN_TOKEN` | Proves that a request came through Cloudflare |
| `NEXT_PUBLIC_GA_ID` | Google Analytics. Needed at build time. |

## Checks

```bash
pnpm exec vitest run
pnpm lint
pnpm build
```

## Project layout

| Folder | What it holds |
|---|---|
| `app/tools/` | One folder for each tool |
| `app/learn/` | The guides |
| `app/api/` | AI and speaker calendar routes |
| `lib/calculations/` | The math, kept apart from the screens |
| `lib/speaking/` | The speaker rate card and calendar |

## Deployment

The `Dockerfile` makes a standalone production image that listens on port 3000.

## Where to read more

- [docs/speaker-quotation.md](docs/speaker-quotation.md): how to maintain the speaker quotation
- [docs/plans/](docs/plans) and [docs/superpowers/](docs/superpowers): designs and plans
