package models

import (
	"fmt"
	"strings"
	"svelte-bench/tui/internal/bridge"
	"svelte-bench/tui/internal/config"
	"svelte-bench/tui/internal/styles"
	"sync"
	"unicode"

	"charm.land/bubbles/v2/textinput"
	tea "charm.land/bubbletea/v2"
	"charm.land/lipgloss/v2"
	"github.com/charmbracelet/x/ansi"
)

type modelsLoadedMsg struct {
	id     uint64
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
	modelLoadID       uint64
	error             string
	width             int
	height            int
	scrollOffset      int // For scrolling providers
	modelScrollOffset int // For scrolling models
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
	size := state.terminalSize()
	modelInput.SetWidth(min(60, max(1, size.Width-16)))
	modelInputStyles := modelInput.Styles()
	modelInputStyles.Focused.Prompt = lipgloss.NewStyle().Foreground(styles.OrangePrimary)
	modelInputStyles.Focused.Text = lipgloss.NewStyle().Foreground(styles.OrangePrimary)
	modelInputStyles.Blurred = modelInputStyles.Focused
	modelInput.SetStyles(modelInputStyles)

	selectedProvider := 0
	for i, provider := range providers {
		if provider.Key() == state.ProviderKey {
			selectedProvider = i
			break
		}
	}
	return ProviderModelSelectModel{
		state:            state,
		providers:        providers,
		selectedProvider: selectedProvider,
		step:             0,
		modelInput:       modelInput,
		selectedModels:   make(map[string]bool),
		width:            size.Width,
		height:           size.Height,
		validated:        state.ValidatedProviders,
		validationErrors: state.ProviderValidationErrors,
		validating:       true,
	}
}

func NewProviderModelSelectFromConfig(cfg *config.Config) ProviderModelSelectModel {
	return NewProviderModelSelectModel(&SharedState{Config: cfg})
}

