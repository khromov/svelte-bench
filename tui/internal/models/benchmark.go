package models

import (
	"fmt"
	"image/color"
	"strings"
	"svelte-bench/tui/internal/bridge"
	"svelte-bench/tui/internal/styles"
	"time"

	tea "charm.land/bubbletea/v2"
	"charm.land/lipgloss/v2"
)

type benchmarkStartMsg struct{}
type benchmarkEventMsg bridge.BenchmarkEvent
type benchmarkCompleteMsg struct{}
type benchmarkErrorMsg struct{ err error }

// BenchmarkModel handles benchmark execution
type BenchmarkModel struct {
	state         *SharedState
	tests         map[string]*TestResult
	testOrder     []string
	startTime     time.Time
	running       bool
	totalSamples  int
	currentCount  int
	providerError string
	startedTests  bool
	startupRetry  bridge.BenchmarkEvent
	width         int
	height        int
	frame         int // For animations
	eventChan     chan bridge.BenchmarkEvent
	modelCount    int
	progress      map[string]int
	completed     map[string]bool
	scoreTotals   map[string]float64
	scoreCounts   map[string]int
}

// NewBenchmarkModel creates a new benchmark model
func NewBenchmarkModel(state *SharedState) BenchmarkModel {
	// Initialize tests
	testNames := []string{
		"hello-world", "counter", "derived", "derived-by",
		"each", "effect", "props", "snippets", "inspect",
	}

	modelIDs := selectedModelIDs(state.Model)
	modelCount := len(modelIDs)
	if modelCount == 0 {
		modelCount = 1
	}
	samplesPerTest := 0
	for _, modelID := range modelIDs {
		if strings.HasPrefix(modelID, "o1-pro") {
			samplesPerTest++
		} else {
			samplesPerTest += 10
		}
	}
	if samplesPerTest == 0 {
		samplesPerTest = 10
	}

	tests := make(map[string]*TestResult)
	for _, name := range testNames {
		tests[name] = &TestResult{
			TestName: name,
			Total:    samplesPerTest,
			Current:  0,
			Status:   StatusQueued,
		}
	}

	size := state.terminalSize()
	return BenchmarkModel{
		state:        state,
		tests:        tests,
		testOrder:    testNames,
		totalSamples: len(testNames) * samplesPerTest,
		running:      false,
		width:        size.Width,
		height:       size.Height,
		eventChan:    make(chan bridge.BenchmarkEvent, 1024),
		modelCount:   modelCount,
		progress:     make(map[string]int),
		completed:    make(map[string]bool),
		scoreTotals:  make(map[string]float64),
		scoreCounts:  make(map[string]int),
	}
}

func (m BenchmarkModel) Init() tea.Cmd {
	return tea.Batch(
		m.runBenchmark(),
		m.waitForEvent(),
	)
}

// waitForEvent waits for events from the benchmark runner
func (m BenchmarkModel) waitForEvent() tea.Cmd {
	return func() tea.Msg {
		event, ok := <-m.eventChan
		if !ok {
			// Channel closed, benchmark complete
			return benchmarkCompleteMsg{}
		}
		return benchmarkEventMsg(event)
	}
}

func (m BenchmarkModel) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	switch msg := msg.(type) {
	case tea.WindowSizeMsg:
		m.state.windowSize = msg
		m.width = msg.Width
		m.height = msg.Height
		return m, nil

	case tea.KeyPressMsg:
		switch msg.String() {
		case "ctrl+c":
			return m, tea.Quit
		case "esc":
			if DoubleEscapeRequestsExit() {
				return m, tea.Quit
			}
		}
		// Ignore navigation and other keys during a run. In particular, do not
		// schedule another animation tick for each repeated arrow-key event.
		return m, nil

	case benchmarkStartMsg:
		if !m.running {
			m.running = true
			m.startTime = time.Now()
		}
		return m, m.tickCmd()

	case benchmarkEventMsg:
		event := bridge.BenchmarkEvent(msg)
		m.handleEvent(event)
		// The animation tick reschedules itself when it fires. Starting another
		// tick here for every benchmark event would create concurrent timers and
		// make the animation speed up as sample events arrive.
		return m, m.waitForEvent()

	case benchmarkErrorMsg:
		m.running = false
		m.state.Error = msg.err.Error()
		return m, nil

	case benchmarkCompleteMsg:
		if m.state.Error != "" {
			// Keep the user on the benchmark screen so an execution error or an
			// incomplete run is visible instead of presenting partial results as
			// a successful completion.
			m.running = false
			return m, nil
		}
		m.running = false
		m.state.Completed = true
		return NewResultsModel(m.state), nil

	default:
		// Tick for animations
		if _, ok := msg.(time.Time); ok {
			m.frame++
			return m, m.tickCmd()
		}
		return m, nil
	}
}

