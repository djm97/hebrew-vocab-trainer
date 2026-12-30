# שָׁלֹשׁ בַּיּוֹם — Daily Hebrew Vocab Trainer

Learn 3 Hebrew words a day with dual-direction spaced repetition (SM-2 for both **Hebrew → English** reading and **English → Hebrew** writing), smart *ktiv male* spelling checks, niqqud & transliteration toggles, root (*shoresh*) & letter hints, example sentences, multiple-choice quizzes, GitHub cross-device sync, and offline PWA support for iPhone.

## Use on iPhone
1. Open the GitHub Pages URL in **Safari**.
2. Tap **Share → Add to Home Screen**.
3. Everything works offline and saves progress locally in your browser (with automatic **GitHub Sync** and local JSON/CSV export under **Settings**).

## Cross-Device Sync (GitHub)
Sync your streak, review intervals, and custom words automatically between phone and computer using a private repository (`djm97/hebrew-vocab-progress`):
1. Create a [GitHub Fine-grained Personal Access Token](https://github.com/settings/personal-access-tokens/new) scoped to **Only select repositories** → `djm97/hebrew-vocab-progress`, with **Contents: Read and write**.
2. Open **Settings → GitHub Sync** on your phone and on your computer, paste the token (stored only in local browser storage), and tap **Connect & Sync**.

## Structure
- `index.html` — App shell & PWA metadata
- `styles.css` — Light/dark editorial theme
- `vocab-data.js` — Curated vocabulary dataset
- `hebrew-match.js` — Smart Hebrew spelling matcher (*ktiv male*, progressive letter hints, letter diffs)
- `ai-decode.js` — Optional Gemini AI heard-word decoder, bulk parser & duplicate detector
- `sync.js` — GitHub Contents API sync & offline conflict-merge engine
- `app.js` — Dual-direction SM-2 engine, daily queue, Write Hebrew, Heard Words Inbox, quizzes, Library CRUD & backups
- `manifest.json`, `sw.js`, `icon*.png`, `icon.svg` — iPhone PWA & offline caching
