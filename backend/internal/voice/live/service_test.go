package live

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

type settingsStore struct {
	Store
	value json.RawMessage
}

func (s *settingsStore) LoadSetting(string, string) (storage.Setting, error) {
	if s.value == nil {
		return storage.Setting{}, storage.ErrSettingNotFound
	}
	return storage.Setting{Value: s.value}, nil
}

func (s *settingsStore) SaveSetting(_, _ string, value json.RawMessage) (storage.Setting, error) {
	s.value = value
	return storage.Setting{Value: value}, nil
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r)
}

func TestConnectUsesEachProviderContract(t *testing.T) {
	const offer = "v=0\r\noffer"
	for _, connection := range []string{ProviderOAuth, ProviderAPI} {
		t.Run(connection, func(t *testing.T) {
			store := &settingsStore{}
			service := NewService(store, func(id string) (Credential, error) {
				return Credential{Token: "secret-" + id, AccountID: "account"}, nil
			}, nil)
			if _, err := service.SaveSettings(Settings{Agent: "openai", Provider: connection, Voice: map[string]string{ProviderOAuth: "ember", ProviderAPI: "quartz"}[connection]}); err != nil {
				t.Fatal(err)
			}
			service.client.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
				if r.Header.Get("Authorization") != "Bearer secret-"+connection || r.Header.Get("Content-Type") != "application/json" {
					t.Fatal("wrong credential selected")
				}
				var body map[string]json.RawMessage
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					t.Fatal(err)
				}
				var session struct {
					Audio struct {
						Output struct {
							Voice string `json:"voice"`
						} `json:"output"`
					} `json:"audio"`
					Model        string `json:"model"`
					Instructions string `json:"instructions"`
					Delegation   struct {
						Type      string `json:"type"`
						AckFiller *bool  `json:"ack_filler"`
					} `json:"delegation"`
				}
				if err := json.Unmarshal(body["session"], &session); err != nil {
					t.Fatal(err)
				}
				if session.Audio.Output.Voice != map[string]string{ProviderOAuth: "ember", ProviderAPI: "quartz"}[connection] {
					t.Fatalf("selected voice did not reach session startup: %q", session.Audio.Output.Voice)
				}
				if session.Delegation.Type != "client" {
					t.Fatal("voice must delegate to Jaz, not launch a managed Responses agent")
				}
				if !strings.Contains(session.Instructions, "Current thread: check the directory") || !strings.Contains(session.Instructions, `"I'm Jaz."`) {
					t.Fatal("startup context and voice identity must be sent before the media session starts")
				}
				answer := "v=0\r\nanswer"
				if connection == ProviderOAuth {
					if r.URL.Host != "chatgpt.com" || r.URL.Path != "/backend-api/codex/realtime/calls" || r.URL.Query().Get("architecture") != "avas" || session.Model != "gpt-live-1.1-codex" || body["sdp"] == nil || body["transport"] != nil {
						t.Fatal("subscription session contract changed")
					}
					if session.Delegation.AckFiller == nil || *session.Delegation.AckFiller {
						t.Fatal("subscription voice must disable automatic delegation filler")
					}
					if r.Header.Get("ChatGPT-Account-Id") != "account" || r.Header.Get("OpenAI-Alpha") != "quicksilver=v2" {
						t.Fatal("subscription headers missing")
					}
					var sdp string
					if err := json.Unmarshal(body["sdp"], &sdp); err != nil || sdp != offer {
						t.Fatalf("subscription SDP = %q, %v", sdp, err)
					}
				} else {
					if r.URL.Host != "api.openai.com" || r.URL.Path != "/v1/live/sessions" || session.Model != "gpt-live-1" || body["transport"] == nil || body["sdp"] != nil {
						t.Fatal("public Live session contract changed")
					}
					if r.Header.Get("ChatGPT-Account-Id") != "" {
						t.Fatal("subscription account leaked into API request")
					}
					var transport struct {
						Type string `json:"type"`
						SDP  string `json:"sdp"`
					}
					if err := json.Unmarshal(body["transport"], &transport); err != nil || transport.Type != "webrtc" || transport.SDP != offer {
						t.Fatalf("public Live transport = %+v, %v", transport, err)
					}
					answer = `{"session":{"id":"sess_test"},"transport":{"type":"webrtc","sdp":"v=0\r\nanswer"}}`
				}
				return &http.Response{StatusCode: 201, Body: io.NopCloser(strings.NewReader(answer))}, nil
			})
			result, err := service.Connect(context.Background(), offer, "Current thread: check the directory", "")
			if err != nil || result.SDP != "v=0\r\nanswer" || result.Provider != connection {
				t.Fatalf("connection = %#v, %v", result, err)
			}
			encoded, _ := json.Marshal(result)
			if strings.Contains(string(encoded), "secret") || strings.Contains(string(store.value), "secret") {
				t.Fatal("credential escaped into client state")
			}
		})
	}
}

