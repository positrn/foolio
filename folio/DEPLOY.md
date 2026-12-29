# Deploying Folio for Free (iPad Ready)

Folio requires **zero build tools, zero backend, and zero accounts**—all static files run directly from the root folder.

## Option 1: GitHub Pages (Recommended — 100% Free)
1. Push this folder (`folio`) to a GitHub repository.
2. In your GitHub repo, open **Settings → Pages**.
3. Under **Build and deployment → Source**, pick **Deploy from a branch**.
4. Select `main` and `/ (root)`, then click **Save**.
5. Open the generated `https://<username>.github.io/<repo>/` URL in **iPad Safari**.

## Option 2: Netlify Drop (Instant Drag & Drop)
1. Visit Netlify Drop (`https://app.netlify.com/drop`).
2. Drag the `folio` folder onto the page to get a free HTTPS link immediately.

## Option 3: Cloudflare Pages
1. Connect your GitHub repo in Cloudflare Pages with **Framework preset: None** and **Build output directory: `/`**.

## Installing on iPad as a Full-Screen App
1. Open your deployed HTTPS URL in **Safari on iPad**.
2. Tap the **Share** button → **Add to Home Screen**.
3. Launch **Folio** from your Home Screen — it runs full-screen without Safari's address bar and caches everything locally for offline use.
