package models

import (
	"fmt"
	"strings"
	"svelte-bench/tui/internal/bridge"
	"svelte-bench/tui/internal/config"
	"svelte-bench/tui/internal/styles"
	"sync"
	"time"
	"unicode"

	"charm.land/bubbles/v2/textinput"
	tea "charm.land/bubbletea/v2"
	"charm.land/lipgloss/v2"
	"github.com/charmbracelet/x/ansi"
)

type modelsLoadedMsg struct {
	models []bridge.Model
	err    error
}

type providerValidationMsg struct {
	valid  map[string]bool
	errors map[string]string
}

const wrapNavigationLimit = 25

// ProviderModelSelectModel handles provider and model selection
type ProviderModelSelectModel struct {
	state             *SharedState
	providers         []config.Provider
	selectedProvider  int
	step              int // 0 = select provider, 1 = select one or more models
	modelInput        textinput.Model
	typeDigits        bool
	models            []bridge.Model
	filteredModels    []bridge.Model
	selectedModel     int
	selectedModels    map[string]bool
	loadingModels     bool
	loadingStart      time.Time
	error             string
	width             int
	height            int
	scrollOffset      int // For scrolling providers
	modelScrollOffset int // For scrolling models
	exitOnBack        bool
	validating        bool
	validated         map[string]bool
	validationErrors  map[string]string
}

// NewProviderModelSelectModel creates a new provider/model select model
func NewProviderModelSelectModel(state *SharedState) ProviderModelSelectModel {
	providers := state.Config.GetAllProvidersWithKeys()
	if state.ValidatedProviders == nil {
		state.ValidatedProviders = make(map[string]bool)
	}
	if state.ProviderValidationErrors == nil {
		state.ProviderValidationErrors = make(map[string]string)
	}

	modelInput := textinput.New()
	modelInput.Placeholder = "Search model IDs..."
	modelInput.SetWidth(60)
	modelInputStyles := modelInput.Styles()
	modelInputStyles.Focused.Prompt = lipgloss.NewStyle().Foreground(styles.OrangePrimary)
	modelInputStyles.Focused.Text = lipgloss.NewStyle().Foreground(styles.OrangePrimary)
	modelInputStyles.Blurred = modelInputStyles.Focused
	modelInput.SetStyles(modelInputStyles)

	return ProviderModelSelectModel{
		state:            state,
		providers:        providers,
		selectedProvider: 0,
		step:             0,
		modelInput:       modelInput,
		selectedModels:   make(map[string]bool),
		width:            80,
		height:           24,
		validated:        state.ValidatedProviders,
		validationErrors: state.ProviderValidationErrors,
		validating:       true,
		exitOnBack:       true,
	}
}

func NewProviderModelSelectFromConfig(cfg *config.Config) ProviderModelSelectModel {
	return NewProviderModelSelectModel(&SharedState{Config: cfg})
}

func NewProviderModelSelectFromExecution(state *SharedState) ProviderModelSelectModel {
	m := NewProviderModelSelectModel(state)
	m.exitOnBack = false
	for i, provider := range m.providers {
		if provider.Key() == state.ProviderKey {
			m.selectedProvider = i
			break
		}
	}
	return m
}

// NewModelSelectionModel creates the model-selection step for the chosen provider.
func NewModelSelectionModel(state *SharedState) ProviderModelSelectModel {
	m := NewProviderModelSelectFromExecution(state)
	m.step = 1
	for i, provider := range m.providers {
		if provider.Key() == state.ProviderKey {
			m.selectedProvider = i
			break
		}
	}
	m.modelInput.Focus()
	return m
}

func (m ProviderModelSelectModel) Init() tea.Cmd {
	if m.step == 0 {
		return m.validateConfiguredProviders()
	}
	return nil
}

