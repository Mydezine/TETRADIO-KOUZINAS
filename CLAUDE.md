# MyRecipes.gr — project rules

## Design (always)
Always use the **Frontend Design** (`anthropic-skills:frontend-design`) and **UI/UX Pro Max** (`ui-ux-pro-max:ui-ux-pro-max`) skills when creating, redesigning or modifying any part of this website.

Work as a senior UI/UX designer and creative director of a high-end digital agency. Prioritize:
- Premium and distinctive aesthetics.
- Modern, creative layouts.
- Professional typography.
- Elegant animations and micro-interactions (respect `prefers-reduced-motion`).
- A consistent design system (use the colour and type tokens in `styles.css`; extend them, don't hard-code new values).
- Mobile and desktop optimization (the app is used on phones at the kitchen station and on desktops/Macs).
- Excellent user experience.
- Avoid generic AI-generated designs.

**Never break existing functionality when improving the design.** After any visual change, re-run the browser checks for the affected flows (recipes, costing, prep list, order list, teams and team code page, sharing, kitchen mode, fiche/PDF, subscriptions, notifications, offline mode) and the English-translation sweep.

## Project notes
- Static site on GitHub Pages (`index.html`, `app.js`, `styles.css`, `i18n.js`, `sw.js`), data in Supabase (SQL in `supabase/`).
- Interface is Greek; English comes from `i18n.js` — every new visible text needs an entry there.
- Bump the `?v=` query on assets in `index.html` and the cache name in `sw.js` on every release so phones load the new version.
- Brand: MyRecipes.gr logo (`logo.png`), colours from the logo (spoon green, chef-hat red); light and dark themes.
