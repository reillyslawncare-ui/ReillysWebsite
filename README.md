# Reilly's Tree Service website

Plain HTML and CSS. There's nothing to install or build. The site is hosted on Render and **auto-deploys**: every change saved (committed) to the `main` branch goes live in about a minute.

## Where things are

| File | What it is |
|---|---|
| `index.html` | Home page (includes the Job Photos section) |
| `services/index.html` | Services page |
| `contact/index.html` | Contact page and estimate form |
| `thanks/index.html` | Page shown after someone sends the form |
| `styles.css` | Colors, fonts and layout for every page (colors are at the top) |
| `images/` | Job photos |

The header and footer are copied into each page. If you change the phone number or a menu link, change it in all four `index.html` files.

## Editing on GitHub

1. Open the file and click the pencil icon (Edit).
2. Make your change.
3. Click **Commit changes**. Render will publish it automatically.

## Adding photos

1. Open the `images` folder, choose **Add file → Upload files**, and upload your photos.
2. To add one to the Job Photos section, copy one of the `<figure>` lines in `index.html` and change the file name and caption.

## Estimate form

The contact form sends submissions to reillys.tree.services@gmail.com through FormSubmit (formsubmit.co), which is free. The **first** submission sends a confirmation email to that inbox. Click the link in that email once, and every request after that will arrive normally.

## Google Analytics

Every page has the Google Analytics tag (ID `G-0LGQLDNQ0Y`) at the top of its `<head>`. Taps on the phone number and Text buttons are counted as `phone_call_click` and `text_click` events. If you add a new page, copy that block into it.

## Meta (Facebook) Pixel

Every page has the Meta Pixel (ID `2606222633195850`) at the top of its `<head>`. It tracks page views, counts phone/text taps as `Contact`, and counts form submissions as `Lead`. If you add a new page, copy that block into it.

## Town pages, blog and photos

- Each town has its own page in a folder named `tree-service-TOWN-tn`, and `service-areas/index.html` lists them all.
- Blog posts live in `blog/POST-NAME/index.html`. To add one, copy an existing post folder, change the text, add a card to `blog/index.html` and a line to `sitemap.xml`.
- Photos: the full-size photo goes in `images/`, and a smaller copy (800 pixels wide) with the same name goes in `images/sm/`. Pages show the small one and link to the large one.
