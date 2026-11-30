# X Bookmarks Exporter

A Chromium browser extension (Chrome, Brave, Opera) that exports your X (Twitter)
bookmarks to CSV, auto-scrolling back to any month.

<img src="popup.png" width="330" alt="The popup, with auto-scroll enabled">

## Contents

1. [What it does](#1-what-it-does)
2. [Install](#2-install)
3. [Use](#3-use)
4. [What the CSV contains](#4-what-the-csv-contains)
5. [Auto-scroll behaviour](#5-auto-scroll-behaviour)
6. [Limits and caveats](#6-limits-and-caveats)

## 1. What it does

- Reads the posts currently on your X page and writes them to a CSV file.
- Optionally scrolls the timeline for you until it reaches a month/year you
  pick, collecting every post it passes.
- Lets you choose which columns end up in the file.

Everything happens inside your browser tab. No network requests, no accounts, no
analytics.

## 2. Install

The extension is not on the Chrome Web Store, so you install it from the files
on your own computer.

1. Download the files: on the GitHub page, click **Code** → **Download ZIP**,
   then unzip it. If you use Git, clone the repository instead.
2. Open `chrome://extensions` in a new tab.
3. Turn on **Developer mode**, in the top right corner.
4. Click **Load unpacked**.
5. Pick the folder that has `manifest.json` directly inside it. That is the
   folder you got in step 1 — not the ZIP file, and not a folder above it.
6. Chrome lists the extension. Click the puzzle piece icon in the toolbar and
   pin it, so you can reach it in one click.

## 3. Use

1. Open `https://x.com/i/history` in a tab.
2. Click the extension icon.
3. Tick **Auto-scroll until** and pick a month and year, or leave it unticked to
   export only what is already on screen.
4. Untick any columns you do not want.
5. Click **Start Exporting**.

The button stays disabled on any other page, with a link to the right one.

## 4. What the CSV contains

| Column | Content |
| --- | --- |
| `post_url` | Permalink to the post |
| `post_date` | Date only, `YYYY-MM-DD` |
| `post_content` | Post text, with the line breaks X renders |
| `post_media_urls` | Image URLs, joined with `, ` |
| `user_handle` | Handle, including the `@` |
| `user_name` | Display name |
| `user_avatar_urls` | Avatar URLs, joined with `, ` |

Columns always appear in the order above, whatever order you tick them in. Ticks
reset when the popup closes.

## 5. Auto-scroll behaviour

Off by default. When you turn it on, the page scrolls down in steps until the
three oldest posts in a row belong to your chosen month or older. A single older
post in the middle of a newer run will not stop it early.

It is a stopping rule, not a filter: posts older than your month that were
already in the way are kept, not dropped.

## 6. Limits and caveats

- **Only runs on `https://x.com/i/history`.** Browsers cannot restrict host
  permissions by path, so the page is checked in code, in both the popup and the
  scraper.
- **Posts are captured while scrolling**, because X removes off-screen posts
  from the page. Scraping once at the end would only ever see one screenful.
- **Long posts are expanded first**, so `post_content` is not cut off at
  "Show more".
- **Images only.** `post_media_urls` comes from image elements, so videos and
  GIFs are not included.
- **Duplicates are dropped** by post URL.
- **If the scroll stops before your month**, X has likely hit its pagination
  limit for that session. Reload the page and retry with a nearer month. The
  scroll also gives up after 6 quiet steps or 400 total steps, and clicks X's
  inline retry cell up to 4 times before that.
- **Tested in Chrome only.** Brave, Edge, Opera and Vivaldi run the same
  extension engine, so it should work there unchanged. When installing, swap
  `chrome://extensions` for `brave://extensions` or `edge://extensions`.
- **Firefox does not work yet.** It runs Manifest V3 extensions, but unlike
  Chrome it does not grant host permissions at install, so the extension cannot
  inject the scraper until you switch the permission on by hand in
  `about:addons`. That needs a code change, not a settings change.
