package config

import (
	"fmt"
	"net/http"
	"strings"
	"time"
)

// ValidateAPIKey validates an API key by making a minimal API call
func ValidateAPIKey(provider, apiKey string) error {
	if apiKey == "" {
		return fmt.Errorf("API key is empty")
	}

	switch provider {
	case "OPENAI_API_KEY":
		return validateOpenAI(apiKey)
	case "ANTHROPIC_API_KEY":
		return validateAnthropic(apiKey)
	case "GOOGLE_API_KEY":
		return validateGoogle(apiKey)
	case "OPENROUTER_API_KEY":
		return validateOpenRouter(apiKey)
	case "GROQ_API_KEY":
		return validateGroq(apiKey)
	case "DEEPSEEK_API_KEY":
		return validateBearerModels("https://api.deepseek.com/models", apiKey)
	case "XAI_API_KEY":
		return validateXAI(apiKey)
	case "MISTRAL_API_KEY":
		return validateMistral(apiKey)
	case "COHERE_API_KEY":
		return validateCohere(apiKey)
	case "FIREWORKS_API_KEY":
		return validateFireworks(apiKey)
	case "MINIMAX_API_KEY":
		return validateBearerModels("https://api.minimax.io/v1/models", apiKey)
	case "META_API_KEY":
		return validateBearerModels("https://api.meta.ai/v1/models", apiKey)
	case "SUBQ_API_KEY":
		return validateBearerModels("https://api.subq.ai/v1/models", apiKey)
	case "REFLECTION_API_KEY":
		return validateBearerModels("https://api.reflection.ai/openai/v1/models", apiKey)
	case "MOONSHOT_API_KEY":
		return validateBearerModels("https://api.moonshot.ai/v1/models", apiKey)
	case "Z_AI_API_KEY":
		return validateBearerModels("https://api.z.ai/api/paas/v4/models", apiKey)
	case ZAICodingProviderKey:
		return validateBearerModels("https://api.z.ai/api/coding/paas/v4/models", apiKey)
	case OllamaEnvKey:
		return validateOllama(apiKey)
	default:
		return fmt.Errorf("unknown provider: %s", provider)
	}
}

// SupportsAPIKeyValidation reports whether the TUI can validate this provider
// without requiring a model-specific request.
func SupportsAPIKeyValidation(provider string) bool {
	switch provider {
	case "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GOOGLE_API_KEY", "OPENROUTER_API_KEY",
		"GROQ_API_KEY", "DEEPSEEK_API_KEY", "XAI_API_KEY", "MISTRAL_API_KEY",
		"COHERE_API_KEY", "FIREWORKS_API_KEY", "META_API_KEY", "MOONSHOT_API_KEY",
		"Z_AI_API_KEY", ZAICodingProviderKey, "REFLECTION_API_KEY", "SUBQ_API_KEY", "MINIMAX_API_KEY", OllamaEnvKey:
		return true
	default:
		return false
	}
}

// validateOllama checks that an Ollama server answers on the given host.
func validateOllama(host string) error {
	client := &http.Client{Timeout: 3 * time.Second}
	resp, err := client.Get(strings.TrimRight(host, "/") + "/api/tags")
	if err != nil {
		return fmt.Errorf("Ollama is not reachable at %s (is `ollama serve` running?)", host)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("Ollama at %s returned status %d", host, resp.StatusCode)
	}
	return nil
}

func validateBearerModels(url, apiKey string) error {
	req, err := http.NewRequest("GET", url, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+apiKey)

	client := &http.Client{Timeout: 10 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("network error: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return fmt.Errorf("invalid API key")
	}
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return fmt.Errorf("API returned status %d", resp.StatusCode)
	}
	return nil
}