func TestExplicitProviderNeverFallsBack(t *testing.T) {
	store := &settingsStore{}
	service := NewService(store, func(id string) (Credential, error) {
		if id == ProviderOAuth {
			return Credential{}, errors.New("sign in")
		}
		return Credential{Token: "api"}, nil
	}, nil)
	status, err := service.Settings()
	if err != nil || status.Provider != ProviderAPI {
		t.Fatalf("initial selection: %#v %v", status, err)
	}
	if _, err := service.SaveSettings(Settings{Agent: "openai", Provider: ProviderOAuth}); err != nil {
		t.Fatal(err)
	}
	_, err = service.Connect(context.Background(), "v=0\r\noffer", "Current thread: check the directory", "")
	if !errors.Is(err, ErrUnavailable) {
		t.Fatalf("explicit subscription unexpectedly fell back: %v", err)
	}
}

func TestProviderErrorsDoNotExposeResponseSecrets(t *testing.T) {
	service := NewService(&settingsStore{}, func(string) (Credential, error) {
		return Credential{Token: "secret"}, nil
	}, nil)
	for _, code := range []int{401, 403, 429, 500} {
		service.client.Transport = roundTripFunc(func(*http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: code, Body: io.NopCloser(strings.NewReader("secret provider payload"))}, nil
		})
		_, err := service.Connect(context.Background(), "v=0\r\noffer", "Current thread: check the directory", "")
		if err == nil || strings.Contains(err.Error(), "secret") {
			t.Fatalf("unsafe provider error: %v", err)
		}
	}
}

func TestUnauthorizedRefreshesOnceAndPreservesTheSDPOffer(t *testing.T) {
	refreshes := 0
	service := NewService(&settingsStore{}, func(string) (Credential, error) {
		return Credential{Token: "expired", AccountID: "account", Refresh: func(context.Context) (Credential, error) {
			refreshes++
			return Credential{Token: "fresh", AccountID: "account"}, nil
		}}, nil
	}, nil)
	attempts := 0
	var original []byte
	service.client.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		attempts++
		body, _ := io.ReadAll(r.Body)
		if attempts == 1 {
			original = body
			return &http.Response{StatusCode: 401, Body: io.NopCloser(strings.NewReader("expired"))}, nil
		}
		if string(original) != string(body) || r.Header.Get("Authorization") != "Bearer fresh" {
			t.Fatal("refresh changed the request or reused the expired credential")
		}
		return &http.Response{StatusCode: 201, Body: io.NopCloser(strings.NewReader("v=0\r\nanswer"))}, nil
	})
	if _, err := service.Connect(context.Background(), "v=0\r\noffer", "Current thread: check the directory", ""); err != nil {
		t.Fatal(err)
	}
	if refreshes != 1 || attempts != 2 {
		t.Fatalf("refreshes=%d attempts=%d", refreshes, attempts)
	}
}

