package models

import (
	"fmt"
	"strings"
	"svelte-bench/tui/internal/components"
	"svelte-bench/tui/internal/config"
	"svelte-bench/tui/internal/styles"
	"time"

	tea "charm.land/bubbletea/v2"
	"charm.land/lipgloss/v2"
)

type validationMsg struct {
	provider string
	success  bool
	error    string
}

// APIKeyConfigModel handles API key configuration
type APIKeyConfigModel struct {
	state            *SharedState
	providers        []config.Provider
	selectedIndex    int
	editing          bool
	input            components.MaskedInput
	validating       bool
	validationStart  time.Time
	validationResult string
	saveToFile       bool
	width            int
	height           int
}

// NewAPIKeyConfigModel creates a new API key config model
func NewAPIKeyConfigModel(state *SharedState) APIKeyConfigModel {
	providers := config.AllProviders()

	// Load existing keys
	for i := range providers {
		if key, ok := state.Config.APIKeys[providers[i].EnvKey]; ok {
			providers[i].APIKey = key
		}
	}

	size := state.terminalSize()
	return APIKeyConfigModel{
		state:      state,
		providers:  providers,
		input:      components.NewMaskedInput("Enter API key", 50),
		saveToFile: true,
		width:      size.Width,
		height:     size.Height,
	}
}

func (m APIKeyConfigModel) Init() tea.Cmd {
	return nil
}

func (m APIKeyConfigModel) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	switch msg := msg.(type) {
	case tea.WindowSizeMsg:
		m.state.windowSize = msg
		m.width = msg.Width
		m.height = msg.Height
		return m, nil

	case tea.KeyPressMsg:
		if m.editing {
			switch msg.String() {
			case "esc":
				if DoubleEscapeRequestsExit() {
					return m, tea.Quit
				}
				m.editing = false
				m.input.Blur()
				return m, nil
			case "enter":
				// Save the key
				key := m.input.Value()
				if key != "" {
					// Start validation
					m.validating = true
					m.validationStart = time.Now()
					return m, m.validateKey(m.providers[m.selectedIndex], key)
				}
				m.editing = false
				m.input.Blur()
				return m, nil
			default:
				var cmd tea.Cmd
				cmd = m.input.Update(msg)
				return m, cmd
			}
		}

		key := msg.String()
		start, end := m.providerWindow()
		first, last := listKeyWindow(start, end, m.selectedIndex)
		if index, ok := listKeyIndex(key, first, last); ok {
			m.selectedIndex = index
			key = "enter"
		}
		switch key {
		case "ctrl+c":
			return m, tea.Quit
		case "esc":
			if DoubleEscapeRequestsExit() {
				return m, tea.Quit
			}

		case "up":
			if m.selectedIndex > 0 {
				m.selectedIndex--
			}

		case "down":
			if m.selectedIndex < len(m.providers)-1 {
				m.selectedIndex++
			}

		case "pgup":
			m.selectedIndex = max(0, m.selectedIndex-max(1, end-start))

		case "pgdown":
			m.selectedIndex = min(len(m.providers)-1, m.selectedIndex+max(1, end-start))

		case "enter":
			// Edit selected provider's key
			m.editing = true
			m.input.SetValue(m.providers[m.selectedIndex].APIKey)
			m.input.Focus()
			m.validationResult = ""

		case "tab", "right", "l":
			// Continue to next screen if we have at least one key
			if m.state.Config.HasAnyAPIKeys() {
				// Always save to .env file
				m.state.Config.SaveToFile = true
				m.state.Config.SaveToEnv()
				return NewExecutionModeModel(m.state), nil
			}
		}

	case validationMsg:
		m.validating = false
		if msg.success {
			m.validationResult = "VALID"
			// Save the key
			for i := range m.providers {
				if m.providers[i].EnvKey == msg.provider {
					m.providers[i].APIKey = m.input.Value()
				}
			}
			m.state.Config.APIKeys[msg.provider] = m.input.Value()
			m.editing = false
			m.input.Blur()
		} else {
			m.validationResult = "INVALID: " + msg.error
		}
		return m, nil
	}

	if m.editing && !m.validating {
		return m, m.input.Update(msg)
	}
	return m, nil
}

