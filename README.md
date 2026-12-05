# Forever Young (`fyelan.com`)

Company website, upcoming AI product showcase, and personal homepage (`/joe`) for **Forever Young**.

## Structure

- `/` (`index.html`) — Landing page, interactive concept preview, reserved roadmap for the two upcoming ventures (**PromptPlay** & **AnimaGift**), **About Us**, **People**, and **Contact**.
- `/joe` (`joe/index.html`) — Personal homepage and printable resume for **Dongping Joe Sun**.
- `/privacy` (`privacy/index.html`) — Privacy Policy & legal notice.
- `/styles/main.css` & `/scripts/main.js` — Design system, theme toggle, clipboard helpers, and interactive preview switcher.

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
