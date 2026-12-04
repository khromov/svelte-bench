package models

import (
	"fmt"
	"strings"
	"testing"

	tea "charm.land/bubbletea/v2"
	"github.com/charmbracelet/x/ansi"
)

func TestResultsViewPutsViewBenchmarksFirst(t *testing.T) {
	model := NewResultsModel(&SharedState{Provider: "openai", Model: "gpt-4o"})
	view := ansi.Strip(model.View().Content)

	viewIndex := strings.Index(view, "View benchmarks")
	runIndex := strings.Index(view, "Run another benchmark")
	if viewIndex < 0 || runIndex < 0 || viewIndex > runIndex {
		t.Fatal("completed benchmark actions should put View benchmarks first")
	}
}

func TestResultsCanPageThroughReportAndKeepActionsVisible(t *testing.T) {
	state := &SharedState{Provider: "openai", Model: "gpt-4o"}
	for i := 1; i <= 24; i++ {
		state.Results = append(state.Results, TestResult{TestName: fmt.Sprintf("test-%02d", i)})
	}
	model := NewResultsModel(state)
	updated, _ := model.Update(tea.WindowSizeMsg{Width: 80, Height: 13})
	model = updated.(ResultsModel)
	updated, _ = model.Update(tea.KeyPressMsg{Code: tea.KeyPgDown})
	model = updated.(ResultsModel)
	view := ansi.Strip(model.View().Content)
	if !strings.Contains(view, "5–8 of 24") || !strings.Contains(view, "test-08") {
		t.Fatalf("second page of the report is missing:\n%s", view)
	}
	requireKeycap(t, model, "2", "Run another benchmark")

	updated, _ = model.Update(resultsOpenedMsg{})
	opened := updated.(ResultsModel)
	if opened.resultOffset != model.resultOffset {
		t.Fatal("opening the report should preserve the current page")
	}
}
