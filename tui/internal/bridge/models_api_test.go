package bridge

import (
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"svelte-bench/tui/internal/config"
)

func TestOpenRouterModelParsingIncludesCatalogDate(t *testing.T) {
	models, err := parseOpenRouterModels([]byte(`{"data":[{"id":"openai/gpt-4","name":"GPT-4","description":"Flagship","created":1692901234}]}`))
	if err != nil {
		t.Fatalf("parseOpenRouterModels returned error: %v", err)
	}
	if len(models) != 1 {
		t.Fatalf("expected one model, got %#v", models)
	}
	if got, want := models[0].AddedAt, time.Unix(1692901234, 0).UTC(); !got.Equal(want) {
		t.Fatalf("expected OpenRouter catalog date %s, got %s", want, got)
	}
}

func TestFetchMoonshotModelsUsesOpenAICompatibleResponse(t *testing.T) {
	models, err := parseMoonshotModels([]byte(`{"data":[{"id":"kimi-k2.5","object":"model","owned_by":"moonshot"},{"id":"moonshot-v1-128k"}]}`))
	if err != nil {
		t.Fatalf("parseMoonshotModels returned error: %v", err)
	}
	if len(models) != 2 || models[0].ID != "kimi-k2.5" || models[1].ID != "moonshot-v1-128k" {
		t.Fatalf("unexpected models: %#v", models)
	}
}

func TestOpenAICompatibleModelParsingKeepsCurrentModelFamilies(t *testing.T) {
	models, err := parseOpenAICompatibleModels([]byte(`{"data":[{"id":"deepseek-v4-flash"},{"id":"grok-4.5"},{"id":"muse-spark-1.1"}]}`))
	if err != nil {
		t.Fatalf("parseOpenAICompatibleModels returned error: %v", err)
	}
	if len(models) != 3 || models[0].ID != "deepseek-v4-flash" || models[1].ID != "grok-4.5" || models[2].ID != "muse-spark-1.1" {
		t.Fatalf("unexpected models: %#v", models)
	}
}

func TestXAIModelParsingUsesLanguageModelResponseShape(t *testing.T) {
	models, err := parseXAIModels([]byte(`{"models":[{"id":"grok-4.5","input_modalities":["text","image"],"output_modalities":["text"]},{"id":"grok-imagine-image","input_modalities":["text"],"output_modalities":["image"]}]}`))
	if err != nil {
		t.Fatalf("parseXAIModels returned error: %v", err)
	}
	if len(models) != 1 || models[0].ID != "grok-4.5" {
		t.Fatalf("unexpected models: %#v", models)
	}
}

func TestIsOpenAIChatModelIncludesNewReasoningFamilies(t *testing.T) {
	for _, modelID := range []string{"gpt-5.4", "o3", "o4-mini", "chatgpt-4o-latest", "ft:gpt-4o:org:custom"} {
		if !isOpenAIChatModel(modelID) {
			t.Errorf("expected %q to be discoverable", modelID)
		}
	}
	for _, modelID := range []string{"text-embedding-3-large", "omni-moderation-latest", "gpt-image-1"} {
		if isOpenAIChatModel(modelID) {
			t.Errorf("expected %q to be excluded", modelID)
		}
	}
}

func TestFuzzySearchRanksExactModelSizeAheadOfNearbySizes(t *testing.T) {
	models := []Model{
		{ID: "qwen/qwen2.5-24b-instruct"},
		{ID: "qwen/qwen2.5-14b-instruct"},
		{ID: "qwen/qwen2.5-7b-instruct"},
	}

	results := FuzzySearch(models, "14b")
	if len(results) == 0 || results[0].ID != "qwen/qwen2.5-14b-instruct" {
		t.Fatalf("expected exact 14b model first, got %#v", results)
	}
}

func TestFuzzySearchPrefersModelIDMatchesOverDescriptionMatches(t *testing.T) {
	models := []Model{
		{ID: "provider/large-model", Description: "optimized for 14b workloads"},
		{ID: "provider/14b-model", Description: "general purpose"},
	}

	results := FuzzySearch(models, "14b")
	if len(results) == 0 || results[0].ID != "provider/14b-model" {
		t.Fatalf("expected ID match first, got %#v", results)
	}
}

