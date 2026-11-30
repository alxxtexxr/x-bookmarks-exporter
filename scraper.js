// Injected into the X page's isolated world by the popup, then invoked through
// globalThis.xBookmarkExporter.exportBookmarks(options).
//
// Top-level `function` declarations and `var` are deliberate: this file is
// re-injected on every click, and `const`/`let` would throw
// "Identifier has already been declared" on the second run.

// The extension is only meant to run on the bookmarks/history page. Chrome's
// host_permissions cannot express that (a path there is treated as "/*"), so
// the page is checked in code — here and again in the popup.
var XBE_ALLOWED_PATH = "/i/history";

var XBE_MONTHS = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11
};

// snake_case because these are column identifiers, not JS properties: it is
// what pandas, SQL and R expect, so no rename is needed on load. Order matches
// the popup's left stack then right stack.
var XBE_CSV_COLUMNS = [
  "post_url",
  "post_date",
  "post_content",
  "post_media_urls",
  "user_handle",
  "user_name",
  "user_avatar_urls"
];

// Array cells (media URLs, avatar srcset entries) are joined with ", ".
var XBE_ARRAY_SEPARATOR = ", ";

// Auto-scroll tuning.
var XBE_SCROLL_STEP_DELAY = 1200; // ms to wait after each scroll for new posts
var XBE_SCROLL_STALL_DELAY = 3000; // base wait once a step brings nothing new
var XBE_SCROLL_STALL_MAX_DELAY = 20000; // backoff cap while the feed is silent
var XBE_SCROLL_MAX_STEPS = 400; // hard stop
var XBE_SCROLL_STALL_LIMIT = 6; // consecutive quiet steps before giving up
var XBE_SCROLL_MAX_RETRIES = 4; // times to click X's inline retry cell
var XBE_SCROLL_NUDGE = 300; // px to back off before re-pinning to the bottom
var XBE_SCROLL_QUIET_NUDGE = 900; // bigger back-off once the feed goes quiet
// How many consecutive posts at the oldest end of the timeline must belong to
// the boundary month (or older) before the scroll stops. A single stray old
// bookmark inside a newer run must not end the export early:
//   nov, nov, oct, nov, nov -> keep scrolling
//   nov, oct, oct, oct      -> boundary reached
var XBE_MONTH_CONFIRM = 3;

// Note: innerText (not textContent) is used on purpose for post copy and
// header labels — it reflects rendered line breaks in X's whitespace-pre-wrap
// blocks, which textContent would flatten.

function xbeOnAllowedPage() {
  return (
    location.hostname === "x.com" &&
    location.pathname.startsWith(XBE_ALLOWED_PATH)
  );
}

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

// Every cell is quoted so commas, newlines and quotes inside post_content
// survive the round trip.
function xbeEscapeCell(value) {
  if (value == null) return '""';

  const text = Array.isArray(value)
    ? value.join(XBE_ARRAY_SEPARATOR)
    : String(value);

  return `"${text.replace(/"/g, '""')}"`;
}

// The popup sends whichever columns are ticked. The CSV keeps its canonical
// order regardless of UI order, and unknown keys are dropped. An empty or
// unusable selection falls back to every column rather than writing nothing.
function xbeSelectColumns(columns) {
  if (!Array.isArray(columns) || !columns.length) return XBE_CSV_COLUMNS;

  const picked = new Set(columns);
  const ordered = XBE_CSV_COLUMNS.filter(column => picked.has(column));

  return ordered.length ? ordered : XBE_CSV_COLUMNS;
}

function xbeToCSV(rows, columns = XBE_CSV_COLUMNS) {
  const lines = rows.map(row =>
    columns.map(column => xbeEscapeCell(row[column])).join(",")
  );

  return [columns.join(","), ...lines].join("\r\n");
}

function xbeDownloadCSV(rows, filename, columns = XBE_CSV_COLUMNS) {
  const csv = xbeToCSV(rows, columns);
  // The BOM makes Excel read the file as UTF-8 (post text has emoji/math chars).
  const blob = new Blob([`\ufeff${csv}`], { type: "text/csv;charset=utf-8;" });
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

  return [...document.querySelectorAll("main article")];
}

