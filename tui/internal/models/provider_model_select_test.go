package models

import (
	"strings"
	"testing"
	"time"

	"svelte-bench/tui/internal/bridge"
	"svelte-bench/tui/internal/config"

	tea "charm.land/bubbletea/v2"
)

func modelSelectionFixture() ProviderModelSelectModel {
	state := &SharedState{
		Config:      &config.Config{APIKeys: map[string]string{"OPENROUTER_API_KEY": "test-key"}},
		ProviderKey: "OPENROUTER_API_KEY",
	}
	model := NewModelSelectionModel(state)
	model.loadingModels = false
	model.models = []bridge.Model{
		{ID: "openai/gpt-4"},
		{ID: "anthropic/claude-sonnet-4"},
	}
	model.filteredModels = model.models
	return model
}

func TestModelSelectionMarksMultipleModelsAndRunsThemInCatalogOrder(t *testing.T) {
	model := modelSelectionFixture()

	updated, _ := model.Update(tea.KeyPressMsg{Code: tea.KeySpace})
	model = updated.(ProviderModelSelectModel)
	updated, _ = model.Update(tea.KeyPressMsg{Code: tea.KeyDown})
	model = updated.(ProviderModelSelectModel)
	updated, _ = model.Update(tea.KeyPressMsg{Code: tea.KeySpace})
	model = updated.(ProviderModelSelectModel)

	updated, _ = model.Update(tea.KeyPressMsg{Code: tea.KeyEnter})
	if _, ok := updated.(BenchmarkModel); !ok {
		t.Fatalf("enter should start a benchmark, got %T", updated)
	}
	if got, want := model.state.Model, "openai/gpt-4,anthropic/claude-sonnet-4"; got != want {
		t.Fatalf("expected comma-separated selected models %q, got %q", want, got)
	}
}

func TestModelSelectionKeepsMarksWhileFiltering(t *testing.T) {
	model := modelSelectionFixture()
	model.selectedModels[model.models[0].ID] = true
	model.modelInput.SetValue("claude")
	model.filteredModels = bridge.FuzzySearch(model.models, model.modelInput.Value())

	if got := model.selectedModelIDs(); len(got) != 1 || got[0] != "openai/gpt-4" {
		t.Fatalf("filtering should preserve marked models, got %#v", got)
	}
}

func TestOpenRouterModelRowShowsCatalogDate(t *testing.T) {
	model := modelSelectionFixture()
	model.width = 90
	row := model.renderModelRow(bridge.Model{
		ID:      "openai/gpt-4",
		AddedAt: time.Date(2023, time.August, 24, 0, 0, 0, 0, time.UTC),
	}, true)

	if !strings.Contains(row, "Added 2023-08-24") {
		t.Fatalf("expected OpenRouter catalog date in row, got %q", row)
	}
}

func TestZAICodingPlanSharesCredentialsAndKeepsItsSelection(t *testing.T) {
	state := &SharedState{
		Config:                   &config.Config{APIKeys: map[string]string{"Z_AI_API_KEY": "shared-key"}},
		ValidatedProviders:       map[string]bool{config.ZAICodingProviderKey: true},
		ProviderValidationErrors: map[string]string{"Z_AI_API_KEY": "standard endpoint failed"},
	}
	model := NewProviderModelSelectModel(state)
	for i, provider := range model.providers {
		if provider.Name == "Z.ai (Coding Plan)" {
			model.selectedProvider = i
			break
		}
	}

	updated, _ := model.Update(tea.KeyPressMsg{Code: tea.KeyEnter})
	if _, ok := updated.(ExecutionModeModel); !ok {
		t.Fatalf("Coding Plan should advance with the shared key, got %T", updated)
	}
	if state.Provider != "zai-coding" || state.ProviderKey != config.ZAICodingProviderKey {
		t.Fatalf("unexpected Coding Plan selection: %q, %q", state.Provider, state.ProviderKey)
	}
	model = NewModelSelectionModel(state)
	provider := model.providers[model.selectedProvider]
	if provider.Name != "Z.ai (Coding Plan)" || provider.APIKey != "shared-key" {
		t.Fatal("model selection should keep the Coding Plan provider and shared key")
	}
}

func TestSelectingOllamaSkipsTheAPIKeyPrompt(t *testing.T) {
	model := NewProviderModelSelectModel(&SharedState{Config: &config.Config{APIKeys: map[string]string{}}})
	model.validating = false
	for i, provider := range model.providers {
		if provider.EnvKey == config.OllamaEnvKey {
			model.selectedProvider = i
		}
	}

	updated, _ := model.Update(tea.KeyPressMsg{Code: tea.KeyEnter})
	if _, ok := updated.(ExecutionModeModel); !ok {
		t.Fatalf("Ollama should go straight to execution mode, got %T", updated)
	}
	if got := model.state.Provider; got != "ollama" {
		t.Fatalf("expected benchmark provider ollama, got %q", got)
	}
}

func TestModelRowOmitsUnknownDate(t *testing.T) {
	model := modelSelectionFixture()
	model.width = 90
	row := model.renderModelRow(bridge.Model{ID: "kimi-k3.1-pro"}, false)
	if strings.Contains(row, "Added") || strings.Contains(row, "0001-") {
		t.Fatalf("unknown date should be omitted, got %q", row)
	}
}

func TestProviderLetterNavigationCyclesAndScrolls(t *testing.T) {
	model := NewProviderModelSelectModel(&SharedState{Config: &config.Config{APIKeys: map[string]string{}}})
	model.providers = []config.Provider{{Name: "Alpha"}, {Name: "Beta"}, {Name: "Bravo"}, {Name: "Charlie"}, {Name: "Delta"}, {Name: "Echo"}, {Name: "Breeze"}}
	model.height = 11
	for _, tc := range []struct {
		key  rune
		want int
	}{{'b', 1}, {'B', 2}, {'b', 6}, {'b', 1}, {'z', 1}} {
		updated, _ := model.Update(tea.KeyPressMsg{Code: tc.key})
		model = updated.(ProviderModelSelectModel)
		if model.selectedProvider != tc.want {
			t.Fatalf("key %q: got %d, want %d", tc.key, model.selectedProvider, tc.want)
		}
		if model.selectedProvider < model.scrollOffset || model.selectedProvider >= model.scrollOffset+5 {
			t.Fatalf("selected provider %d outside viewport starting at %d", model.selectedProvider, model.scrollOffset)
		}
	}
}