// NewModelSelectionModel creates the model-selection step for the chosen provider.
func NewModelSelectionModel(state *SharedState) ProviderModelSelectModel {
	m := NewProviderModelSelectModel(state)
	m.step = 1
	m.loadingModels = true
	state.modelLoadID++
	m.modelLoadID = state.modelLoadID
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
		m.state.windowSize = msg
		m.width = msg.Width
		m.height = msg.Height
		m.modelInput.SetWidth(min(60, max(1, m.width-16)))
		return m, nil

	case tea.KeyPressMsg:
		key := msg.String()
		if m.step == 0 {
			start, end := m.providerWindow()
			first, last := listKeyWindow(start, end, m.selectedProvider)
			if index, ok := listKeyIndex(key, first, last); ok {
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
			case "pgup":
				m.selectedProvider = max(0, m.selectedProvider-max(1, end-start))
			case "pgdown":
				m.selectedProvider = max(0, min(len(m.providers)-1, m.selectedProvider+max(1, end-start)))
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
			start, end := m.modelWindow()
			if !m.typeDigits && !m.loadingModels && m.error == "" {
				first, last := listKeyWindow(start, end, m.selectedModel)
				if index, ok := listKeyIndex(key, first, last); ok {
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
				mode := NewExecutionModeModel(m.state)
				if m.state.Madmax {
					mode.selectedOption = 2
				} else if !m.state.Parallel {
					mode.selectedOption = 1
				}
				return mode, nil
			case "pgup":
				m.selectedModel = max(0, m.selectedModel-max(1, end-start))
			case "pgdown":
				m.selectedModel = max(0, min(len(m.filteredModels)-1, m.selectedModel+max(1, end-start)))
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
				if m.loadingModels {
					return m, nil
				}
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
				return m.updateModelFilter(msg)
			}
			m.modelScrollOffset, _ = m.modelWindow()
		}

	case tea.PasteMsg:
		if m.step == 1 {
			return m.updateModelFilter(msg)
		}

	case modelsLoadedMsg:
		if m.step != 1 || msg.id != m.modelLoadID {
			return m, nil
		}
		m.loadingModels = false
		if msg.err != nil {
			m.error = msg.err.Error()
		} else {
			m.models = msg.models
			m.filterModels()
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

func (m ProviderModelSelectModel) updateModelFilter(msg tea.Msg) (tea.Model, tea.Cmd) {
	before := m.modelInput.Value()
	var cmd tea.Cmd
	m.modelInput, cmd = m.modelInput.Update(msg)
	if m.modelInput.Value() != before {
		m.filterModels()
		m.selectedModel = 0
		m.modelScrollOffset = 0
	}
	return m, cmd
}

func (m *ProviderModelSelectModel) filterModels() {
	query := m.modelInput.Value()
	m.filteredModels = m.models
	if query != "" {
		m.filteredModels = bridge.FuzzySearch(m.models, query)
	}
}

func (m ProviderModelSelectModel) View() tea.View {
	var lines []string

	// Header
	if m.step == 0 {
		title := styles.CreateBoldGradient("SELECT PROVIDER", styles.PrimaryGradient)
		lines = append(lines, title, "")
	} else {
		title := styles.CreateBoldGradient("SELECT MODELS", styles.PrimaryGradient)
		lines = append(lines, title)
	}

	if m.step == 0 {
		startIdx, endIdx := m.providerWindow()
		firstKey, _ := listKeyWindow(startIdx, endIdx, m.selectedProvider)

		for i := startIdx; i < endIdx; i++ {
			provider := m.providers[i]
			status := ""
			if m.validated[provider.Key()] {
				status = " ✓"
			} else if m.validationErrors[provider.Key()] != "" {
				status = " !"
			} else if provider.APIKey != "" && m.validating && config.SupportsAPIKeyValidation(provider.Key()) {
				status = " …"
			} else if provider.APIKey != "" {
				// Some providers do not expose a lightweight validation endpoint.
				// Still show that their key was loaded from configuration.
				status = " •"
			}
			keycap := listKeycap(i - firstKey)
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
		if endIdx > startIdx && len(m.providers) > endIdx-startIdx {
			lines = append(lines, lipgloss.NewStyle().
				Foreground(styles.GrayDim).
				Render(fmt.Sprintf("Showing %d–%d of %d providers", startIdx+1, endIdx, len(m.providers))))
		}

		lines = append(lines, lipgloss.NewStyle().
			Foreground(styles.GrayDim).
			Render("1–0 / Enter: Select • ↑/↓, PgUp/PgDn, letter: Navigate"))
		lines = append(lines, lipgloss.NewStyle().
			Foreground(styles.GrayDim).
			Render("✓ Valid   • Stored   ! Invalid • Double Esc / Ctrl+C: Quit"))
	} else {
		// Searchable, multi-select model catalog.
		providerName := m.providers[m.selectedProvider].Name
		providerLine := lipgloss.NewStyle().Foreground(styles.GrayMedium).Render("PROVIDER  ") +
			styles.CreateBoldGradient(providerName, styles.AccentGradient)
		lines = append(lines, providerLine)

		// Input box
		inputLabel := lipgloss.NewStyle().
			Foreground(styles.GrayMedium).
			Render("FILTER  ")
		lines = append(lines, inputLabel+m.modelInput.View())
		selectedCount := len(m.selectedModels)
		selectionStatus := "Choose a model to run"
		if len(m.filteredModels) > 0 {
			selectionStatus = "Enter runs the focused model"
		}
		if selectedCount == 1 {
			selectionStatus = "1 model marked for this run"
		} else if selectedCount > 1 {
			selectionStatus = fmt.Sprintf("%d models marked for this run", selectedCount)
		}
		lines = append(lines, lipgloss.NewStyle().Foreground(styles.GrayDim).Render(selectionStatus), "")

		// Suggestions
		if m.loadingModels {
			lines = append(lines, styles.CreateGradient("Loading model catalog…", styles.ProgressGradient))
		} else if m.error != "" {
			lines = append(lines, styles.CreateBoldGradient("Could not load model catalog: "+m.error, styles.ErrorGradient))
		} else if len(m.filteredModels) > 0 {
			startIdx, endIdx := m.modelWindow()
			firstKey, _ := listKeyWindow(startIdx, endIdx, m.selectedModel)
			for i := startIdx; i < endIdx; i++ {
				keycap := listKeycap(i - firstKey)
				if m.typeDigits {
					keycap = "    "
				}
				model := m.filteredModels[i]
				lines = append(lines, keycap+m.renderModelRow(model, i == m.selectedModel))
			}

			if endIdx > startIdx && len(m.filteredModels) > endIdx-startIdx {
				lines = append(lines, lipgloss.NewStyle().
					Foreground(styles.GrayDim).
					Render(fmt.Sprintf("Showing %d–%d of %d models", startIdx+1, endIdx, len(m.filteredModels))))
			}
		}

		if !m.loadingModels && len(m.filteredModels) == 0 {
			hint := "No catalog matches. Type a model ID to run it."
			if len(m.selectedModels) == 0 && strings.TrimSpace(m.modelInput.Value()) != "" {
				hint = "No catalog match • Enter runs this custom model ID"
			}
			lines = append(lines, lipgloss.NewStyle().Foreground(styles.GrayMedium).Render(hint))
		}

		digitHelp := "1–0: Mark • Tab: Type digits"
		if m.typeDigits {
			digitHelp = "Digits: Filter • Tab: Enable number shortcuts"
		}
		lines = append(lines, lipgloss.NewStyle().Foreground(styles.GrayDim).
			Render(digitHelp+" • Space: Mark • ↑/↓, PgUp/PgDn: Move"))
		lines = append(lines, lipgloss.NewStyle().Foreground(styles.GrayDim).
			Render("Enter: Run • Esc: Back • Ctrl+C: Quit"))
	}

	content := lipgloss.NewStyle().
		Padding(1, 2).
		MaxWidth(m.width).
		MaxHeight(m.height).
		Render(lipgloss.JoinVertical(lipgloss.Left, lines...))

	return newView(content)
}

func (m ProviderModelSelectModel) providerWindow() (start, end int) {
	return listWindow(m.scrollOffset, m.selectedProvider, len(m.providers), m.height-6)
}

func (m ProviderModelSelectModel) modelWindow() (start, end int) {
	return listWindow(m.modelScrollOffset, m.selectedModel, len(m.filteredModels), m.height-9)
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
	return func() tea.Msg {
		models, err := bridge.FetchModels(provider.Key(), provider.APIKey)
		return modelsLoadedMsg{id: m.modelLoadID, models: models, err: err}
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
