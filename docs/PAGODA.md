# How the pagoda site works

## Files
- `app/page.tsx` shows `components/Pagoda.tsx`.
- `components/Pagoda.tsx` puts the starting HTML on the page (`components/pagoda-markup.ts`), then loads 4 scripts in order: Babylon.js and Anime.js from jsDelivr, then `public/pagoda/content.js`, then `public/pagoda/pagoda.js`.
- `public/pagoda/pagoda.js` is the whole 3D site and the editor page (plain browser JavaScript, not React).
- `app/pagoda.css` is all the styles.
- `public/pagoda/img/` holds the built-in pictures.

## Content (the CMS)
- On the main page, press Ctrl + 8 (backup: Ctrl + Shift + 8). On a phone, tap the small scroll at the top left and write 郭.
- Edits are kept in that one browser until you publish them.
- **Publish (recommended):** in the editor, press **Connect GitHub** and paste a fine-grained token that can only write to this repo (Contents: read and write). From then on **Save changes** also commits `content/content.json` to `master` through the GitHub API. GitHub Actions rebuilds and deploys, so the change is live everywhere in about 3 minutes. The token stays in that browser only. If publishing fails, the edit is still saved in the browser and **Publish now** retries.
- After publishing from the website, run `git pull` on your laptop before changing code, so your copy has the new `content.json`.
- **Export (backup):** Export gives `content.json`. Put it at `content/content.json` and commit it.
- `scripts/content-to-js.mjs` runs by itself before `npm run dev` and `npm run build`. It turns `content/content.json` into `public/pagoda/content.js` and saves its pictures as `public/pagoda/img/c-*.png/jpg`. Those made files are in `.gitignore`.
- No `content/content.json`? The site uses the content built into `pagoda.js`.
- After a new `content.json` goes live, older edits saved in your browser are cleared automatically.

## Not real security
The Ctrl + 8 and 郭 doors are hidden, not locked. Anyone can open the editor, but without your GitHub token their edits only change their own browser. The token is the real lock: keep it only in your own browser, give it access to this one repo only, and set an expiry date. If it ever leaks, delete it on GitHub (Settings > Developer settings > Personal access tokens) and make a new one.
