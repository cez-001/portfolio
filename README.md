# Carlos E. Costa — portfolio

Static site, no build step. Open `index.html` through any static server (or host it as is).

```
index.html             page structure: hero, work, about, contact
assets/css/style.css   design (colour tokens at the top, light + dark)
assets/js/content.js   ALL portfolio entries — edit this to add/remove work
assets/js/main.js      folder tabs, lists/gallery, lightbox
```

## Adding work
Add an object to `assets/js/content.js`. Supported media: `youtube`, `image`,
`soundcloud`, `spotify`, `external`. `type` decides which folder tab it lives in
(`video`, `image`, `sound`, `songs` — tabs, colours and blurbs are in
`CATEGORIES` at the top of the same file). Set `featured: true` to make it the
big card at the top of its folder.

## Languages (EN / PT)
The toggle in the top bar switches the whole site between English and
European Portuguese. The choice is remembered, Portuguese browsers get PT by
default, and `?lang=pt` or `?lang=en` in the URL forces one.
- English text lives where it always did (`index.html`, `content.js`).
- Portuguese lives in `assets/js/i18n.js`: `UI` for the page text (matched by
  `data-i18n` keys in `index.html`) and `TEXT` for portfolio content, keyed by the
  exact English text. Anything missing from `TEXT` simply shows in English, so
  when you add or rename work in `content.js`, add its PT line there too.

## Images
Originals live in `assets/img/`; web-sized copies of the large new files
(logos, album covers, Ezequiel photos) are in `assets/img/web/` and are what the
site loads. All images live in `assets/img/` (copied from the old Weebly site, which had
resized them to ~800px). For sharper results, replace them with your original
files under the same names. New images: drop them in `assets/img/` and reference
them in `content.js` as `UP + "file.jpg"`.

`og:image` in `index.html` should become an absolute URL once the site has a domain.

## Hosting (GitHub Pages, free)
1. Create a public repository on github.com (e.g. `portfolio`).
2. Upload this folder: `git init`, `git add .`, `git commit`, `git push`
   (`.gitignore` leaves out the high-res originals and local tooling).
3. Repository → Settings → Pages → Source: "Deploy from a branch",
   Branch: `main` / root → Save. The site appears at
   `https://<username>.github.io/<repository>/` within a minute or two.
4. Optional custom domain: Settings → Pages → Custom domain, then point the
   domain's DNS at GitHub. Afterwards set `og:image` in `index.html` to the
   full URL of `assets/img/cec-banner.jpg`.

Every later change: edit, commit, push. Pages redeploys on its own.
