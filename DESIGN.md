# MyRecipes.gr — design system

## Concept: "Το πάσο" (the pass)
The pass is where a finished plate leaves the kitchen: clean steel, porcelain plates, order tickets, and
masking-tape labels on every container. The interface borrows that world and stays quiet and disciplined,
so the chef's own photos and recipes carry the colour.

**The one memorable element:** the category label is a strip of masking tape (slightly rotated, paper
texture), the same way cooks label containers. It appears on recipe tiles and at the top of a recipe.
Everything else is restrained.

## Colour (tokens in `styles.css`)
| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` porcelain | `#F4F6F2` | `#1A2419` | page |
| `--surface` plate | `#FFFFFF` | `#232F22` | panels, tiles, sheets |
| `--ink` | `#17221B` | `#EEF3EC` | text |
| `--muted` | `#5A6A5E` | `#AAB8AC` | secondary text |
| `--line` steel | `#DDE3DA` | `#3B4B39` | borders, dividers |
| `--accent` basil (logo spoon) | `#2E6B17` | `#8CCB5E` | primary actions, active states |
| `--red` tomato (logo hat) | `#B3261E` | `#FF8A7A` | allergens, alerts, destructive |
| `--tape` masking tape | `#E9DDB8` | `#4A4128` | category label only |

## Type
- **Sofia Sans Condensed** (700/800): recipe titles, page titles, big numbers (timers, prices). Compact like
  kitchen signage; fits long Greek dish names.
- **Sofia Sans** (400–700): everything else. Quantities use tabular numbers, not a monospace font.
- Scale: 13 / 15 / 17 / 20 / 26 / 34 px. Sentence case everywhere; no all-caps labels.

## Layout
- Desktop: app bar (logo · Συνταγές / Προετοιμασία / Παραγγελία tabs · Νέα συνταγή · bell · avatar),
  restaurant rail on the left, content on the right. Recipe page: ingredients panel left (sticky), method right.
- Phone: compact app bar (logo · bell · avatar), restaurants as a horizontal strip, **bottom navigation**
  (Συνταγές · Προετοιμασία · + · Παραγγελία) within thumb reach. Dialogs open as bottom sheets.
- Radius by role: 10px controls, 14px tiles/panels, 20px sheets, full for chips.

## Motion
- Responds to actions only: a short view change (160ms fade + 6px rise), sheets slide up, the star pops,
  ticked items strike through, buttons press (scale .97).
- Everything is disabled under `prefers-reduced-motion`.

## Icons
Inline SVG line icons (1.8 stroke, 20–22px), no emoji. Icon-only buttons always carry an `aria-label`.