func validateOpenAI(apiKey string) error {
	req, err := http.NewRequest("GET", "https://api.openai.com/v1/models", nil)
	if err != nil {
		return err
	}

	req.Header.Set("Authorization", "Bearer "+apiKey)

	client := &http.Client{Timeout: 10 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("network error: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode == 401 {
		return fmt.Errorf("invalid API key")
	}

	if resp.StatusCode != 200 {
		return fmt.Errorf("API returned status %d", resp.StatusCode)
	}

	return nil
}

func validateAnthropic(apiKey string) error {
	return validateAnthropicModels(&http.Client{Timeout: 10 * time.Second}, "https://api.anthropic.com/v1/models?limit=1", apiKey)
}

func validateAnthropicModels(client *http.Client, endpoint, apiKey string) error {
	req, err := http.NewRequest(http.MethodGet, endpoint, nil)
	if err != nil {
		return err
	}

	req.Header.Set("x-api-key", apiKey)
	req.Header.Set("anthropic-version", "2023-06-01")

	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("network error: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusUnauthorized {
		return fmt.Errorf("invalid API key")
	}

	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("API returned status %d", resp.StatusCode)
	}

	return nil
}

func validateGoogle(apiKey string) error {
	url := fmt.Sprintf("https://generativelanguage.googleapis.com/v1beta/models?key=%s", apiKey)

	req, err := http.NewRequest("GET", url, nil)
	if err != nil {
		return err
	}

	client := &http.Client{Timeout: 10 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("network error: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode == 400 || resp.StatusCode == 401 {
		return fmt.Errorf("invalid API key")
	}

	if resp.StatusCode != 200 {
		return fmt.Errorf("API returned status %d", resp.StatusCode)
	}

	return nil
}

func validateOpenRouter(apiKey string) error {
	req, err := http.NewRequest("GET", "https://openrouter.ai/api/v1/models", nil)
	if err != nil {
		return err
	}

	req.Header.Set("Authorization", "Bearer "+apiKey)

	client := &http.Client{Timeout: 10 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("network error: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode == 401 {
		return fmt.Errorf("invalid API key")
	}

	if resp.StatusCode != 200 {
		return fmt.Errorf("API returned status %d", resp.StatusCode)
	}

	return nil
}

func validateGroq(apiKey string) error {
	req, err := http.NewRequest("GET", "https://api.groq.com/openai/v1/models", nil)
	if err != nil {
		return err
	}

	req.Header.Set("Authorization", "Bearer "+apiKey)

	client := &http.Client{Timeout: 10 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("network error: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode == 401 {
		return fmt.Errorf("invalid API key")
	}

	if resp.StatusCode != 200 {
		return fmt.Errorf("API returned status %d", resp.StatusCode)
	}

	return nil
}

func validateXAI(apiKey string) error {
	req, err := http.NewRequest("GET", "https://api.x.ai/v1/models", nil)
	if err != nil {
		return err
	}

	req.Header.Set("Authorization", "Bearer "+apiKey)

	client := &http.Client{Timeout: 10 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("network error: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode == 401 {
		return fmt.Errorf("invalid API key")
	}

	if resp.StatusCode != 200 {
		return fmt.Errorf("API returned status %d", resp.StatusCode)
	}

	return nil
}

func validateMistral(apiKey string) error {
	req, err := http.NewRequest("GET", "https://api.mistral.ai/v1/models", nil)
	if err != nil {
		return err
	}

	req.Header.Set("Authorization", "Bearer "+apiKey)

	client := &http.Client{Timeout: 10 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("network error: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode == 401 {
		return fmt.Errorf("invalid API key")
	}

	if resp.StatusCode != 200 {
		return fmt.Errorf("API returned status %d", resp.StatusCode)
	}

	return nil
}

func validateCohere(apiKey string) error {
	req, err := http.NewRequest("GET", "https://api.cohere.ai/v1/models", nil)
	if err != nil {
		return err
	}

	req.Header.Set("Authorization", "Bearer "+apiKey)

	client := &http.Client{Timeout: 10 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("network error: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode == 401 {
		return fmt.Errorf("invalid API key")
	}

	if resp.StatusCode != 200 {
		return fmt.Errorf("API returned status %d", resp.StatusCode)
	}

	return nil
}

func validateFireworks(apiKey string) error {
	req, err := http.NewRequest("GET", "https://api.fireworks.ai/inference/v1/models", nil)
	if err != nil {
		return err
	}

	req.Header.Set("Authorization", "Bearer "+apiKey)

	client := &http.Client{Timeout: 10 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("network error: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode == 401 {
		return fmt.Errorf("invalid API key")
	}

	if resp.StatusCode != 200 {
		return fmt.Errorf("API returned status %d", resp.StatusCode)
	}

	return nil
}
