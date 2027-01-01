// Pure keyboard navigation for a horizontal tablist (APG Tabs pattern,
// automatic activation like Radix Tabs' default). Given the index of the
// currently selected tab, the tab count and a keyboard event key, returns the
// index of the tab to select and focus — or null when the key is not a
// tablist navigation key (so the caller must not preventDefault).
// ArrowLeft/ArrowRight wrap around at both ends; Home/End jump to the
// first/last tab. An out-of-range current index is treated as 0.

export const nextTabIndex = (currentIndex: number, tabCount: number, key: string): number | null => {
    if (tabCount <= 0) return null;
    const from = currentIndex >= 0 && currentIndex < tabCount ? currentIndex : 0;
    switch (key) {
        case 'ArrowLeft':
            return (from - 1 + tabCount) % tabCount;
        case 'ArrowRight':
            return (from + 1) % tabCount;
        case 'Home':
            return 0;
        case 'End':
            return tabCount - 1;
        default:
            return null;
    }
};
