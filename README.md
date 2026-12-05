# Forever Young (`fyelan.com`)

Forever Young studio website, upcoming AI product showcase, and personal homepage (`/joe`).

## Structure

- `/` (`index.html`) — Landing page, interactive concept preview, reserved roadmap for the two upcoming ventures (**PromptPlay** & **AnimaGift**), **About Us**, **People**, and **Contact**.
- `/joe` (`joe/index.html`) — Personal homepage and printable resume for **Dongping Joe Sun**.
- `/privacy` (`privacy/index.html`) — Privacy Policy & legal notice.
- `/styles/main.css` & `/scripts/main.js` — Design system, theme toggle, clipboard helpers, interactive preview switcher, and language control.
- `/scripts/i18n.js` — Shared English, Swedish, Norwegian, and Simplified Chinese language selection and translation strings.
- `/tests/i18n.test.js` — Node.js built-in tests for language selection, locale matching, translation application, and page controls.

## Language Selection

The site detects the browser's preferred language on first visit (English is the fallback). A manually selected language is saved in `localStorage` and shared across pages. Run `npm test` to check that each language pack includes every English translation key and that missing keys fall back to English.

## Optional Personalization

1. **Headshot photo**: Save a square portrait photo at `assets/joe.jpeg` and both `/` and `/joe` will display it automatically (currently falling back cleanly to the `JS` monogram).
2. **LinkedIn URL**: Uncomment and fill in your LinkedIn profile link in `joe/index.html`.

## Deploy to Cloudflare Pages

1. Push this repository to GitHub (`https://github.com/Joe2010x/Fyelan.git`).
2. In the **Cloudflare Dashboard**, go to **Workers & Pages → Create → Pages → Connect to Git**.
3. Select the `Fyelan` repository:
   - **Build command**: *(leave empty)*
   - **Build output directory**: `.` (or leave default `/`)
4. Deploy, then open **Custom domains** in the Pages project and bind `fyelan.com` (and optionally `www.fyelan.com`).
5. Once live, both `https://fyelan.com` and `https://fyelan.com/joe` will work immediately.
