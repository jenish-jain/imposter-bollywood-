# Imposter · Bollywood Edition

A party word game for phones. Everyone gets the secret word except the imposter, players give one clue each, then vote.

- Built-in packs: **Bollywood Movies** (~170), Bollywood Stars, Indian Street Food, Indian Places
- Add your own packs from the **Words** tab (saved in Netlify Blobs, shared across rooms)
- Room codes, live sync between phones, scoreboard
- Modes: **Classic** (imposter knows, optional category hint) and **Undercover** (imposter secretly gets a different word from the same category)

## Stack
Static `public/index.html` + one Netlify Function (`netlify/functions/api.mjs`) with room state in Netlify Blobs. Phones poll every 1.5s.

Built-in words live in `data/seed.mjs`; edit and push to change them.