func TestInvalidPersistedProviderCannotRouteCredentials(t *testing.T) {
	for _, value := range []string{
		`{"agent":"openai","provider":"typo"}`,
		`{"agent":"unsupported","provider":"openai"}`,
	} {
		service := NewService(&settingsStore{value: json.RawMessage(value)}, func(id string) (Credential, error) {
			if id != ProviderOAuth && id != ProviderAPI {
				t.Fatalf("resolved credentials for unknown provider %q", id)
			}
			return Credential{Token: "secret"}, nil
		}, nil)
		service.client.Transport = roundTripFunc(func(*http.Request) (*http.Response, error) {
			t.Fatal("invalid settings must be rejected before sending credentials")
			return nil, nil
		})
		_, err := service.Connect(context.Background(), "v=0\r\noffer", "", "")
		if !errors.Is(err, ErrInput) {
			t.Fatalf("Connect() error = %v", err)
		}
	}
}

func TestVoiceSelectionPersistsAndRejectsAnotherProvidersCatalog(t *testing.T) {
	store := &settingsStore{value: json.RawMessage(`{"agent":"openai","provider":"openai"}`)}
	service := NewService(store, func(string) (Credential, error) {
		return Credential{}, nil
	}, nil)
	status, err := service.Settings()
	if err != nil || status.Voice != "cove" {
		t.Fatalf("existing selection: %#v %v", status, err)
	}
	for _, provider := range []string{ProviderOAuth, ProviderAPI} {
		for _, voice := range voices(provider) {
			want := Settings{Agent: "openai", Provider: provider, Voice: voice}
			if _, err := service.SaveSettings(want); err != nil {
				t.Fatal(err)
			}
			got, err := service.Settings()
			if err != nil || got.Settings != want {
				t.Fatalf("roundtrip: %#v %v", got, err)
			}
		}
	}
	before := string(store.value)
	if _, err := service.SaveSettings(Settings{Agent: "openai", Provider: ProviderAPI, Voice: "cove"}); !errors.Is(err, ErrInput) {
		t.Fatalf("subscription voice accepted on public API: %v", err)
	}
	if string(store.value) != before {
		t.Fatal("rejected voice overwrote the selected voice")
	}
	status, err = service.SaveSettings(Settings{Agent: "openai", Provider: ProviderAPI})
	if err != nil || status.Voice != "marin" {
		t.Fatalf("provider switch default: %#v %v", status, err)
	}
}

func TestClaudeVoiceUsesClientAuthenticationAndModelSelection(t *testing.T) {
	store := &settingsStore{}
	service := NewService(store, func(provider string) (Credential, error) {
		if provider == ProviderClaude {
			t.Fatal("Claude browser authentication must stay on the client")
		}
		return Credential{}, errors.New("unavailable")
	}, nil)
	status, err := service.SaveSettings(Settings{Agent: "claude", Provider: ProviderClaude})
	if err != nil || status.Voice != "buttery" {
		t.Fatalf("Claude selection: %#v %v", status, err)
	}
	store.value = json.RawMessage(`{"agent":"claude","provider":"claude","voice":"buttery","model":"old-selection"}`)
	connection, err := service.Connect(context.Background(), "v=0\r\noffer", "Current thread: inspect the supplied drawing.", "")
	if err != nil {
		t.Fatal(err)
	}
	if connection.Provider != ProviderClaude || connection.Model != "" || connection.SDP != "" || !strings.Contains(connection.Instructions, "inspect the supplied drawing") {
		t.Fatalf("client connection configuration: %#v", connection)
	}
	setup, err := service.PrepareClaude(t.Context(), "v=0\r\noffer", "Current thread: inspect the supplied drawing.", "")
	if err != nil || setup.Context != connection.Instructions || setup.Voice != status.Voice {
		t.Fatalf("mobile and desktop received different Claude policy or voice: %#v %v", setup, err)
	}
	if _, err := service.SaveSettings(Settings{Agent: "claude", Provider: ProviderClaude, Voice: "cove"}); !errors.Is(err, ErrInput) {
		t.Fatalf("Claude accepted an OpenAI voice: %v", err)
	}
	if _, err := service.SaveSettings(Settings{Agent: "openai", Provider: ProviderOAuth}); err != nil {
		t.Fatal(err)
	}
	if _, err := service.PrepareClaude(t.Context(), "v=0\r\noffer", "Raw mobile context", ""); !errors.Is(err, ErrInput) {
		t.Fatalf("a provider change entered another provider's setup: %v", err)
	}
}

