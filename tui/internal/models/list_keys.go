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
	return listKeyStyle.Render("["+listKeys[row:row+1]+"]") + " "
}

func listKeyIndex(key string, start, end int) (int, bool) {
	row := strings.Index(listKeys, key)
	index := start + row
	return index, len(key) == 1 && row >= 0 && index < end
}

// listWindow keeps the focused row in view and assigns at most one row per key.
func listWindow(offset, selected, count, available int) (start, end int) {
	size := min(count, len(listKeys), max(0, available))
	start = max(0, min(max(offset, selected-size+1), selected, count-size))
	return start, start + size
}
