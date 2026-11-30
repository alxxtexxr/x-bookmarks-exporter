// Popup controller. The scraping itself lives in scraper.js, which is injected
// into the active tab's isolated world and then invoked there.

document.addEventListener("DOMContentLoaded", () => {
  const startBtn = document.querySelector("#start");
  const statusEl = document.querySelector("#status");
  const autoScrollEl = document.querySelector("#autoScroll");
  const monthSelect = document.querySelector("#untilMonth");
  const yearSelect = document.querySelector("#untilYear");
  const autoScrollHint = document.querySelector("#autoScrollHint");
  const columnBoxes = [
    ...document.querySelectorAll("input[name='column']")
  ];

  // Chrome cannot restrict host_permissions by path (a path is treated as
  // "/*"), so the allowed page is enforced here and again in scraper.js.
  const ALLOWED_URL = "https://x.com/i/history";

  let activeTabAllowed = false;
  let busy = false;
  let columnErrorShown = false;

  const selectedColumns = () =>
    columnBoxes.filter(box => box.checked).map(box => box.value);

  // Three independent reasons to block the button: wrong page, no columns
  // ticked, or a run already in flight.
  const syncStartState = () => {
    startBtn.disabled = !activeTabAllowed || busy || !selectedColumns().length;
  };

  const isAllowedUrl = url =>
    typeof url === "string" && url.startsWith(ALLOWED_URL);

  const setStatus = (message, state = "ok") => {
    statusEl.textContent = message;
    statusEl.dataset.state = state;
  };

  // Same message everywhere the gate blocks, with the page as a real link so
  // it is one click (and keyboard-focusable) away instead of text to copy.
  // "notice", not "error": being on the wrong page is a hint, and red is kept
  // for actual failures.
  const setBlockedStatus = () => {
    statusEl.replaceChildren();
    statusEl.dataset.state = "notice";

    const link = document.createElement("a");
    link.href = ALLOWED_URL;
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = "x.com/i/history";

    statusEl.append("Open ", link, " to use this extension.");
  };

  const getActiveTab = async () => {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true
    });
    return tab;
  };

  // Gates the whole popup: outside x.com/i/history nothing can be exported.
  const syncGate = async () => {
    try {
      activeTabAllowed = isAllowedUrl((await getActiveTab())?.url);
    } catch {
      // No readable tab URL (e.g. a chrome:// page) -> not allowed.
      activeTabAllowed = false;
    }

    syncStartState();

    if (activeTabAllowed) {
      setStatus("");
    } else {
      setBlockedStatus();
    }
  };

  const pad = n => String(n).padStart(2, "0");
  const monthKey = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}`;

  // "2026-10" -> "October 2026"
  const monthLabel = value => {
    const [year, month] = value.split("-").map(Number);
    return new Date(year, month - 1, 1).toLocaleString(undefined, {
      month: "long",
      year: "numeric"
    });
  };

  const addOption = (select, value, label) => {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    select.append(option);
  };

  const now = new Date();
  const currentMonth = monthKey(now);

  for (let index = 0; index < 12; index += 1) {
    addOption(
      monthSelect,
      pad(index + 1),
      new Date(2000, index, 1).toLocaleString(undefined, { month: "long" })
    );
  }

  // Ten years back is plenty for a bookmark timeline.
  for (let offset = 0; offset <= 10; offset += 1) {
    const year = String(now.getFullYear() - offset);
    addOption(yearSelect, year, year);
  }

  // Default: this year + last month. In January that combination would be a
  // future month, so the actual previous calendar month is used instead
  // (December of last year) — otherwise the default would be unselectable.
  const previousMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  monthSelect.value = pad(previousMonth.getMonth() + 1);
  yearSelect.value = String(previousMonth.getFullYear());

  // This month and later cannot be a boundary: there would be nothing to
  // scroll past. They only need disabling for the current year, since the year
  // list already stops at this year.
  const syncMonthOptions = () => {
    const isCurrentYear = yearSelect.value === String(now.getFullYear());
    const currentMonthNumber = now.getMonth() + 1;
    let lastEnabled = null;

    for (const option of monthSelect.options) {
      option.disabled =
        isCurrentYear && Number(option.value) >= currentMonthNumber;

      if (!option.disabled) lastEnabled = option.value;
    }

    // Switching back to the current year can leave an invalid month selected.
    if (isCurrentYear && Number(monthSelect.value) >= currentMonthNumber) {
      monthSelect.value = lastEnabled;
    }
  };

  // Disabled selects cannot say why they are disabled (no mouse events reach
  // them), so the hint is the only thing that explains the dead picker.
  const syncAutoScrollState = () => {
    const enabled = autoScrollEl.checked;
    monthSelect.disabled = !enabled;
    yearSelect.disabled = !enabled;
    autoScrollHint.hidden = enabled;
  };

  // Unticking the last column leaves nothing to write, so the button stops and
  // says why. Any other error message (a failed export) is left alone.
  const syncColumns = () => {
    syncStartState();

    if (!activeTabAllowed) {
      setBlockedStatus();
      return;
    }

    if (selectedColumns().length) {
      if (columnErrorShown) {
        columnErrorShown = false;
        setStatus("");
      }
      return;
    }

    columnErrorShown = true;
    setStatus("Pick at least one field to export.", "error");
  };

  yearSelect.addEventListener("change", syncMonthOptions);
  autoScrollEl.addEventListener("change", syncAutoScrollState);

  for (const box of columnBoxes) box.addEventListener("change", syncColumns);

  syncMonthOptions();
  syncAutoScrollState();
  syncGate();

  startBtn.addEventListener("click", async () => {
    if (!activeTabAllowed) {
      setBlockedStatus();
      return;
    }

    const useAutoScroll = autoScrollEl.checked;
    const untilMonth = `${yearSelect.value}-${monthSelect.value}`;

    // Belt and braces: the invalid months are disabled above, but a stale
    // selection could still slip through.
    if (useAutoScroll && untilMonth >= currentMonth) {
      setStatus(`Pick a month before ${monthLabel(currentMonth)}.`, "error");
      return;
    }

    busy = true;
    startBtn.dataset.busy = "true";
    syncStartState();
    setStatus(
      useAutoScroll
        ? `Scrolling back to ${monthLabel(untilMonth)}…`
        : "Exporting…",
      "pending"
    );

    try {
      const tab = await getActiveTab();

      // 1. Define the scraper in the page's isolated world (re-injecting the
      //    file is safe: scraper.js only uses function declarations and `var`).
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["scraper.js"]
      });

      // 2. Invoke it. The returned promise is awaited by executeScript, so the
      //    { count, scroll } summary comes back as injection.result.
      const [injection] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: options => globalThis.xBookmarkExporter.exportBookmarks(options),
        args: [
          {
            untilMonth: useAutoScroll ? untilMonth : null,
            columns: selectedColumns()
          }
        ]
      });

      const { count = 0, scroll = null, blocked = false } =
        injection?.result ?? {};

      // scraper.js refuses to run off the allowed page as a second layer.
      if (blocked) {
        setBlockedStatus();
        return;
      }

      if (count === 0) {
        setStatus("No posts found — open your X bookmarks page first.", "error");
        return;
      }

      const label = `${count} post${count === 1 ? "" : "s"}`;

      if (scroll && !scroll.reached) {
        // The oldest months it saw make a stalled scroll diagnosable: "none"
        // means the labels were unparsable, not that the timeline ended.
        const tail = (scroll.tailMonths ?? []).filter(Boolean).join(", ");
        const seen = tail ? `; oldest seen: ${tail}` : "";

        setStatus(
          `Exported ${label} (auto-scroll stopped early: ${scroll.reason}${seen}).`,
          "error"
        );
        return;
      }

      setStatus(
        useAutoScroll
          ? `Exported ${label}, back to ${monthLabel(untilMonth)}.`
          : `Exported ${label} to CSV.`
      );
    } catch (error) {
      setStatus(`Failed: ${error.message}`, "error");
    } finally {
      busy = false;
      delete startBtn.dataset.busy;
      syncStartState();
    }
  });
});