// Author block: avatar, display name, handle.
function xbeGetAuthor(header, postPath) {
  const links = header ? [...header.querySelectorAll("a")] : [];
  const texts = links.map(link => link.innerText.trim());
  const avatarImg = header?.querySelector('img[src*="/profile_images/"]') ?? null;

  return {
    user_avatar_urls: avatarImg
      ? (avatarImg.getAttribute("srcset") || avatarImg.src)
          .split(",")
          .map(entry => entry.trim().split(/\s+/)[0])
          .filter(Boolean)
      : [],
    user_name:
      header?.querySelector('div[class*="font-bold"]')?.innerText.trim() ||
      texts.find(text => text && !text.startsWith("@")) ||
      null,
    user_handle:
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
  // Relative label ("14h", "3d", "Jan 5") — only used to derive post_date.
  const timeLabel = statusLink?.innerText.trim() || null;

  await xbeExpandPost(article);

  // There is no div[data-testid="tweetText"] on current X: the post text is the
  // div that carries BOTH lang and dir="auto" (the display name div has
  // dir="auto" but no lang, so it is not matched).
  const bodyEl = article.querySelector('div[lang][dir="auto"]');

  return {
    post_url: postPath ? new URL(postPath, location.origin).href : null,
    post_date: xbeResolvePostDate(timeLabel),
    ...xbeGetAuthor(header, postPath),
    post_content: bodyEl ? bodyEl.innerText.trim() : null,
    post_media_urls: [...article.querySelectorAll('img[src*="/media/"]')].map(
      img => img.src
    )
  };
}

// YYYY-MM of a rendered post, or null when its label cannot be parsed.
function xbePostMonth(article) {
  const statusLink = article?.querySelector?.('a[href*="/status/"]');
  const date = xbeResolvePostDate(statusLink?.innerText.trim() || null);

  return date ? date.slice(0, 7) : null;
}

// Months of the oldest rendered posts, e.g. ["2026-11", "2026-10", "2026-10"].
function xbeTailMonths(articles) {
  return articles
    .slice(-XBE_MONTH_CONFIRM)
    .map(article => xbePostMonth(article));
}

// Confirmed only when the last XBE_MONTH_CONFIRM rendered posts all belong to
// the boundary month or older. "Older" counts too: a boundary month with no
// bookmarks must not stall the scroll.
function xbeReachedMonth(targetMonth) {
  const tail = xbeTailMonths(xbeCollectArticles());

  if (tail.length < XBE_MONTH_CONFIRM) return false;

  return tail.every(month => month !== null && month <= targetMonth);
}

function xbeIsScrollable(el) {
  const { overflowY } = getComputedStyle(el);

  return (
    /(auto|scroll|overlay)/.test(overflowY) &&
    el.scrollHeight > el.clientHeight + 50
  );
}

// The timeline scrolls the window on x.com; fall back to a real scroll
// container (checked via computed overflow) if the document does not move.
function xbeFindScroller() {
  const doc = document.scrollingElement;

  if (doc && doc.scrollHeight > window.innerHeight + 50) return doc;

  const candidates = [
    document.querySelector('[data-testid="primaryColumn"]'),
    document.querySelector("main"),
    document.body
  ].filter(Boolean);

  return candidates.find(xbeIsScrollable) ?? doc ?? document.documentElement;
}

// Escalating wait while the feed produces nothing: 3s, 6s, 9s … capped.
function xbeQuietDelay(quiet) {
  return Math.min(
    XBE_SCROLL_STALL_DELAY * quiet,
    XBE_SCROLL_STALL_MAX_DELAY
  );
}

// X renders an inline retry cell when pagination errors out. Clicking it resumes
// loading without losing the scroll position.
function xbeRetryButton() {
  return (
    [...document.querySelectorAll("button")].find(button =>
      /^(retry|try again|reload)$/i.test(button.innerText.trim())
    ) ?? null
  );
}

function xbeSetScrollTop(scroller, top) {
  const isDocument =
    scroller === document.scrollingElement ||
    scroller === document.body ||
    scroller === document.documentElement;

  if (isDocument) {
    window.scrollTo(0, top);
    return;
  }

  scroller.scrollTop = top;
}

// Nudges upwards first: when the page is already pinned to the bottom,
// scrollTo(bottom) is a no-op that fires no scroll event, so X's infinite
// scroll never gets triggered and the timeline looks "finished".
async function xbeScrollToBottom(scroller, nudge = XBE_SCROLL_NUDGE) {
  const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);

  xbeSetScrollTop(scroller, Math.max(0, maxTop - nudge));
  await xbeSleep(150);
  xbeSetScrollTop(scroller, maxTop);
}

