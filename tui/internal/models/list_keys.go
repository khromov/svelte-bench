package models

import (
	"strings"

	"svelte-bench/tui/internal/styles"

	"charm.land/lipgloss/v2"
)

const listKeys = "1234567890"

var listKeyStyle = lipgloss.NewStyle().
	Foreground(styles.OrangeLight).
	Background(styles.BgMedium).
	Bold(true)

func listKeycap(row int) string {
	if row < 0 || row >= len(listKeys) {
		return "    "
	}
	return listKeyStyle.Render("["+listKeys[row:row+1]+"]") + " "
}

func listKeyIndex(key string, start, end int) (int, bool) {
	row := strings.Index(listKeys, key)
	index := start + row
	return index, len(key) == 1 && row >= 0 && index < end
}

// listKeyWindow numbers the visible group containing the focused row.
func listKeyWindow(start, end, selected int) (int, int) {
	first := start + (selected-start)/len(listKeys)*len(listKeys)
	return first, min(first+len(listKeys), end)
}

// listWindow keeps the focused row in view.
func listWindow(offset, selected, count, available int) (start, end int) {
	size := min(count, max(0, available))
	start = max(0, min(max(offset, selected-size+1), selected, count-size))
	return start, start + size
}