func (m BenchmarkModel) View() tea.View {
	var diagnostics []string
	if m.state.Error != "" {
		diagnostics = append(diagnostics, m.renderError("Error: "+m.state.Error))
	}
	if m.providerError != "" && (m.state.Error == "" || !strings.Contains(m.providerError, m.state.Error)) {
		diagnostics = append(diagnostics, m.renderError("Provider: "+m.providerError))
	}
	fixedRows := 15
	for _, diagnostic := range diagnostics {
		fixedRows += lipgloss.Height(diagnostic)
	}
	maxTestsShown := m.height - fixedRows
	if maxTestsShown < 1 {
		maxTestsShown = 1
	}
	if maxTestsShown > len(m.testOrder) {
		maxTestsShown = len(m.testOrder)
	}

	var sections []string

	// Header - compact
	mode := "Sequential samples"
	if m.state.Parallel {
		mode = "Parallel samples"
	} else if m.state.Madmax {
		mode = "MADMAX: parallel categories + samples"
	}

	title := styles.CreateBoldGradient("BENCHMARK RUNNING", styles.PrimaryGradient)

	info := lipgloss.NewStyle().
		Foreground(styles.GrayMedium).
		Render(fmt.Sprintf("%s • %s • %s", m.state.Provider, modelRunSummary(m.state.Model), mode))

	sections = append(sections, title, info, "")
	sections = append(sections, diagnostics...)

	// Overall progress - compact
	barWidth := m.width - 20
	if barWidth > 56 {
		barWidth = 56
	}
	if barWidth < 16 {
		barWidth = 16
	}

	percent := 0
	if m.totalSamples > 0 {
		percent = int((float64(m.currentCount) / float64(m.totalSamples)) * 100)
	}

	progressLabel := styles.CreateGradient(
		fmt.Sprintf("Overall progress: %d%% • %d/%d samples", percent, m.currentCount, m.totalSamples),
		styles.ProgressGradient,
	)

	// Keep the rest of the UI on the normal animation clock while making only
	// the progress-bar highlight travel three times faster.
	animatedBar := styles.RenderAnimatedProgressBar(m.currentCount, m.totalSamples, barWidth, m.frame*3)

	sections = append(sections, progressLabel, animatedBar, "")
	sections = append(sections, m.renderActiveSummary(), "")

	// Tests - scrollable
	testsHeader := styles.CreateBoldGradient("TEST PROGRESS", styles.AccentGradient)

	sections = append(sections, testsHeader)

	for i := 0; i < maxTestsShown && i < len(m.testOrder); i++ {
		test := m.tests[m.testOrder[i]]
		sections = append(sections, m.renderTest(test))
	}

	if maxTestsShown < len(m.testOrder) {
		remaining := len(m.testOrder) - maxTestsShown
		sections = append(sections, lipgloss.NewStyle().
			Foreground(styles.GrayDim).
			Render(fmt.Sprintf("  ... and %d more tests", remaining)))
	}

	// Stats - compact
	var elapsed time.Duration
	var elapsedStr string
	var stats string

	if m.running && !m.startTime.IsZero() {
		elapsed = time.Since(m.startTime)
		elapsedStr = formatDuration(elapsed)

		stats = fmt.Sprintf("Elapsed: %s", elapsedStr)
	} else {
		stats = "Starting..."
	}

	sections = append(sections, lipgloss.NewStyle().
		Foreground(styles.GrayMedium).
		Render(stats))
	sections = append(sections, m.renderOverallScore())

	// Help
	sections = append(sections, "")
	sections = append(sections, lipgloss.NewStyle().
		Foreground(styles.GrayDim).
		Render("Ctrl+C: Cancel"))

	content := lipgloss.NewStyle().
		Padding(1, 2).
		MaxWidth(m.width).
		MaxHeight(m.height).
		Render(lipgloss.JoinVertical(lipgloss.Left, sections...))

	return newView(content)
}

