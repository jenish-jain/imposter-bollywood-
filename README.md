# Imposter · Bollywood Edition

A party word game for phones. Everyone gets the secret word except the imposter, players give one clue each, then vote.

- Built-in packs: **Bollywood Movies** (~170), Bollywood Stars, Indian Street Food, Indian Places
- Add your own packs from the **Words** tab (saved in Netlify Blobs, shared across rooms)
- Room codes, live sync between phones, scoreboard
- Modes: **Classic** (imposter knows, optional category hint) and **Undercover** (imposter secretly gets a different word from the same category)

## How to play
1. One person opens **https://imposter-bollywood.netlify.app** → enters name → **Create a new room**.
2. Tap **Share invite link** and send it on WhatsApp. Friends open it, enter a name, and join (3+ players).
3. Host picks categories, mode and number of imposters → **Start round**.
4. Everyone taps the card to see their word privately. The imposter sees 🕵️ instead (or a different word in Undercover mode).
5. Starting with the player shown, go around the circle: each person says **one word/short clue**. Do 1–2 laps.
6. Host taps **Start voting**. Everyone votes on their phone; results show automatically.
7. Scoring: imposter caught → +1 to everyone else; imposter escapes → +2 to the imposter. Host taps **Next round**.

Add your own titles anytime from the **📝 Words** tab (one per line; new category names create new packs).

## Deploy
Pushes to `main` deploy via GitHub Actions (`.github/workflows/deploy.yml`). One-time setup: add a repo secret `NETLIFY_AUTH_TOKEN` (Netlify → User settings → Applications → Personal access tokens).

## Stack
Static `public/index.html` + one Netlify Function (`netlify/functions/api.mjs`) with room state in Netlify Blobs. Phones poll every 1.5s.

Built-in words live in `data/seed.mjs`; edit and push to change them.