func (m APIKeyConfigModel) View() tea.View {
	// Editing modal
	if m.editing {
		var lines []string
		lines = append(lines, lipgloss.NewStyle().Bold(true).Render("Configure "+m.providers[m.selectedIndex].Name))
		lines = append(lines, "")
		lines = append(lines, m.input.View())
		lines = append(lines, "")

		if m.validating {
			spinner := styles.GetSpinnerFrame(m.validationStart)
			lines = append(lines, styles.CreateBoldGradient(spinner+" Validating...", styles.ProgressGradient))
		} else if m.validationResult != "" {
			if strings.HasPrefix(m.validationResult, "VALID") {
				lines = append(lines, styles.CreateBoldGradient(m.validationResult, styles.SuccessGradient))
			} else {
				lines = append(lines, styles.CreateBoldGradient(m.validationResult, styles.ErrorGradient))
			}
		}

		lines = append(lines, "", styles.HelpStyle.Render("Enter: Confirm • Esc: Cancel"))

		modal := lipgloss.NewStyle().
			Border(lipgloss.RoundedBorder()).
			BorderForeground(styles.OrangePrimary).
			Padding(0, 2).
			Render(lipgloss.JoinVertical(lipgloss.Left, lines...))

		return newView(lipgloss.NewStyle().Padding(2, 4).Render(modal))
	}

	// Provider list
	title := styles.CreateBoldGradient("API CONFIGURATION", styles.PrimaryGradient)

	var lines []string
	lines = append(lines, title, "")

	startIdx, endIdx := m.providerWindow()
	firstKey, _ := listKeyWindow(startIdx, endIdx, m.selectedIndex)

	for i := startIdx; i < endIdx; i++ {
		provider := m.providers[i]
		selected := i == m.selectedIndex

		var line string
		if provider.APIKey != "" {
			status := styles.CreateBoldGradient("VALID", styles.SuccessGradient)
			if selected {
				line = styles.CreateBoldGradient("> "+provider.Name, styles.PrimaryGradient) + " " + status
			} else {
				line = "  " + provider.Name + " " + status
			}
		} else {
			if selected {
				line = styles.CreateBoldGradient("> "+provider.Name, styles.PrimaryGradient)
			} else {
				line = "  " + provider.Name
			}
		}

		lines = append(lines, listKeycap(i-firstKey)+line)
	}

	if endIdx > startIdx && len(m.providers) > endIdx-startIdx {
		lines = append(lines, lipgloss.NewStyle().Foreground(styles.GrayDim).Render(fmt.Sprintf("Showing %d–%d of %d providers", startIdx+1, endIdx, len(m.providers))))
	}

	help := "1–0 / Enter: Edit • ↑/↓, PgUp/PgDn: Move"
	if m.state.Config.HasAnyAPIKeys() {
		help += " • Tab: Continue"
	}
	lines = append(lines, lipgloss.NewStyle().Foreground(styles.GrayDim).Render(help))

	content := lipgloss.NewStyle().Padding(1, 2).MaxWidth(m.width).MaxHeight(m.height).Render(
		lipgloss.JoinVertical(lipgloss.Left, lines...),
	)

	return newView(content)
}

func (m APIKeyConfigModel) providerWindow() (start, end int) {
	size := max(0, m.height-5)
	return listWindow(m.selectedIndex-size/2, m.selectedIndex, len(m.providers), size)
}

func (m APIKeyConfigModel) validateKey(provider config.Provider, key string) tea.Cmd {
	return func() tea.Msg {
		err := config.ValidateAPIKey(provider.Key(), key)
		if err != nil {
			return validationMsg{
				provider: provider.EnvKey,
				success:  false,
				error:    redactAPIKey(err.Error(), key),
			}
		}
		return validationMsg{
			provider: provider.EnvKey,
			success:  true,
		}
	}
}