func (m ProviderModelSelectModel) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	switch msg := msg.(type) {
	case tea.WindowSizeMsg:
		m.width = msg.Width
		m.height = msg.Height
		if m.width < 80 {
			m.modelInput.SetWidth(max(12, m.width-20))
		} else {
			m.modelInput.SetWidth(60)
		}
		return m, nil

	case tea.KeyPressMsg:
		key := msg.String()
		if m.step == 0 {
			start, end := m.providerWindow()
			if index, ok := listKeyIndex(key, start, end); ok {
				m.selectedProvider = index
				key = "enter"
			}
			switch key {
			case "ctrl+c":
				return m, tea.Quit
			case "esc":
				if DoubleEscapeRequestsExit() {
					return m, tea.Quit
				}
			case "left":
				if m.exitOnBack {
					return m, tea.Quit
				}
				return NewExecutionModeModel(m.state), nil
			case "up":
				if m.selectedProvider == 0 && len(m.providers) > 0 && len(m.providers) < wrapNavigationLimit {
					m.selectedProvider = len(m.providers) - 1
				} else if m.selectedProvider > 0 {
					m.selectedProvider--
				}
			case "down":
				if m.selectedProvider == len(m.providers)-1 && len(m.providers) < wrapNavigationLimit {
					m.selectedProvider = 0
				} else if m.selectedProvider < len(m.providers)-1 {
					m.selectedProvider++
				}
			case "enter":
				if len(m.providers) == 0 {
					return m, nil
				}
				provider := m.providers[m.selectedProvider]
				m.state.Provider = bridge.ConvertProviderNameToEnvKey(provider.Name)
				m.state.ProviderKey = provider.Key()
				if provider.RequiresAPIKey() && (provider.APIKey == "" || m.validationErrors[provider.Key()] != "") {
					return NewAPIKeyPromptModel(m.state, provider), nil
				}
				if m.validating && config.SupportsAPIKeyValidation(provider.Key()) && !m.validated[provider.Key()] {
					return m, nil
				}
				// Keep the flow consistent whether the key was already configured or
				// entered moments ago: choose execution mode before loading models.
				return NewExecutionModeModel(m.state), nil
			default:
				key := []rune(msg.String())
				if len(key) == 1 && unicode.IsLetter(key[0]) {
					for offset := 1; offset <= len(m.providers); offset++ {
						index := (m.selectedProvider + offset) % len(m.providers)
						name := []rune(m.providers[index].Name)
						if len(name) > 0 && unicode.ToLower(name[0]) == unicode.ToLower(key[0]) {
							m.selectedProvider = index
							break
						}
					}
				}
			}
			m.scrollOffset, _ = m.providerWindow()
		} else {
			if !m.typeDigits && !m.loadingModels && m.error == "" {
				start, end := m.modelWindow()
				if index, ok := listKeyIndex(key, start, end); ok {
					m.selectedModel = index
					key = "space"
				}
			}
			switch key {
			case "ctrl+c":
				return m, tea.Quit
			case "tab":
				m.typeDigits = !m.typeDigits
			case "esc":
				if DoubleEscapeRequestsExit() {
					return m, tea.Quit
				}
			case "left":
				// Go back to provider selection
				m.step = 0
				m.modelInput.Blur()
				m.modelInput.SetValue("")
				m.filteredModels = nil
				m.modelScrollOffset = 0
				return m, nil
			case "space":
				if len(m.filteredModels) > 0 && m.selectedModel < len(m.filteredModels) {
					id := m.filteredModels[m.selectedModel].ID
					m.selectedModels[id] = !m.selectedModels[id]
					if !m.selectedModels[id] {
						delete(m.selectedModels, id)
					}
					m.error = ""
				}
			case "enter":
				selected := m.selectedModelIDs()
				if len(selected) == 0 && len(m.filteredModels) > 0 && m.selectedModel < len(m.filteredModels) {
					selected = []string{m.filteredModels[m.selectedModel].ID}
				} else if len(selected) == 0 {
					customModel := strings.TrimSpace(m.modelInput.Value())
					if customModel != "" {
						selected = []string{customModel}
					}
				}

				if len(selected) == 0 {
					m.error = "Select at least one model"
					return m, nil
				}
				return m.startBenchmark(selected)
			case "up":
				if m.selectedModel == 0 && len(m.filteredModels) > 0 && len(m.filteredModels) < wrapNavigationLimit {
					m.selectedModel = len(m.filteredModels) - 1
				} else if m.selectedModel > 0 {
					m.selectedModel--
				}
			case "down":
				if len(m.filteredModels) > 0 && m.selectedModel == len(m.filteredModels)-1 && len(m.filteredModels) < wrapNavigationLimit {
					m.selectedModel = 0
				} else if m.selectedModel < len(m.filteredModels)-1 {
					m.selectedModel++
				}
			default:
				// Update input and filter suggestions
				var cmd tea.Cmd
				m.modelInput, cmd = m.modelInput.Update(msg)

				query := m.modelInput.Value()
				if query == "" {
					m.filteredModels = m.models
				} else {
					m.filteredModels = bridge.FuzzySearch(m.models, query)
				}
				m.selectedModel = 0
				m.modelScrollOffset = 0

				return m, cmd
			}
			m.modelScrollOffset, _ = m.modelWindow()
		}

	case modelsLoadedMsg:
		m.loadingModels = false
		if msg.err != nil {
			m.error = msg.err.Error()
		} else {
			m.models = msg.models
			m.filteredModels = msg.models
			if m.selectedModels == nil {
				m.selectedModels = make(map[string]bool)
			}
			m.selectedModel = 0
			m.modelScrollOffset = 0
			m.error = ""
		}
		return m, nil

	case providerValidationMsg:
		m.validating = false
		m.validated = msg.valid
		m.validationErrors = msg.errors
		m.state.ValidatedProviders = msg.valid
		m.state.ProviderValidationErrors = msg.errors
		return m, nil
	}

	return m, nil
}

