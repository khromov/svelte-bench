package models

import (
	"fmt"
	"svelte-bench/tui/internal/bridge"
	"svelte-bench/tui/internal/styles"

	tea "charm.land/bubbletea/v2"
	"charm.land/lipgloss/v2"
)

var resultsOptions = [...]string{"View benchmarks", "Run another benchmark", "Exit"}

// ResultsModel handles results display
type ResultsModel struct {
	state          *SharedState
	selectedOption int
	openingResults bool
	openError      string
	width          int
	height         int
}

type resultsOpenedMsg struct {
	err error
}

// NewResultsModel creates a new results model
func NewResultsModel(state *SharedState) ResultsModel {
	return ResultsModel{
		state:          state,
		selectedOption: 0,
		width:          80,
		height:         24,
	}
}

func (m ResultsModel) Init() tea.Cmd {
	return nil
}

func (m ResultsModel) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	switch msg := msg.(type) {
	case tea.WindowSizeMsg:
		m.width = msg.Width
		m.height = msg.Height
		return m, nil

	case tea.KeyPressMsg:
		if m.openingResults {
			return m, nil
		}
		key := msg.String()
		if index, ok := listKeyIndex(key, 0, m.visibleOptions()); ok {
			m.selectedOption = index
			key = "enter"
		}
		switch key {
		case "ctrl+c", "q":
			return m, tea.Quit
		case "esc":
			if DoubleEscapeRequestsExit() {
				return m, tea.Quit
			}
		case "left":
			model := NewProviderModelSelectModel(m.state)
			return model, model.Init()

		case "up":
			if m.selectedOption > 0 {
				m.selectedOption--
			}

		case "down":
			if m.selectedOption < len(resultsOptions)-1 {
				m.selectedOption++
			}

		case "enter":
			switch m.selectedOption {
			case 0:
				m.openingResults = true
				m.openError = ""
				return m, m.openResults()
			case 1:
				// Run another benchmark
				model := NewProviderModelSelectModel(m.state)
				return model, model.Init()
			case 2:
				// Exit
				return m, tea.Quit
			}
		}

	case resultsOpenedMsg:
		m.openingResults = false
		if msg.err != nil {
			m.openError = msg.err.Error()
			return m, nil
		}
		return NewWelcomeModel(m.state.Config), nil
	}

	return m, nil
}

func (m ResultsModel) View() tea.View {
	var lines []string

	// Title
	title := styles.CreateBoldGradient("BENCHMARK COMPLETE", styles.PrimaryGradient)

	lines = append(lines, title, "")

	// Summary
	totalTests := len(m.state.Results)
	totalPassed := 0
	avgPass := 0.0
	for _, result := range m.state.Results {
		if result.Passed {
			totalPassed++
		}
		avgPass += result.PassAtOne
	}
	if totalTests > 0 {
		avgPass /= float64(totalTests)
	}

	summary := styles.CreateGradient(
		fmt.Sprintf("%s • %s", m.state.Provider, modelRunSummary(m.state.Model)),
		styles.AccentGradient,
	)

	passColor := styles.OrangeSuccess
	if avgPass < 0.5 {
		passColor = styles.OrangeError
	} else if avgPass < 0.7 {
		passColor = styles.OrangeWarning
	}

	stats := lipgloss.NewStyle().
		Foreground(passColor).
		Bold(true).
		Render(fmt.Sprintf("Average pass@1: %.0f%% (%d/%d tests passed)", avgPass*100, totalPassed, totalTests))

	lines = append(lines, summary, stats, "")

	for i, label := range resultsOptions[:m.visibleOptions()] {
		option := "  " + label
		if m.selectedOption == i {
			option = styles.CreateBoldGradient("> "+label, styles.PrimaryGradient)
		}
		lines = append(lines, listKeycap(i)+option)
	}
	if m.openingResults {
		lines = append(lines, styles.CreateBoldGradient("Opening all results...", styles.ProgressGradient))
	} else if m.openError != "" {
		lines = append(lines, styles.CreateBoldGradient("Could not open results: "+m.openError, styles.ErrorGradient))
	}
	lines = append(lines, lipgloss.NewStyle().Foreground(styles.GrayDim).
		Render("1–3: Select • Up/Down: Navigate • Enter: Select • Left: Back • Double Esc: Quit • Q/Ctrl+C: Quit"), "")

	// Results table
	resultsHeader := styles.CreateBoldGradient("Results:", styles.AccentGradient)
	lines = append(lines, resultsHeader)

	// Count the lines above the table, the top padding, and the overflow indicator.
	maxResults := min(totalTests, max(0, m.height-len(lines)-2))
	if maxResults < totalTests {
		maxResults = max(0, maxResults-1)
	}

	for i := 0; i < maxResults; i++ {
		result := m.state.Results[i]

		// Icon
		icon := "[OK]"
		iconColor := styles.OrangeSuccess
		if !result.Passed || result.PassAtOne < 0.5 {
			icon = "[FAIL]"
			iconColor = styles.OrangeError
		} else if result.PassAtOne < 0.7 {
			icon = "!"
			iconColor = styles.OrangeWarning
		}

		iconStyled := lipgloss.NewStyle().
			Foreground(iconColor).
			Bold(true).
			Render(icon)

		// Test name
		name := lipgloss.NewStyle().Foreground(styles.GrayMedium).
			Render(fmt.Sprintf("%-15s", result.TestName))

		// Pass@1
		passColor := styles.OrangeSuccess
		if result.PassAtOne < 0.5 {
			passColor = styles.OrangeError
		} else if result.PassAtOne < 0.7 {
			passColor = styles.OrangeWarning
		}

		pass1 := lipgloss.NewStyle().
			Foreground(passColor).
			Render(fmt.Sprintf("%.0f%%", result.PassAtOne*100))

		lines = append(lines, fmt.Sprintf(" %s %s  %s", iconStyled, name, pass1))
	}

	if maxResults < len(m.state.Results) {
		remaining := len(m.state.Results) - maxResults
		lines = append(lines, lipgloss.NewStyle().
			Foreground(styles.GrayDim).
			Render(fmt.Sprintf("  ... and %d more", remaining)))
	}

	content := lipgloss.NewStyle().
		Padding(2, 2).
		MaxWidth(m.width).
		MaxHeight(m.height).
		Render(lipgloss.JoinVertical(lipgloss.Left, lines...))

	return newView(content)
}

func (m ResultsModel) visibleOptions() int {
	return min(len(resultsOptions), max(0, m.height-7))
}

func (m ResultsModel) openResults() tea.Cmd {
	return func() tea.Msg {
		return resultsOpenedMsg{err: bridge.OpenResults()}
	}
}
