# שָׁלֹשׁ בַּיּוֹם — Daily Hebrew Vocab Trainer

Learn 3 Hebrew words a day with spaced repetition (SM-2), niqqud & transliteration toggles, root (*shoresh*) hints, example sentences, multiple-choice quizzes, and offline PWA support for iPhone.

## Use on iPhone
1. Open the GitHub Pages URL in **Safari**.
2. Tap **Share → Add to Home Screen**.
3. Everything works offline and saves progress locally in your browser (with JSON export/import under **Settings**).

## Structure
- `index.html` — App shell & PWA metadata
- `styles.css` — Light/dark editorial theme
- `vocab-data.js` — Curated vocabulary dataset
- `app.js` — SM-2 engine, daily queue, quizzes, Library CRUD & backups
- `manifest.json`, `sw.js`, `icon*.png`, `icon.svg` — iPhone PWA & offline caching