func (m BenchmarkModel) renderError(message string) string {
	return lipgloss.NewStyle().Width(max(1, m.width-4)).
		Foreground(styles.GrayLight).Bold(true).Render(message)
}

func (m *BenchmarkModel) renderTest(test *TestResult) string {
	var icon string
	var iconColor color.Color

	switch test.Status {
	case StatusCompleted, StatusFailed:
		if test.Current >= test.Total {
			icon = "Done"
			iconColor = styles.OrangeSuccess
		} else {
			icon = "x"
			iconColor = styles.OrangeError
		}
	case StatusRunning:
		icon = styles.SpinnerFrames[(m.frame/4)%len(styles.SpinnerFrames)]
		iconColor = styles.OrangePrimary
	case StatusRateLimit:
		icon = "~"
		iconColor = styles.OrangeWarning
	default:
		icon = "-"
		iconColor = styles.GrayDim
	}

	iconStyled := lipgloss.NewStyle().
		Width(5).
		Align(lipgloss.Right).
		Foreground(iconColor).
		Bold(true).
		Render(icon)

	// Test name
	nameColor := styles.GrayMedium
	if test.Status == StatusRunning {
		nameColor = styles.OrangePrimary
	} else if test.Status == StatusCompleted {
		nameColor = styles.GrayDim
	}

	nameStyle := lipgloss.NewStyle().
		Width(15).
		Foreground(nameColor)
	name := nameStyle.Render(test.TestName)

	// Mini progress bar
	miniBar := styles.RenderProgressBar(test.Current, test.Total, 12)

	// Progress text
	progressText := lipgloss.NewStyle().
		Width(5).
		Align(lipgloss.Right).
		Render(styles.CreateGradient(fmt.Sprintf("%2d/%d", test.Current, test.Total), styles.ProgressGradient))

	// Status or result
	statusText := ""
	if test.Status == StatusRateLimit {
		statusText = lipgloss.NewStyle().
			Width(5).
			Align(lipgloss.Right).
			Foreground(styles.OrangeWarning).
			Render(fmt.Sprintf("~%ds", test.RetryAfter))
	}

	if (test.Status == StatusCompleted || test.Status == StatusFailed) && test.Current >= test.Total {
		statusText = lipgloss.NewStyle().
			Width(5).
			Align(lipgloss.Right).
			Foreground(scoreColor(test.PassAtOne)).
			Render(fmt.Sprintf("%.0f%%", test.PassAtOne*100))
	}

	if statusText == "" {
		statusText = lipgloss.NewStyle().Width(5).Render("")
	}

	return fmt.Sprintf(" %s %s %s %s %s", iconStyled, name, miniBar, progressText, statusText)
}

func (m BenchmarkModel) renderOverallScore() string {
	completed := 0
	totalScore := 0.0
	for _, name := range m.testOrder {
		test := m.tests[name]
		if (test.Status == StatusCompleted || test.Status == StatusFailed) && test.Current >= test.Total {
			completed++
			totalScore += test.PassAtOne
		}
	}

	if completed == 0 {
		return lipgloss.NewStyle().
			Foreground(styles.GrayDim).
			Render(fmt.Sprintf("Overall score: -- (%d/%d tests complete)", completed, len(m.testOrder)))
	}

	overall := totalScore / float64(completed)
	return lipgloss.NewStyle().
		Foreground(scoreColor(overall)).
		Bold(true).
		Render(fmt.Sprintf("Overall score: %.0f%% (%d/%d tests complete)", overall*100, completed, len(m.testOrder)))
}

