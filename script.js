// Popup controller. The scraping itself lives in scraper.js, which is injected
// into the active tab's isolated world and then invoked there.

document.addEventListener("DOMContentLoaded", () => {
  const startBtn = document.getElementById("start");
  const statusEl = document.getElementById("status");

  const setStatus = (message, state = "ok") => {
    statusEl.textContent = message;
    statusEl.dataset.state = state;
  };

  startBtn.addEventListener("click", async () => {
    startBtn.disabled = true;
    setStatus("Exporting...", "pending");

    try {
      const [tab] = await chrome.tabs.query({
        active: true,
        currentWindow: true
      });

      // 1. Define the scraper in the page's isolated world (re-injecting the
      //    file is safe: scraper.js only uses function declarations and `var`).
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["scraper.js"]
      });

      // 2. Invoke it. The returned promise is awaited by executeScript, so the
      //    { count } summary comes back as injection.result.
      const [injection] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => globalThis.xBookmarkExporter.exportBookmarks()
      });

      const count = injection?.result?.count ?? 0;

      if (count > 0) {
        setStatus(`Exported ${count} post${count === 1 ? "" : "s"} to CSV.`);
      } else {
        setStatus("No posts found — open your X bookmarks page first.", "error");
      }
    } catch (error) {
      setStatus(`Failed: ${error.message}`, "error");
    } finally {
      startBtn.disabled = false;
    }
  });
});
