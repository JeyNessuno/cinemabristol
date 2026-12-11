// Theme: follows the device setting by default; the header button lets
// visitors override it, and that choice is remembered on this device.
// Loaded in <head> so the right theme is set before the page paints.
(function () {
    var STORAGE_KEY = "cinema-bristol-theme";
    var media = window.matchMedia("(prefers-color-scheme: light)");

    function storedTheme() {
        try {
            var value = window.localStorage.getItem(STORAGE_KEY);
            return value === "light" || value === "dark" ? value : null;
        } catch (e) {
            return null;
        }
    }

    function currentTheme() {
        return document.documentElement.dataset.theme ||
            (media.matches ? "light" : "dark");
    }

    function updateButton() {
        var button = document.querySelector(".theme-toggle");
        if (!button) return;
        var isLight = currentTheme() === "light";
        button.textContent = isLight ? "🌙 Scuro" : "☀️ Chiaro";
        button.setAttribute(
            "aria-label",
            isLight ? "Passa al tema scuro" : "Passa al tema chiaro"
        );
        button.setAttribute("aria-pressed", String(isLight));
    }

    function applyTheme(theme) {
        document.documentElement.dataset.theme = theme;
        document.documentElement.style.colorScheme = theme;
        var meta = document.querySelector('meta[name="theme-color"]');
        if (meta) meta.setAttribute("content", theme === "light" ? "#f5f5f7" : "#000000");
        updateButton();
    }

    // A saved choice wins; otherwise leave data-theme unset and let the
    // prefers-color-scheme rules in styles.css follow the device.
    var saved = storedTheme();
    if (saved) applyTheme(saved);

    document.addEventListener("DOMContentLoaded", function () {
        updateButton();
        var button = document.querySelector(".theme-toggle");
        if (!button) return;
        button.addEventListener("click", function () {
            var next = currentTheme() === "light" ? "dark" : "light";
            try {
                window.localStorage.setItem(STORAGE_KEY, next);
            } catch (e) { /* private mode: theme still applies for this visit */ }
            applyTheme(next);
        });
    });

    // Keep following the device until the visitor makes their own choice.
    media.addEventListener("change", function () {
        if (!storedTheme()) {
            delete document.documentElement.dataset.theme;
            document.documentElement.style.colorScheme = "";
            var meta = document.querySelector('meta[name="theme-color"]');
            if (meta) meta.setAttribute("content", media.matches ? "#f5f5f7" : "#000000");
            updateButton();
        }
    });

    // Sync the choice across open tabs.
    window.addEventListener("storage", function (event) {
        if (event.key === STORAGE_KEY &&
            (event.newValue === "light" || event.newValue === "dark")) {
            applyTheme(event.newValue);
        }
    });
})();
