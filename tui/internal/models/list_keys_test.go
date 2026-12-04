package models

import (
	"fmt"
	"regexp"
	"strings"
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

	resized, _ := model.Update(tea.WindowSizeMsg{Width: 80, Height: 11})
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
	model.height = 19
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

func TestPickerHeightFollowsTerminalAcrossScreens(t *testing.T) {
	state := &SharedState{Config: &config.Config{APIKeys: map[string]string{}}}
	picker := NewProviderModelSelectModel(state)

	updated, _ := picker.Update(tea.WindowSizeMsg{Width: 100, Height: 11})
	picker = updated.(ProviderModelSelectModel)
	if _, end := picker.providerWindow(); end != 5 {
		t.Fatalf("short terminal shows %d providers, want 5", end)
	}
	updated, _ = picker.Update(tea.WindowSizeMsg{Width: 100, Height: 36})
	picker = updated.(ProviderModelSelectModel)
	if _, end := picker.providerWindow(); end != len(picker.providers) || end <= 10 {
		t.Fatalf("tall terminal shows %d of %d providers", end, len(picker.providers))
	}

	updated, _ = picker.Update(providerValidationMsg{})
	picker = updated.(ProviderModelSelectModel)
	updated, _ = picker.Update(tea.KeyPressMsg{Code: 'o'})
	picker = updated.(ProviderModelSelectModel)
	updated, _ = picker.Update(tea.KeyPressMsg{Code: tea.KeyEnter})
	mode := updated.(ExecutionModeModel)
	updated, _ = mode.Update(tea.KeyPressMsg{Code: '2'})
	catalog := updated.(ProviderModelSelectModel)
	if catalog.width != 100 || catalog.height != 36 {
		t.Fatalf("catalog inherited %dx%d, want 100x36", catalog.width, catalog.height)
	}

	catalogModels := make([]bridge.Model, 40)
	for i := range catalogModels {
		catalogModels[i].ID = fmt.Sprintf("model-%02d", i)
	}
	updated, _ = catalog.Update(modelsLoadedMsg{id: catalog.modelLoadID, models: catalogModels})
	catalog = updated.(ProviderModelSelectModel)
	if view := ansi.Strip(catalog.View().Content); !strings.Contains(view, "Showing 1–27 of 40 models") {
		t.Fatalf("tall catalog did not show 27 rows:\n%s", view)
	}
	updated, _ = catalog.Update(tea.KeyPressMsg{Code: tea.KeyPgDown})
	catalog = updated.(ProviderModelSelectModel)
	requireKeycap(t, catalog, "7", "model-27")
	updated, _ = catalog.Update(tea.KeyPressMsg{Code: '7', Text: "7"})
	catalog = updated.(ProviderModelSelectModel)
	if !catalog.selectedModels["model-27"] {
		t.Fatal("number should mark the row shown in the focused group")
	}
	updated, _ = catalog.Update(tea.WindowSizeMsg{Width: 80, Height: 14})
	catalog = updated.(ProviderModelSelectModel)
	if start, end := catalog.modelWindow(); end-start != 5 || start > 27 || end <= 27 {
		t.Fatalf("short catalog window [%d, %d) should show five rows and keep focus visible", start, end)
	}
	updated, _ = catalog.Update(tea.KeyPressMsg{Code: tea.KeyEscape})
	mode = updated.(ExecutionModeModel)
	if mode.height != 14 || mode.selectedOption != 1 {
		t.Fatal("back should retain the updated terminal size and execution mode")
	}
}

func TestModelFilterAcceptsPasteAndPreservesItWhenCatalogArrives(t *testing.T) {
	model := modelSelectionFixture()
	model.loadingModels = true
	updated, _ := model.Update(tea.PasteMsg{Content: "gpt-4"})
	model = updated.(ProviderModelSelectModel)
	updated, _ = model.Update(modelsLoadedMsg{id: model.modelLoadID - 1})
	model = updated.(ProviderModelSelectModel)
	if !model.loadingModels {
		t.Fatal("an old catalog response should be ignored")
	}
	updated, _ = model.Update(modelsLoadedMsg{id: model.modelLoadID, models: model.models})
	model = updated.(ProviderModelSelectModel)
	if len(model.filteredModels) != 1 || model.filteredModels[0].ID != "openai/gpt-4" {
		t.Fatalf("paste should filter the loaded catalog, got %v", model.filteredModels)
	}
	updated, _ = model.Update(tea.KeyPressMsg{Code: tea.KeyLeft})
	model = updated.(ProviderModelSelectModel)
	if model.step != 1 || model.modelInput.Position() != len("gpt-") {
		t.Fatal("left arrow should move the cursor in the filter")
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
