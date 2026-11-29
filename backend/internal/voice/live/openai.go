package live

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

type openAISession struct {
	Model        string `json:"model"`
	Instructions string `json:"instructions"`
	Audio        struct {
		Output struct {
			Voice string `json:"voice"`
		} `json:"output"`
	} `json:"audio"`
	Delegation struct {
		Type      string `json:"type"`
		AckFiller *bool  `json:"ack_filler,omitempty"`
	} `json:"delegation"`
}

type openAIOffer struct {
	url, model string
	body       []byte
	oauth      bool
}

type webRTCOffer struct {
	Type string `json:"type"`
	SDP  string `json:"sdp"`
}

func newOpenAIOffer(settings Settings, startup startupContext, sdp string) (openAIOffer, error) {
	var session openAISession
	session.Instructions = startup.instructions
	session.Audio.Output.Voice = settings.Voice
	session.Delegation.Type = "client"
	items := voiceInput(startup)

	if settings.Provider == ProviderOAuth {
		session.Model = "gpt-live-1.1-codex"
		session.Delegation.AckFiller = new(false)
		type codexSession struct {
			openAISession
			InitialItems []voiceInputItem `json:"initial_items,omitempty"`
		}
		data, err := json.Marshal(struct {
			Session codexSession `json:"session"`
			SDP     string       `json:"sdp"`
		}{codexSession{session, items}, sdp})
		return openAIOffer{
			url:   "https://chatgpt.com/backend-api/codex/realtime/calls?intent=quicksilver&architecture=avas",
			model: session.Model, body: data, oauth: true,
		}, err
	}

	session.Model = "gpt-live-1"
	type publicSession struct {
		openAISession
		Input []voiceInputItem `json:"input,omitempty"`
	}
	data, err := json.Marshal(struct {
		Session   publicSession `json:"session"`
		Transport webRTCOffer   `json:"transport"`
	}{publicSession{session, items}, webRTCOffer{Type: "webrtc", SDP: sdp}})
	return openAIOffer{url: "https://api.openai.com/v1/live/sessions", model: session.Model, body: data}, err
}

type voiceInputItem struct {
	Type    string           `json:"type"`
	Role    string           `json:"role"`
	Content [1]voiceTextPart `json:"content"`
}

type voiceTextPart struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

func voiceInput(startup startupContext) []voiceInputItem {
	if startup.briefing == "" {
		return nil
	}
	// Reserve 8 KiB for history and leave room in Codex's 8,192 estimated-token limit.
	const startupTextBytes = 31 << 10
	items := []voiceInputItem{voiceMessage("developer", "input_text", clip(startup.briefing, startupTextBytes-recentBotTextBytes))}
	for _, line := range startup.history {
		contentType := "input_text"
		if line.role == "assistant" {
			contentType = "output_text"
		}
		items = append(items, voiceMessage(line.role, contentType, line.text))
	}
	return items
}

func voiceMessage(role, contentType, text string) voiceInputItem {
	return voiceInputItem{
		Type: "message", Role: role, Content: [1]voiceTextPart{{Type: contentType, Text: text}},
	}
}

func (s *Service) connectOpenAI(ctx context.Context, settings Settings, startup startupContext, sdp string, timing *ConnectionTiming) (string, string, error) {
	started := time.Now()
	credential, err := s.credentials(settings.Provider)
	timing.Auth += time.Since(started)
	if err != nil {
		return "", "", fmt.Errorf("%w: %s", ErrUnavailable, err)
	}
	offer, err := newOpenAIOffer(settings, startup, sdp)
	if err != nil {
		return "", "", err
	}

	refresh := credential.Refresh
	refreshDue := refresh != nil && jwtExpiring(credential.Token, s.now(), 30*time.Second)
	for {
		if refreshDue {
			started = time.Now()
			credential, err = refresh(ctx)
			timing.Auth += time.Since(started)
			if err != nil {
				return "", "", fmt.Errorf("%w: %s", ErrUnavailable, err)
			}
			refresh = nil
		}

		started = time.Now()
		answer, status, err := offer.exchange(ctx, s.client, credential)
		timing.Upstream += time.Since(started)
		if err != nil {
			return "", "", err
		}
		if status == http.StatusUnauthorized && refresh != nil {
			refreshDue = true
			continue
		}
		if status < 200 || status >= 300 {
			return "", "", offer.statusError(status)
		}
		answerSDP, err := offer.decodeAnswer(answer)
		return answerSDP, offer.model, err
	}
}

func (offer openAIOffer) exchange(ctx context.Context, client *http.Client, credential Credential) ([]byte, int, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, offer.url, bytes.NewReader(offer.body))
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+credential.Token)
	if offer.oauth {
		req.Header.Set("ChatGPT-Account-Id", credential.AccountID)
		req.Header.Set("OpenAI-Alpha", "quicksilver=v2")
		req.Header.Set("Originator", "jaz")
		req.Header.Set("User-Agent", "jaz-voice/1.0")
	}
	response, err := client.Do(req)
	if err != nil {
		return nil, 0, fmt.Errorf("voice connection failed: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, response.StatusCode, nil
	}
	answer, err := io.ReadAll(io.LimitReader(response.Body, 128*1024))
	return answer, response.StatusCode, err
}

func (offer openAIOffer) decodeAnswer(answer []byte) (string, error) {
	if !offer.oauth {
		var result struct {
			Transport webRTCOffer `json:"transport"`
		}
		if err := json.Unmarshal(answer, &result); err != nil {
			return "", fmt.Errorf("invalid voice session response: %w", err)
		}
		answer = []byte(result.Transport.SDP)
	}
	if !bytes.HasPrefix(answer, []byte("v=0")) {
		return "", fmt.Errorf("voice provider returned no SDP answer")
	}
	return string(answer), nil
}

func (offer openAIOffer) statusError(status int) error {
	label := "OpenAI API"
	if offer.oauth {
		label = "OpenAI"
	}
	switch status {
	case http.StatusUnauthorized:
		if offer.oauth {
			return fmt.Errorf("%w: sign in again in Settings → Agents → Codex", ErrUnavailable)
		}
		return fmt.Errorf("%w: update your OpenAI API key in Settings → Model Providers", ErrUnavailable)
	case http.StatusForbidden:
		return fmt.Errorf("%w: this %s account does not have access to live voice", ErrUnavailable, label)
	case http.StatusTooManyRequests:
		return fmt.Errorf("%w: the %s voice limit has been reached; try again later", ErrUnavailable, label)
	default:
		return fmt.Errorf("voice provider rejected the connection (HTTP %d)", status)
	}
}

func jwtExpiring(token string, now time.Time, skew time.Duration) bool {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return false
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return false
	}
	var claims struct {
		Exp *int64 `json:"exp"`
	}
	if json.Unmarshal(payload, &claims) != nil || claims.Exp == nil {
		return false
	}
	return !time.Unix(*claims.Exp, 0).After(now.Add(skew))
}
