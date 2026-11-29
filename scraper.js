// Injected into the X page's isolated world by the popup, then invoked through
// globalThis.xBookmarkExporter.exportBookmarks().
//
// Top-level `function` declarations and `var` are deliberate: this file is
// re-injected on every click, and `const`/`let` would throw
// "Identifier has already been declared" on the second run.

var XBE_MONTHS = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11
};

var XBE_CSV_COLUMNS = [
  "postUrl",
  "postDate",
  "userName",
  "userHandle",
  "postContent",
  "mediaSrcList",
  "userAvatarSrcList"
];

// Array cells (media URLs, avatar srcset entries) are joined with ", ".
var XBE_ARRAY_SEPARATOR = ", ";

// Note: innerText (not textContent) is used on purpose for post copy and
// header labels — it reflects rendered line breaks in X's whitespace-pre-wrap
// blocks, which textContent would flatten.

function xbeSleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function xbePad(n) {
  return String(n).padStart(2, "0");
}

function xbeFormatDate(date) {
  return [
    date.getFullYear(),
    xbePad(date.getMonth() + 1),
    xbePad(date.getDate())
  ].join("-");
}

// Current X renders no <time datetime>; the header only carries a label such as
// "14h", "3d", "Jan 5" or "Jan 5, 2024". Resolve it to YYYY-MM-DD.
function xbeResolvePostDate(label) {
  const text = (label || "").trim();
  if (!text) return null;

  const today = new Date();

  // Seconds / minutes / hours are always within the last 24h -> today.
  if (/^now$/i.test(text) || /^\d+\s*[smh]$/i.test(text)) {
    return xbeFormatDate(today);
  }

  // "3d" -> three days ago (setDate handles month/year rollover).
  const daysAgo = text.match(/^(\d+)\s*d$/i);
  if (daysAgo) {
    const date = new Date(today);
    date.setDate(date.getDate() - Number(daysAgo[1]));
    return xbeFormatDate(date);
  }

  return xbeResolveAbsoluteDate(text, today);
}

// "Jan 5, 2024" (month first) or "5 Jan 2024" (day first).
function xbeResolveAbsoluteDate(text, today) {
  const match =
    text.match(/^([A-Za-z]{3,})\s+(\d{1,2})(?:,\s*(\d{4}))?$/) ||
    text.match(/^(\d{1,2})\s+([A-Za-z]{3,})(?:\s+(\d{4}))?$/);
  if (!match) return null;

  const monthFirst = /^[A-Za-z]/.test(match[1]);
  const month = XBE_MONTHS[match[monthFirst ? 1 : 2].slice(0, 3).toLowerCase()];
  const day = Number(match[monthFirst ? 2 : 1]);
  const year = match[3] ? Number(match[3]) : today.getFullYear();

  if (month === undefined || day < 1 || day > 31) return null;

  const date = new Date(year, month, day);
  // Reject impossible days that Date would silently roll over ("Feb 30").
  if (date.getMonth() !== month || date.getDate() !== day) return null;
  // A year-less label like "Dec 31" seen in January is last year.
  if (!match[3] && date > today) date.setFullYear(year - 1);

  return xbeFormatDate(date);
}

// Every cell is quoted so commas, newlines and quotes inside postContent
// survive the round trip.
function xbeEscapeCell(value) {
  if (value == null) return '""';

  const text = Array.isArray(value)
    ? value.join(XBE_ARRAY_SEPARATOR)
    : String(value);

  return `"${text.replace(/"/g, '""')}"`;
}

function xbeToCSV(rows) {
  const lines = rows.map(row =>
    XBE_CSV_COLUMNS.map(column => xbeEscapeCell(row[column])).join(",")
  );

  return [XBE_CSV_COLUMNS.join(","), ...lines].join("\r\n");
}

function xbeDownloadCSV(rows, filename) {
  const csv = xbeToCSV(rows);
  // The BOM makes Excel read the file as UTF-8 (post text has emoji/math chars).
  const blob = new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);

  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();

  // Revoking too early cancels the download in some browsers.
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// Each bookmarked post is an <article>. Selecting articles (not `ul li`) avoids
// missing posts nested deeper in wrappers and avoids duplicates.
function xbeCollectArticles() {
  const scoped = [...document.querySelectorAll('#urt\\:bookmarks article')];
  if (scoped.length) return scoped;

  console.warn("[WARN] No posts under #urt:bookmarks, falling back to main article");
  return [...document.querySelectorAll("main article")];
}