func TestOllamaModelParsingListsInstalledModels(t *testing.T) {
	models, err := parseOllamaModels([]byte(`{"models":[{"name":"gpt-oss:20b","details":{"parameter_size":"20.9B","quantization_level":"MXFP4"}},{"name":"gemma4:e2b-it-qat","details":{}},{"name":""}]}`))
	if err != nil {
		t.Fatalf("parseOllamaModels returned error: %v", err)
	}
	if len(models) != 2 || models[0].ID != "gemma4:e2b-it-qat" || models[1].ID != "gpt-oss:20b" {
		t.Fatalf("unexpected models: %#v", models)
	}
	if got, want := models[1].Description, "20.9B MXFP4"; got != want {
		t.Fatalf("expected description %q, got %q", want, got)
	}
}

func TestOllamaProviderNameMapsToBenchmarkProvider(t *testing.T) {
	if got := ConvertProviderNameToEnvKey("Ollama (local)"); got != "ollama" {
		t.Fatalf("expected ollama, got %q", got)
	}
}

type modelRoundTripFunc func(*http.Request) (*http.Response, error)

func (f modelRoundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r)
}

func TestZAIModelDiscovery(t *testing.T) {
	for _, tc := range []struct {
		name      string
		status    int
		body      string
		wantError bool
	}{
		{"catalog", http.StatusOK, `{"data":[{"id":"glm-4.6"},{"id":"glm-new"},{"id":""}]}`, false},
		{"unauthorized", http.StatusUnauthorized, `{}`, true},
		{"server error", http.StatusInternalServerError, `{}`, true},
		{"malformed", http.StatusOK, `invalid`, true},
		{"empty", http.StatusOK, `{"data":[]}`, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			original := http.DefaultTransport
			t.Cleanup(func() { http.DefaultTransport = original })
			http.DefaultTransport = modelRoundTripFunc(func(r *http.Request) (*http.Response, error) {
				if r.Method != http.MethodGet || r.URL.String() != "https://api.z.ai/api/paas/v4/models" {
					t.Errorf("unexpected request: %s %s", r.Method, r.URL)
				}
				if r.Header.Get("Authorization") != "Bearer test-key" {
					t.Error("missing bearer authentication")
				}
				return &http.Response{StatusCode: tc.status, Body: io.NopCloser(strings.NewReader(tc.body))}, nil
			})
			models, err := fetchZAIModels("test-key")
			if (err != nil) != tc.wantError {
				t.Fatalf("models = %#v, error = %v", models, err)
			}
			if tc.wantError {
				if len(models) != 0 {
					t.Fatalf("failed discovery returned fallback models: %#v", models)
				}
			} else if len(models) != 2 || models[0].ID != "glm-4.6" || models[1].Name != "glm-new" {
				t.Fatalf("unexpected catalog: %#v", models)
			}
		})
	}
}

func TestZAIModelDiscoveryPropagatesNetworkErrors(t *testing.T) {
	original := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = original })
	http.DefaultTransport = modelRoundTripFunc(func(r *http.Request) (*http.Response, error) {
		return nil, fmt.Errorf("connection failed")
	})
	models, err := fetchZAIModels("test-key")
	if err == nil || len(models) != 0 {
		t.Fatalf("models = %#v, error = %v", models, err)
	}
}

func TestZAICodingModelDiscoveryFiltersTheCatalog(t *testing.T) {
	const provider = config.ZAICodingProviderKey
	original := http.DefaultTransport
	t.Cleanup(func() {
		http.DefaultTransport = original
		delete(modelCache, provider)
		delete(cacheExpiry, provider)
	})
	http.DefaultTransport = modelRoundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.Method != http.MethodGet || r.URL.String() != "https://api.z.ai/api/coding/paas/v4/models" {
			t.Errorf("unexpected request: %s %s", r.Method, r.URL)
		}
		if r.Header.Get("Authorization") != "Bearer coding-key" {
			t.Error("missing Coding Plan key")
		}
		body := `{"data":[{"id":"glm-5.2"},{"id":"glm-5.4"},{"id":"glm-5.3"},{"id":"glm-5.3-flash"}]}`
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	models, err := FetchModels(provider, "coding-key")
	if err != nil {
		t.Fatal(err)
	}
	if len(models) != 3 || models[0].ID != "glm-5.4" || models[1].ID != "glm-5.3-flash" || models[2].ID != "glm-5.3" {
		t.Fatalf("unexpected Coding Plan catalog: %#v", models)
	}
}