func scoreColor(score float64) color.Color {
	if score < 0.5 {
		return styles.OrangeError
	}
	if score < 0.7 {
		return styles.OrangeWarning
	}
	return styles.OrangeSuccess
}

func (m BenchmarkModel) renderActiveSummary() string {
	label := "Preparing next test..."
	switch {
	case m.state.Error != "":
		label = "Benchmark stopped"
	case m.startupRetry.RetryAttempt > 0 && !m.startedTests:
		label = fmt.Sprintf("Model validation retry %d • %ds backoff", m.startupRetry.RetryAttempt, m.startupRetry.RetryAfter)
		if m.startupRetry.Error != "" {
			label += " • " + m.startupRetry.Error
		}
	case !m.startedTests:
		label = "Validating model access..."
	}
	running := make([]*TestResult, 0, len(m.testOrder))
	for _, name := range m.testOrder {
		test := m.tests[name]
		if test.Status == StatusRunning {
			running = append(running, test)
		}
	}

	if m.state.Madmax && len(running) > 0 {
		completed := 0
		total := 0
		for _, test := range running {
			completed += test.Current
			total += test.Total
		}
		label = fmt.Sprintf("MADMAX: %d categories running • %d/%d samples complete", len(running), completed, total)
	} else {
		for _, test := range running {
			label = fmt.Sprintf("Running: %s • %d/%d samples complete", test.TestName, test.Current, test.Total)
			if m.state.Parallel {
				label = fmt.Sprintf("Running samples: %s • %d/%d complete", test.TestName, test.Current, test.Total)
			}
			break
		}
	}

	return lipgloss.NewStyle().
		Background(styles.BgMedium).
		Foreground(styles.OrangeLight).
		Bold(true).
		Padding(0, 1).
		Render(label)
}

func (m *BenchmarkModel) handleEvent(event bridge.BenchmarkEvent) {
	key := modelTestKey(event.Model, event.Test)
	switch event.Type {
	case bridge.EventTestStart:
		m.startedTests = true
		if test, ok := m.tests[event.Test]; ok {
			test.Status = StatusRunning
			test.RetryAfter = 0
			test.RetryAttempt = 0
		}

	case bridge.EventSampleProgress:
		if test, ok := m.tests[event.Test]; ok {
			test.Status = StatusRunning
			previous := m.progress[key]
			m.progress[key] = event.Sample
			if event.Sample > previous {
				m.recordProgress(event.Sample - previous)
				test.Current += event.Sample - previous
			}
		}

	case bridge.EventTestComplete:
		if test, ok := m.tests[event.Test]; ok {
			previous := m.progress[key]
			if event.Total > previous {
				delta := event.Total - previous
				m.recordProgress(delta)
				test.Current += delta
			}
			m.progress[key] = event.Total
			if !m.completed[key] {
				m.completed[key] = true
				m.scoreTotals[event.Test] += event.PassAtOne
				m.scoreCounts[event.Test]++
			}
			test.PassAtOne = m.scoreTotals[event.Test] / float64(m.scoreCounts[event.Test])
			test.Passed = test.PassAtOne > 0
			if m.scoreCounts[event.Test] >= m.modelCount {
				if test.Passed {
					test.Status = StatusCompleted
				} else {
					test.Status = StatusFailed
				}
			}
		}

	case bridge.EventRateLimit:
		// MADMAX identifies the category being throttled. Legacy events without
		// a test name still apply to every active category.
		if event.Test != "" {
			if test, ok := m.tests[event.Test]; ok {
				test.Status = StatusRateLimit
				test.RetryAfter = event.RetryAfter
				test.RetryAttempt = event.RetryAttempt
			}
		} else if !m.startedTests {
			m.startupRetry = event
		} else {
			for _, test := range m.tests {
				if test.Status == StatusRunning || test.Status == StatusRateLimit {
					test.Status = StatusRateLimit
					test.RetryAfter = event.RetryAfter
					test.RetryAttempt = event.RetryAttempt
				}
			}
		}

	case bridge.EventProviderError:
		m.providerError = event.Error

	case bridge.EventError:
		// Handle benchmark error
		m.running = false
		m.state.Error = event.Error

	case bridge.EventComplete:
		if err := m.completionError(); err != "" {
			m.running = false
			m.state.Error = err
			return
		}

		// Benchmark complete
		m.state.Results = make([]TestResult, 0, len(m.tests))
		for _, name := range m.testOrder {
			m.state.Results = append(m.state.Results, *m.tests[name])
		}
	}
}