func (m ProviderModelSelectModel) View() tea.View {
	var lines []string

	// Header
	if m.step == 0 {
		title := styles.CreateBoldGradient("SELECT PROVIDER", styles.PrimaryGradient)
		lines = append(lines, styles.SectionLabelStyle.Render("01 / PROVIDER"), title, "")
	} else {
		title := styles.CreateBoldGradient("SELECT MODELS", styles.PrimaryGradient)
		lines = append(lines, styles.SectionLabelStyle.Render("03 / MODELS"), title, "")
	}

	if m.step == 0 {
		startIdx, endIdx := m.providerWindow()

		for i := startIdx; i < endIdx; i++ {
			provider := m.providers[i]
			status := ""
			if m.validated[provider.Key()] {
				status = " ✓"
			} else if m.validationErrors[provider.Key()] != "" {
				status = " !"
			} else if provider.APIKey != "" && m.validating {
				status = " …"
			} else if provider.APIKey != "" {
				// Some providers do not expose a lightweight validation endpoint.
				// Still show that their key was loaded from configuration.
				status = " •"
			}
			keycap := listKeycap(i - startIdx)
			if i == m.selectedProvider {
				lines = append(lines, keycap+lipgloss.NewStyle().
					Foreground(styles.OrangePrimary).
					Bold(true).
					Render("> "+provider.Name+status))
			} else {
				lines = append(lines, keycap+"  "+provider.Name+status)
			}
		}

		// Show scroll indicator
		if len(m.providers) > endIdx-startIdx {
			lines = append(lines, lipgloss.NewStyle().
				Foreground(styles.GrayDim).
				Render(fmt.Sprintf("(%d/%d)", m.selectedProvider+1, len(m.providers))))
		}

		lines = append(lines, lipgloss.NewStyle().
			Foreground(styles.GrayDim).
			Render("1–0 or Enter: Select • Up/Down or letter: Navigate   ✓ Valid   • Stored   ! Invalid"))
		lines = append(lines, lipgloss.NewStyle().
			Foreground(styles.GrayDim).
			Render("Left: Back • Double Esc or Ctrl+C: Quit"))
	} else {
		// Searchable, multi-select model catalog.
		providerName := m.providers[m.selectedProvider].Name
		providerLine := lipgloss.NewStyle().Foreground(styles.GrayMedium).Render("PROVIDER  ") +
			styles.CreateBoldGradient(providerName, styles.AccentGradient)
		lines = append(lines, providerLine)
		lines = append(lines, "")

		// Input box
		inputLabel := lipgloss.NewStyle().
			Foreground(styles.GrayMedium).
			Render("FILTER  ")
		lines = append(lines, inputLabel+m.modelInput.View())
		selectedCount := len(m.selectedModels)
		selectionStatus := "No models marked — Enter runs the focused model"
		if selectedCount == 1 {
			selectionStatus = "1 model marked for this run"
		} else if selectedCount > 1 {
			selectionStatus = fmt.Sprintf("%d models marked for this run", selectedCount)
		}
		lines = append(lines, lipgloss.NewStyle().Foreground(styles.GrayDim).Render(selectionStatus), "")

		// Suggestions
		if m.loadingModels {
			spinner := styles.SpinnerFrames[int(time.Since(m.loadingStart).Milliseconds()/100)%len(styles.SpinnerFrames)]
			lines = append(lines, styles.CreateGradient(spinner+" Loading models...", styles.ProgressGradient))
		} else if m.error != "" {
			lines = append(lines, styles.CreateBoldGradient("Error: "+m.error, styles.ErrorGradient))
		} else if len(m.filteredModels) > 0 {
			suggestionsLabel := styles.CreateBoldGradient("MODEL CATALOG", styles.AccentGradient)
			lines = append(lines, suggestionsLabel)

			startIdx, endIdx := m.modelWindow()
			for i := startIdx; i < endIdx; i++ {
				keycap := listKeycap(i - startIdx)
				if m.typeDigits {
					keycap = "    "
				}
				model := m.filteredModels[i]
				lines = append(lines, keycap+m.renderModelRow(model, i == m.selectedModel))
			}

			if len(m.filteredModels) > endIdx-startIdx {
				lines = append(lines, lipgloss.NewStyle().
					Foreground(styles.GrayDim).
					Render(fmt.Sprintf("(%d/%d)", m.selectedModel+1, len(m.filteredModels))))
			}
		}

		if !m.loadingModels && m.error == "" && len(m.filteredModels) == 0 && strings.TrimSpace(m.modelInput.Value()) != "" {
			lines = append(lines, lipgloss.NewStyle().Foreground(styles.GrayMedium).
				Render("No catalog match — Enter runs this custom model ID"))
		}

		digitHelp := "1–0: Mark • Tab: Type digits"
		if m.typeDigits {
			digitHelp = "Digits: Filter • Tab: Enable number shortcuts"
		}
		lines = append(lines, lipgloss.NewStyle().Foreground(styles.GrayDim).
			Render(digitHelp+" • Type: Filter • ↑/↓: Focus • Space: Mark"))
		lines = append(lines, lipgloss.NewStyle().Foreground(styles.GrayDim).
			Render("Enter: Run marked/focused • ←: Back • Ctrl+C: Quit"))
	}

	content := lipgloss.NewStyle().
		Padding(2, 2).
		MaxWidth(m.width).
		MaxHeight(m.height).
		Render(lipgloss.JoinVertical(lipgloss.Left, lines...))

	return newView(content)
}