func TestModelsSortNewestFirstWithReverseAlphabeticalFallback(t *testing.T) {
	newer := time.Date(2026, 10, 12, 0, 0, 0, 0, time.UTC)
	older := newer.Add(-24 * time.Hour)
	models := []Model{
		{ID: "alpha", Name: "Zulu"},
		{ID: "zulu", Name: "Alpha"},
		{ID: "old", AddedAt: older},
		{ID: "beta-new", AddedAt: newer},
		{ID: "zeta-new", AddedAt: newer},
		{ID: "Middle"},
	}
	sortModelsNewestFirst(models)
	want := []string{"zeta-new", "beta-new", "old", "zulu", "Middle", "alpha"}
	for i, id := range want {
		if models[i].ID != id {
			t.Fatalf("position %d: want %s, got %s", i, id, models[i].ID)
		}
	}
}

func TestCompatibleCatalogDoesNotTrustUnverifiedCreatedDates(t *testing.T) {
	models, err := parseOpenAICompatibleModels([]byte(`{"data":[{"id":"dated","created":1692901234},{"id":"missing"},{"id":"zero","created":0},{"id":"negative","created":-1}]}`))
	if err != nil {
		t.Fatal(err)
	}
	if len(models) != 4 {
		t.Fatalf("unexpected models: %#v", models)
	}
	for _, model := range models {
		if !model.AddedAt.IsZero() {
			t.Errorf("%s should have an unknown date", model.ID)
		}
	}
}

func TestReflectionModelDiscovery(t *testing.T) {
	for _, tc := range []struct {
		name      string
		status    int
		body      string
		wantError bool
	}{
		{"catalog", http.StatusOK, `{"data":[{"id":"Beam-1.0-501B-A23B"},{"id":"Beam-next"},{"id":""}]}`, false},
		{"unauthorized", http.StatusUnauthorized, `{}`, true},
		{"server error", http.StatusInternalServerError, `{}`, true},
		{"malformed", http.StatusOK, `invalid`, true},
		{"empty", http.StatusOK, `{"data":[]}`, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			delete(modelCache, "REFLECTION_API_KEY")
			t.Cleanup(func() { delete(modelCache, "REFLECTION_API_KEY") })
			original := http.DefaultTransport
			t.Cleanup(func() { http.DefaultTransport = original })
			http.DefaultTransport = modelRoundTripFunc(func(r *http.Request) (*http.Response, error) {
				if r.Method != http.MethodGet || r.URL.String() != "https://api.reflection.ai/openai/v1/models" {
					t.Errorf("unexpected request: %s %s", r.Method, r.URL)
				}
				if r.Header.Get("Authorization") != "Bearer test-key" {
					t.Error("missing bearer authentication")
				}
				return &http.Response{StatusCode: tc.status, Body: io.NopCloser(strings.NewReader(tc.body))}, nil
			})
			models, err := FetchModels("REFLECTION_API_KEY", "test-key")
			if (err != nil) != tc.wantError {
				t.Fatalf("models = %#v, error = %v", models, err)
			}
			if tc.wantError {
				if len(models) != 0 {
					t.Fatalf("failed discovery returned fallback models: %#v", models)
				}
			} else if len(models) != 2 || models[0].ID != "Beam-next" || models[1].Name != "Beam-1.0-501B-A23B" {
				t.Fatalf("unexpected catalog: %#v", models)
			}
		})
	}
}

func TestReflectionProviderNameMapsToBenchmarkProvider(t *testing.T) {
	if got := ConvertProviderNameToEnvKey("Reflection"); got != "reflection" {
		t.Fatalf("unexpected provider: %s", got)
	}
}