// Author block: avatar, display name, handle.
function xbeGetAuthor(header, postPath) {
  const links = header ? [...header.querySelectorAll("a")] : [];
  const texts = links.map(link => link.innerText.trim());
  const avatarImg = header?.querySelector('img[src*="/profile_images/"]') ?? null;

  return {
    userAvatarSrcList: avatarImg
      ? (avatarImg.getAttribute("srcset") || avatarImg.src)
          .split(",")
          .map(entry => entry.trim().split(/\s+/)[0])
          .filter(Boolean)
      : [],
    userName:
      header?.querySelector('div[class*="font-bold"]')?.innerText.trim() ||
      texts.find(text => text && !text.startsWith("@")) ||
      null,
    userHandle:
      texts.find(text => text.startsWith("@")) ??
      (postPath ? `@${postPath.split("/")[1]}` : null)
  };
}

// Long posts are collapsed on the bookmarks page.
async function xbeExpandPost(article) {
  const showMoreBtn = [...article.querySelectorAll("button")].find(button =>
    /^show more$/i.test(button.innerText.trim())
  );

  if (!showMoreBtn) return;

  showMoreBtn.click();
  await xbeSleep(300);
}

// Returns one CSV row for a post, or null if the element is not a post.
async function xbeScrapeArticle(article) {
  // Scoped to THIS article. A bare document.querySelector here always returned
  // the first post on the page -> every result was identical.
  const header = article.querySelector('[class*="@container/post-actions"]');
  const statusLink = article.querySelector('a[href*="/status/"]');

  if (!header && !statusLink) {
    console.warn("[WARN] Skipping element that does not look like a post.");
    return null;
  }

  const postPath = statusLink?.getAttribute("href") ?? null;
  // Relative label ("14h", "3d", "Jan 5") — only used to derive postDate.
  const timeLabel = statusLink?.innerText.trim() || null;

  await xbeExpandPost(article);

  // There is no div[data-testid="tweetText"] on current X: the post text is the
  // div that carries BOTH lang and dir="auto" (the display name div has
  // dir="auto" but no lang, so it is not matched).
  const bodyEl = article.querySelector('div[lang][dir="auto"]');

  return {
    postUrl: postPath ? new URL(postPath, location.origin).href : null,
    postDate: xbeResolvePostDate(timeLabel),
    ...xbeGetAuthor(header, postPath),
    postContent: bodyEl ? bodyEl.innerText.trim() : null,
    mediaSrcList: [...article.querySelectorAll('img[src*="/media/"]')].map(
      img => img.src
    )
  };
}

function xbeBuildTimestamp(date) {
  return [
    xbePad(date.getFullYear() % 100),
    xbePad(date.getMonth() + 1),
    xbePad(date.getDate()),
    xbePad(date.getHours()),
    xbePad(date.getMinutes()),
    xbePad(date.getSeconds())
  ].join("");
}

async function xbeExportBookmarks() {
  console.log("[INFO] Exporting bookmarked posts...");

  const articles = xbeCollectArticles();
  console.log(`[INFO] Found ${articles.length} posts`);

  const results = [];
  const seenUrls = new Set();

  for (const article of articles) {
    const row = await xbeScrapeArticle(article);
    if (!row) continue;

    // The virtualized timeline can repeat nodes; keep the first occurrence.
    if (row.postUrl) {
      if (seenUrls.has(row.postUrl)) continue;
      seenUrls.add(row.postUrl);
    }

    results.push(row);
  }

  console.log("[INFO] Bookmarked posts results:", results);

  if (!results.length) {
    console.warn("[WARN] Nothing scraped, skipping CSV download.");
    return { count: 0 };
  }

  xbeDownloadCSV(results, `x_bookmarks_${xbeBuildTimestamp(new Date())}.csv`);
  console.log(`[INFO] CSV downloaded with ${results.length} rows.`);

  return { count: results.length };
}

globalThis.xBookmarkExporter = { exportBookmarks: xbeExportBookmarks };