// completionError verifies that the event stream covered the full benchmark
// suite before the TUI presents results. A failed category is still a valid
// completed category when all of its samples ran; a queued/running category or
// one with short progress indicates that the run was incomplete.
func (m BenchmarkModel) completionError() string {
	missing := make([]string, 0)
	for _, name := range m.testOrder {
		test := m.tests[name]
		if test == nil || test.Current < test.Total ||
			(test.Status != StatusCompleted && test.Status != StatusFailed) {
			missing = append(missing, name)
		}
	}

	if len(missing) == 0 {
		return ""
	}

	return fmt.Sprintf("Benchmark incomplete; missing or unfinished tests: %s", strings.Join(missing, ", "))
}

func selectedModelIDs(value string) []string {
	parts := strings.Split(value, ",")
	models := make([]string, 0, len(parts))
	for _, part := range parts {
		if model := strings.TrimSpace(part); model != "" {
			models = append(models, model)
		}
	}
	return models
}

func modelTestKey(model, test string) string {
	if model == "" {
		model = "default"
	}
	return model + "\x00" + test
}

func modelRunSummary(value string) string {
	models := selectedModelIDs(value)
	if len(models) <= 1 {
		return value
	}
	return fmt.Sprintf("%d models", len(models))
}

func (m *BenchmarkModel) recordProgress(samples int) {
	if samples <= 0 {
		return
	}

	m.currentCount += samples
}

func (m BenchmarkModel) runBenchmark() tea.Cmd {
	return func() tea.Msg {
		// Start the actual TypeScript benchmark in a goroutine
		go func() {
			// Convert config to API keys map
			apiKeys := make(map[string]string)
			if m.state.Config != nil {
				for key, value := range m.state.Config.APIKeys {
					apiKeys[key] = value
				}
			}

			config := bridge.BenchmarkConfig{
				Provider:  m.state.Provider,
				Model:     m.state.Model,
				ModelURLs: m.state.ModelURLs,
				APIKeys:   apiKeys,
				Parallel:  m.state.Parallel,
				Madmax:    m.state.Madmax,
				Samples:   10,
			}

			// Run benchmark and handle events
			err := bridge.RunBenchmark(config, func(event bridge.BenchmarkEvent) {
				// Preserve every progress event for the Update loop.
				m.eventChan <- event
			})

			// Send error event if benchmark failed
			if err != nil {
				m.eventChan <- bridge.BenchmarkEvent{
					Type:  bridge.EventError,
					Error: err.Error(),
				}
			}

			// Close channel when done
			close(m.eventChan)
		}()

		// Signal benchmark is starting
		return benchmarkStartMsg{}
	}
}

func (m BenchmarkModel) tickCmd() tea.Cmd {
	return tea.Tick(100*time.Millisecond, func(t time.Time) tea.Msg {
		return t
	})
}

func formatDuration(d time.Duration) string {
	seconds := int(d.Seconds())
	if seconds < 60 {
		return fmt.Sprintf("%ds", seconds)
	}
	minutes := seconds / 60
	secs := seconds % 60
	if minutes < 60 {
		return fmt.Sprintf("%dm%ds", minutes, secs)
	}
	hours := minutes / 60
	mins := minutes % 60
	return fmt.Sprintf("%dh%dm", hours, mins)
}