func testJWT(exp time.Time) string {
	header := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"none","typ":"JWT"}`))
	payload, _ := json.Marshal(map[string]int64{"exp": exp.Unix()})
	return header + "." + base64.RawURLEncoding.EncodeToString(payload) + ".sig"
}

func TestConnectSkipsUnusedProviderProbes(t *testing.T) {
	store := &settingsStore{value: json.RawMessage(`{"agent":"openai","provider":"openai","voice":"cove"}`)}
	var probed []string
	service := NewService(store, func(id string) (Credential, error) {
		probed = append(probed, id)
		return Credential{Token: "secret-" + id, AccountID: "account"}, nil
	}, nil)
	service.client.Transport = roundTripFunc(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 201, Body: io.NopCloser(strings.NewReader("v=0\r\nanswer"))}, nil
	})
	if _, err := service.Connect(context.Background(), "v=0\r\noffer", "context", ""); err != nil {
		t.Fatal(err)
	}
	if len(probed) != 1 || probed[0] != ProviderOAuth {
		t.Fatalf("expected single probe for saved provider, got %v", probed)
	}

	probed = nil
	store.value = json.RawMessage(`{"agent":"claude","provider":"claude","voice":"buttery"}`)
	if _, err := service.PrepareClaude(t.Context(), "v=0\r\noffer", "context", ""); err != nil {
		t.Fatal(err)
	}
	if len(probed) != 0 {
		t.Fatalf("PrepareClaude should not probe OpenAI credentials, got %v", probed)
	}
}

func TestConnectProactivelyRefreshesExpiringJWTWithout401RoundTrip(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	expiring := testJWT(now.Add(10 * time.Second))
	fresh := testJWT(now.Add(10 * time.Minute))

	refreshes := 0
	attempts := 0
	store := &settingsStore{value: json.RawMessage(`{"agent":"openai","provider":"openai","voice":"cove"}`)}
	service := NewService(store, func(string) (Credential, error) {
		return Credential{
			Token:     expiring,
			AccountID: "account",
			Refresh: func(context.Context) (Credential, error) {
				refreshes++
				return Credential{Token: fresh, AccountID: "account"}, nil
			},
		}, nil
	}, nil)
	service.now = func() time.Time { return now }
	service.client.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		attempts++
		if r.Header.Get("Authorization") != "Bearer "+fresh {
			t.Fatalf("expected proactively refreshed token on attempt 1, got %q", r.Header.Get("Authorization"))
		}
		return &http.Response{StatusCode: 201, Body: io.NopCloser(strings.NewReader("v=0\r\nanswer"))}, nil
	})
	if _, err := service.Connect(context.Background(), "v=0\r\noffer", "context", ""); err != nil {
		t.Fatal(err)
	}
	if refreshes != 1 || attempts != 1 {
		t.Fatalf("expected proactive refresh with 1 HTTP attempt, got refreshes=%d attempts=%d", refreshes, attempts)
	}
}

func TestServiceConfiguresWarmHTTP2Pool(t *testing.T) {
	service := NewService(&settingsStore{}, func(string) (Credential, error) {
		return Credential{}, nil
	}, nil)
	transport, ok := service.client.Transport.(*http.Transport)
	if !ok {
		t.Fatalf("client.Transport = %T, want *http.Transport", service.client.Transport)
	}
	if !transport.ForceAttemptHTTP2 || transport.MaxIdleConnsPerHost < 4 || transport.IdleConnTimeout != 90*time.Second || transport.TLSHandshakeTimeout != 5*time.Second {
		t.Fatalf("unexpected upstream transport config: h2=%v idlePerHost=%d idleTimeout=%v tlsTimeout=%v",
			transport.ForceAttemptHTTP2, transport.MaxIdleConnsPerHost, transport.IdleConnTimeout, transport.TLSHandshakeTimeout)
	}
}

func TestPrewarmRefreshesExpiringOAuthTokenOnlyWhenDue(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	expiring := testJWT(now.Add(45 * time.Second))
	fresh := testJWT(now.Add(10 * time.Minute))
	current := expiring
	refreshes := 0
	store := &settingsStore{value: json.RawMessage(`{"agent":"openai","provider":"openai","voice":"cove"}`)}
	service := NewService(store, func(string) (Credential, error) {
		return Credential{
			Token:     current,
			AccountID: "account",
			Refresh: func(context.Context) (Credential, error) {
				refreshes++
				current = fresh
				return Credential{Token: fresh, AccountID: "account"}, nil
			},
		}, nil
	}, nil)
	service.now = func() time.Time { return now }

	settings, err := service.Prewarm(context.Background())
	if err != nil || settings.Provider != ProviderOAuth || settings.Voice != "cove" || refreshes != 1 {
		t.Fatalf("first prewarm = %+v, refreshes=%d, err=%v", settings, refreshes, err)
	}
	if _, err := service.Prewarm(context.Background()); err != nil || refreshes != 1 {
		t.Fatalf("second prewarm unexpectedly refreshed: refreshes=%d, err=%v", refreshes, err)
	}
}

func TestNewOpenAIOfferEmitsSingleBoundedDeveloperStartupContext(t *testing.T) {
	largeRole := strings.Repeat("Role detail line. ", 120)
	var open []storage.Commitment
	for i := range 8 {
		open = append(open, storage.Commitment{ID: int64(i + 1), Status: "open", Request: strings.Repeat("Check status ", 20)})
	}
	briefing := buildStartupContext("Atlas", storage.Session{
		ID:     "bot-1",
		Title:  "Atlas",
		Status: storage.StatusIdle,
		Model:  "gpt-6.1-sol",
		RuntimeRef: &storage.RuntimeRef{
			Agent: "codex",
		},
	}, largeRole, open, storage.BotConversation{})
	if len(briefing) > maxStartupContextBytes {
		t.Fatalf("startup_context size = %d, want <= %d", len(briefing), maxStartupContextBytes)
	}
	if !strings.HasPrefix(briefing, "<startup_context>") || !strings.HasSuffix(briefing, "</startup_context>") {
		t.Fatalf("startup_context missing envelope tags: %q", briefing)
	}

	offer, err := newOpenAIOffer(Settings{Agent: "openai", Provider: ProviderOAuth, Voice: "cove"}, startupContext{
		instructions: "test instructions",
		briefing:     briefing,
	}, "v=0\r\noffer")
	if err != nil {
		t.Fatal(err)
	}
	var payload struct {
		Session struct {
			InitialItems []voiceInputItem `json:"initial_items"`
		} `json:"session"`
	}
	if err := json.Unmarshal(offer.body, &payload); err != nil {
		t.Fatal(err)
	}
	if len(payload.Session.InitialItems) != 1 {
		t.Fatalf("initial_items count = %d, want 1", len(payload.Session.InitialItems))
	}
	item := payload.Session.InitialItems[0]
	if item.Role != "developer" || item.Content[0].Type != "input_text" || len(item.Content[0].Text) > maxStartupContextBytes {
		t.Fatalf("unexpected initial item: %+v", item)
	}
}