// Scrolls the timeline back until the oldest rendered posts are confirmed to be
// at the boundary month, invoking onStep after every scroll so the caller can
// capture rows before X unmounts them.
async function xbeAutoScrollUntilMonth(targetMonth, onStep) {
  const scroller = xbeFindScroller();
  let lastHeight = -1;
  let quiet = 0;
  let retries = 0;

  for (let step = 1; step <= XBE_SCROLL_MAX_STEPS; step++) {
    // A bigger back-off once the feed is silent re-triggers X's sentinel more
    // reliably than pinning to the very bottom again.
    await xbeScrollToBottom(
      scroller,
      quiet > 0 ? XBE_SCROLL_QUIET_NUDGE : XBE_SCROLL_NUDGE
    );

    await xbeSleep(quiet === 0 ? XBE_SCROLL_STEP_DELAY : xbeQuietDelay(quiet));

    const added = onStep ? await onStep() : 0;

    if (xbeReachedMonth(targetMonth)) {
      console.log(`[INFO] Reached ${targetMonth} after ${step} scroll(s).`);
      return { reached: true, steps: step, reason: null, tailMonths: null };
    }

    const height = scroller.scrollHeight;

    if (height > lastHeight || added > 0) {
      quiet = 0;
      lastHeight = height;
    } else {
      quiet += 1;

      // X usually shows "Something went wrong / Retry" here instead of simply
      // ending the timeline. Clicking it is what gets past the stall.
      const retryBtn = xbeRetryButton();

      if (retryBtn && retries < XBE_SCROLL_MAX_RETRIES) {
        retries += 1;
        console.warn(
          `[WARN] Feed stalled, clicking "${retryBtn.innerText.trim()}" (${retries}/${XBE_SCROLL_MAX_RETRIES}).`
        );
        retryBtn.click();
        await xbeSleep(2000);
        quiet = 0;
      } else if (quiet >= XBE_SCROLL_STALL_LIMIT) {
        const tailMonths = xbeTailMonths(xbeCollectArticles());
        console.warn(
          `[WARN] No new posts after ${quiet} quiet scroll(s); oldest months: ${tailMonths.join(", ") || "none"}${retryBtn ? " (retry button still present)" : ""}.`
        );
        return { reached: false, steps: step, reason: "no more posts", tailMonths };
      }
    }

    if (step % 10 === 0) {
      const tail = xbeTailMonths(xbeCollectArticles()).join(", ");
      console.log(
        `[INFO] Auto-scroll step ${step}, ${targetMonth} not reached yet (oldest: ${tail || "none"}).`
      );
    }
  }

  console.warn(`[WARN] Auto-scroll hit the ${XBE_SCROLL_MAX_STEPS}-step limit.`);

  return {
    reached: false,
    steps: XBE_SCROLL_MAX_STEPS,
    reason: "step limit",
    tailMonths: xbeTailMonths(xbeCollectArticles())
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

async function xbeExportBookmarks(options) {
  if (!xbeOnAllowedPage()) {
    console.warn(`[WARN] Refusing to run outside x.com${XBE_ALLOWED_PATH}.`);
    return { count: 0, blocked: true, scroll: null };
  }

  const untilMonth = options?.untilMonth || null;
  const columns = xbeSelectColumns(options?.columns);

  console.log(
    untilMonth
      ? `[INFO] Exporting bookmarked posts, auto-scrolling back to ${untilMonth}...`
      : "[INFO] Exporting bookmarked posts..."
  );
  console.log(`[INFO] Columns: ${columns.join(", ")}`);

  if (!document.querySelector("#urt\\:bookmarks")) {
    console.warn("[WARN] No #urt:bookmarks container, falling back to main article");
  }

  const results = [];
  const seenUrls = new Set();

  // X unmounts offscreen posts, so rows must be captured while scrolling
  // instead of once at the end.
  const collectVisible = async () => {
    let added = 0;

    for (const article of xbeCollectArticles()) {
      const row = await xbeScrapeArticle(article);
      if (!row) continue;

      // The virtualized timeline can repeat nodes; keep the first occurrence.
      if (row.post_url) {
        if (seenUrls.has(row.post_url)) continue;
        seenUrls.add(row.post_url);
      }

      results.push(row);
      added += 1;
    }

    if (added) console.log(`[INFO] Collected ${results.length} posts so far.`);

    return added;
  };

  await collectVisible();

  let scroll = null;
  if (untilMonth) {
    scroll = await xbeAutoScrollUntilMonth(untilMonth, collectVisible);
  }

  // The boundary month only decides when to stop scrolling. Everything that was
  // captured is exported, including older "stray" posts that showed up before
  // the boundary was confirmed.
  console.log("[INFO] Bookmarked posts results:", results);

  if (!results.length) {
    console.warn("[WARN] Nothing scraped, skipping CSV download.");
    return { count: 0, scroll };
  }

  xbeDownloadCSV(
    results,
    `x_bookmarks_${xbeBuildTimestamp(new Date())}.csv`,
    columns
  );
  console.log(
    `[INFO] CSV downloaded with ${results.length} rows and ${columns.length} columns.`
  );

  return { count: results.length, scroll, columns: columns.length };
}

globalThis.xBookmarkExporter = { exportBookmarks: xbeExportBookmarks };
