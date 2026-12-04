package models

import (
	"fmt"
	"regexp"
	"testing"

	"svelte-bench/tui/internal/bridge"
	"svelte-bench/tui/internal/config"

	tea "charm.land/bubbletea/v2"
	"github.com/charmbracelet/x/ansi"
)

func requireKeycap(t *testing.T, model tea.Model, digit, label string) {
	t.Helper()
	view := ansi.Strip(model.View().Content)
	row := regexp.MustCompile(`\[` + digit + `\][ >]*(?:\[[ x]\] )?` + regexp.QuoteMeta(label))
	if !row.MatchString(view) {
		t.Fatalf("could not find key [%s] for %q in view:\n%s", digit, label, view)
	}
}

func TestProviderNumberShortcutUsesScrolledRowsAfterResize(t *testing.T) {
	state := &SharedState{Config: &config.Config{APIKeys: map[string]string{}}}
	model := NewProviderModelSelectModel(state)
	model.selectedProvider = 12
	model.scrollOffset = 3

	resized, _ := model.Update(tea.WindowSizeMsg{Width: 80, Height: 13})
	model = resized.(ProviderModelSelectModel)
	provider := model.providers[8]
	requireKeycap(t, model, "1", provider.Name)
	requireKeycap(t, model, "5", model.providers[12].Name)
	unchanged, cmd := model.Update(tea.KeyPressMsg{Code: '0'})
	if unchanged.(ProviderModelSelectModel).selectedProvider != 12 || cmd != nil {
		t.Fatal("0 should have no provider action when fewer than ten rows are visible")
	}

	model.Update(tea.KeyPressMsg{Code: '1'})
	if state.ProviderKey != provider.Key() {
		t.Fatalf("provider selected = %q, want %q", state.ProviderKey, provider.Key())
	}
}

func TestModelNumberShortcutsMarkVisibleRowsAndAllowTypingDigits(t *testing.T) {
	model := modelSelectionFixture()
	for i := 2; i < 14; i++ {
		model.models = append(model.models, bridge.Model{ID: fmt.Sprintf("catalog/model-%02d", i)})
	}
	model.filteredModels = model.models
	model.selectedModel = 11
	model.modelScrollOffset = 2
	requireKeycap(t, model, "0", "catalog/model-11")

	updated, _ := model.Update(tea.KeyPressMsg{Code: '0', Text: "0"})
	model = updated.(ProviderModelSelectModel)
	if !model.selectedModels["catalog/model-11"] || model.modelInput.Value() != "" {
		t.Fatal("0 should mark the tenth visible row")
	}
	updated, _ = model.Update(tea.KeyPressMsg{Code: '0', Text: "0"})
	model = updated.(ProviderModelSelectModel)
	if len(model.selectedModels) != 0 {
		t.Fatal("pressing the number again should unmark the row")
	}

	updated, _ = model.Update(tea.KeyPressMsg{Code: tea.KeyTab})
	model = updated.(ProviderModelSelectModel)
	updated, _ = model.Update(tea.KeyPressMsg{Code: '4', Text: "4"})
	model = updated.(ProviderModelSelectModel)
	if model.modelInput.Value() != "4" || len(model.selectedModels) != 0 {
		t.Fatal("digits should go to the filter in numeric input mode")
	}
	updated, _ = model.Update(tea.KeyPressMsg{Code: tea.KeyTab})
	model = updated.(ProviderModelSelectModel)
	id := model.filteredModels[0].ID
	requireKeycap(t, model, "1", id)
	updated, _ = model.Update(tea.KeyPressMsg{Code: '1', Text: "1"})
	model = updated.(ProviderModelSelectModel)
	if !model.selectedModels[id] || model.modelInput.Value() != "4" {
		t.Fatal("1 should mark the first filtered row after restoring shortcuts")
	}
}

func TestNumberShortcutsActivateMenus(t *testing.T) {
	state := &SharedState{Config: &config.Config{APIKeys: map[string]string{}}}

	modes := NewExecutionModeModel(state)
	requireKeycap(t, modes, "3", "MADMAX")
	updated, _ := modes.Update(tea.KeyPressMsg{Code: '3'})
	if _, ok := updated.(ProviderModelSelectModel); !ok || !state.Madmax {
		t.Fatal("3 should select MADMAX and advance to model selection")
	}

	keys := NewAPIKeyConfigModel(state)
	requireKeycap(t, keys, "2", keys.providers[1].Name)
	updated, _ = keys.Update(tea.KeyPressMsg{Code: '2'})
	keys = updated.(APIKeyConfigModel)
	if !keys.editing || keys.selectedIndex != 1 {
		t.Fatal("2 should open the second provider's key editor")
	}
	updated, _ = keys.Update(tea.KeyPressMsg{Code: '7', Text: "7"})
	if got := updated.(APIKeyConfigModel).input.Value(); got != "7" {
		t.Fatalf("digits entered in the key editor = %q, want 7", got)
	}

	state.Results = make([]TestResult, 90)
	results := NewResultsModel(state)
	requireKeycap(t, results, "2", "Run another benchmark")
	requireKeycap(t, results, "3", "Exit")
	updated, _ = results.Update(tea.KeyPressMsg{Code: '2'})
	if _, ok := updated.(ProviderModelSelectModel); !ok {
		t.Fatal("2 should return to provider selection")
	}
}