func (m ProviderModelSelectModel) providerWindow() (start, end int) {
	return listWindow(m.scrollOffset, m.selectedProvider, len(m.providers), m.height-8)
}

func (m ProviderModelSelectModel) modelWindow() (start, end int) {
	return listWindow(m.modelScrollOffset, m.selectedModel, len(m.filteredModels), m.height-14)
}

func (m ProviderModelSelectModel) selectedModelIDs() []string {
	selected := make([]string, 0, len(m.selectedModels))
	for _, model := range m.models {
		if m.selectedModels[model.ID] {
			selected = append(selected, model.ID)
		}
	}
	return selected
}

func (m ProviderModelSelectModel) startBenchmark(modelIDs []string) (tea.Model, tea.Cmd) {
	m.state.Provider = bridge.ConvertProviderNameToEnvKey(m.providers[m.selectedProvider].Name)
	m.state.ProviderKey = m.providers[m.selectedProvider].Key()
	m.state.Model = strings.Join(modelIDs, ",")

	if m.state.Provider == "ollama" {
		model := NewModelURLModel(m.state, modelIDs)
		return model, model.Init()
	}
	m.state.ModelURLs = nil
	model := NewBenchmarkModel(m.state)
	return model, model.Init()
}

func (m ProviderModelSelectModel) renderModelRow(model bridge.Model, focused bool) string {
	rowWidth := m.width - 12
	if rowWidth < 36 {
		rowWidth = 36
	}
	if rowWidth > 96 {
		rowWidth = 96
	}

	marker := "[ ]"
	markerColor := styles.GrayDim
	if m.selectedModels[model.ID] {
		marker = "[x]"
		markerColor = styles.OrangePrimary
	}

	date := ""
	if !model.AddedAt.IsZero() {
		date = "Added " + model.AddedAt.Format("2006-01-02")
	}
	labelWidth := rowWidth - 7
	if date != "" {
		labelWidth -= len(date) + 1
	}
	if labelWidth < 8 {
		labelWidth = 8
	}
	label := lipgloss.NewStyle().Width(labelWidth).Render(ansi.Truncate(model.ID, labelWidth, "…"))

	prefix := "  "
	foreground := styles.GrayLight
	rowStyle := lipgloss.NewStyle().Width(rowWidth).Foreground(foreground)
	if focused {
		prefix = "> "
		rowStyle = styles.SelectedRowStyle.Width(rowWidth)
	}

	content := prefix + lipgloss.NewStyle().Foreground(markerColor).Bold(true).Render(marker) + " " + label
	if date != "" {
		content += " " + lipgloss.NewStyle().Foreground(styles.GrayDim).Render(date)
	}
	return rowStyle.Render(content)
}

func (m ProviderModelSelectModel) loadModels(provider config.Provider) tea.Cmd {
	m.loadingModels = true
	m.loadingStart = time.Now()

	return func() tea.Msg {
		models, err := bridge.FetchModels(provider.Key(), provider.APIKey)
		return modelsLoadedMsg{models: models, err: err}
	}
}

func (m ProviderModelSelectModel) validateConfiguredProviders() tea.Cmd {
	return func() tea.Msg {
		valid := make(map[string]bool)
		errors := make(map[string]string)
		type result struct {
			key string
			err error
		}
		results := make(chan result, len(m.providers))
		var wg sync.WaitGroup
		for _, provider := range m.providers {
			if provider.APIKey == "" || !config.SupportsAPIKeyValidation(provider.Key()) {
				continue
			}
			wg.Add(1)
			go func(provider config.Provider) {
				defer wg.Done()
				results <- result{key: provider.Key(), err: config.ValidateAPIKey(provider.Key(), provider.APIKey)}
			}(provider)
		}
		wg.Wait()
		close(results)
		for result := range results {
			if result.err != nil {
				errors[result.key] = result.err.Error()
			} else {
				valid[result.key] = true
			}
		}
		return providerValidationMsg{valid: valid, errors: errors}
	}
}