func TestMiniMaxModelDiscovery(t *testing.T) {
	for _, tc := range []struct {
		name      string
		status    int
		body      string
		wantError bool
	}{
		{"catalog", http.StatusOK, `{"data":[{"id":"MiniMax-M3","created":1780272000},{"id":"MiniMax-M3.1-Flash","created":1780272001},{"id":""}]}`, false},
		{"unauthorized", http.StatusUnauthorized, `{}`, true},
		{"server error", http.StatusInternalServerError, `{}`, true},
		{"malformed", http.StatusOK, `invalid`, true},
		{"empty", http.StatusOK, `{"data":[]}`, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			delete(modelCache, "MINIMAX_API_KEY")
			t.Cleanup(func() { delete(modelCache, "MINIMAX_API_KEY") })
			original := http.DefaultTransport
			t.Cleanup(func() { http.DefaultTransport = original })
			http.DefaultTransport = modelRoundTripFunc(func(r *http.Request) (*http.Response, error) {
				if r.Method != http.MethodGet || r.URL.String() != "https://api.minimax.io/v1/models" {
					t.Errorf("unexpected request: %s %s", r.Method, r.URL)
				}
				if r.Header.Get("Authorization") != "Bearer test-key" {
					t.Error("missing bearer authentication")
				}
				return &http.Response{StatusCode: tc.status, Body: io.NopCloser(strings.NewReader(tc.body))}, nil
			})
			models, err := FetchModels("MINIMAX_API_KEY", "test-key")
			if (err != nil) != tc.wantError {
				t.Fatalf("models = %#v, error = %v", models, err)
			}
			if tc.wantError {
				if len(models) != 0 {
					t.Fatalf("failed discovery returned fallback models: %#v", models)
				}
			} else if len(models) != 2 || models[0].ID != "MiniMax-M3.1-Flash" || models[1].Name != "MiniMax-M3" {
				t.Fatalf("unexpected catalog: %#v", models)
			}
		})
	}
}

func TestMiniMaxProviderNameMapsToBenchmarkProvider(t *testing.T) {
	if got := ConvertProviderNameToEnvKey("MiniMax"); got != "minimax" {
		t.Fatalf("unexpected provider: %s", got)
	}
}

func TestCatalogTimeRejectsInvalidDates(t *testing.T) {
	for _, timestamp := range []int64{0, -1, 123, 1692901234000, time.Now().Add(24 * time.Hour).Unix()} {
		if !catalogTime(timestamp).IsZero() {
			t.Errorf("accepted invalid date %d", timestamp)
		}
	}
}

func TestMoonshotDoesNotExposeSyntheticDates(t *testing.T) {
	models, err := parseMoonshotModels([]byte(`{"data":[{"id":"kimi-k3","created":1793583120},{"id":"kimi-k3.1-pro","created":1793583120}]}`))
	if err != nil {
		t.Fatal(err)
	}
	for _, model := range models {
		if !model.AddedAt.IsZero() {
			t.Errorf("synthetic date exposed for %s", model.ID)
		}
	}
}

func TestQwenModelCatalog(t *testing.T) {
	delete(modelCache, "QWEN_API_KEY")
	t.Cleanup(func() { delete(modelCache, "QWEN_API_KEY") })
	original := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = original })
	http.DefaultTransport = modelRoundTripFunc(func(r *http.Request) (*http.Response, error) {
		t.Fatalf("QwenCloud does not support model discovery: %s", r.URL)
		return nil, nil
	})
	models, err := FetchModels("QWEN_API_KEY", "test-key")
	if err != nil || len(models) != 4 {
		t.Fatalf("unexpected catalog: %#v, %v", models, err)
	}
	found := false
	for _, model := range models {
		if !model.AddedAt.IsZero() {
			t.Errorf("%s should have an unknown date", model.ID)
		}
		if model.ID == "qwen4-max" && model.IsPopular {
			found = true
		}
	}
	if !found {
		t.Fatal("Qwen4 Max is missing from the picker")
	}
	if got := ConvertProviderNameToEnvKey("Qwen"); got != "qwen" {
		t.Fatalf("unexpected benchmark provider: %s", got)
	}
}

func TestSubQModelDiscovery(t *testing.T) {
	delete(modelCache, "SUBQ_API_KEY")
	t.Cleanup(func() { delete(modelCache, "SUBQ_API_KEY") })
	original := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = original })
	http.DefaultTransport = modelRoundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.Method != http.MethodGet || r.URL.String() != "https://api.subq.ai/v1/models" ||
			r.Header.Get("Authorization") != "Bearer test-key" {
			t.Errorf("unexpected SubQ catalog request: %s %s", r.Method, r.URL)
		}
		body := `{"data":[{"id":"subq-savant-1.4"},{"id":"subq-savant-latest"},{"id":"subq-snap-1.2"}]}`
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	models, err := FetchModels("SUBQ_API_KEY", "test-key")
	if err != nil || len(models) != 1 || models[0].ID != "subq-savant-1.4" {
		t.Fatalf("unexpected SubQ catalog: %#v, %v", models, err)
	}
	if got := ConvertProviderNameToEnvKey("SubQ"); got != "subq" {
		t.Fatalf("unexpected provider: %s", got)
	}
}
