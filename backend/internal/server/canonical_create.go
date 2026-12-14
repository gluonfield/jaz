package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"strings"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/httpapi/cloud"
	sessionsapi "github.com/gluonfield/jaz/backend/internal/httpapi/sessions"
	"github.com/gluonfield/jaz/backend/internal/sessionview"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/threads"
)

const localThreadActor = "local"

type cloudThreadCreator interface {
	CreateCanonicalThread(context.Context, string, string, json.RawMessage) (json.RawMessage, int, error)
}

type canonicalThreadCreator interface {
	CreateThread(context.Context, acp.SpawnRequest, storage.ThreadCreation, func(string, *storage.QueuedMessage) error) (storage.ThreadCreationResult, error)
}

func (s *Server) createCanonicalThread(w http.ResponseWriter, r *http.Request) {
	workspace := s.activeWorkspaceID()
	if expected := r.Header.Get(cloud.WorkspaceHeader); expected != "" && expected != workspace {
		cloud.WriteError(w, cloudsync.ErrWorkspaceChanged)
		return
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 24<<20))
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	var req *sessionsapi.ThreadCreateRequest
	if err := json.Unmarshal(raw, &req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if req == nil {
		writeError(w, http.StatusBadRequest, fmt.Errorf("thread creation requires a JSON object"))
		return
	}
	if workspace != storage.LocalWorkspaceID {
		if isLocalACPCreate(req.CreateRequest) {
			s.createModeBCloudThread(w, r, workspace, req)
			return
		}
		if strings.TrimSpace(req.CloudCredentialProfileID) != "" {
			writeError(w, http.StatusBadRequest, fmt.Errorf("native credentials require a native session"))
			return
		}
		bridge, ok := s.Cloud.(cloudThreadCreator)
		if !ok {
			writeError(w, http.StatusServiceUnavailable, cloudsync.ErrNotConnected)
			return
		}
		response, status, err := s.createCloudThread(r.Context(), bridge, workspace, *req, raw)
		if err != nil {
			cloud.WriteError(w, err)
			return
		}
		cloud.WriteRawJSON(w, status, response)
		return
	}
	if req.Backend == "cloud" || req.ModelProfileID != "" {
		writeError(w, http.StatusBadRequest, fmt.Errorf("select a Cloud workspace to create a Cloud thread"))
		return
	}
	spawn, err := s.acpSpawnRequest(r.Context(), req.CreateRequest, workspace)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if req.EnvironmentID != "" || req.ExecutorTarget != "" || req.MachineID != "" || len(req.GitRepos) > 0 {
		writeError(w, http.StatusBadRequest, fmt.Errorf("Cloud thread configuration requires a Cloud thread"))
		return
	}
	spawn.SourceType = strings.TrimSpace(req.SourceType)
	spawn.SourceID = strings.TrimSpace(req.SourceID)
	creation := storage.ThreadCreation{
		Key:     firstNonEmpty(optionalRequestID(req.IdempotencyKey), optionalRequestID(req.ClientMessageID)),
		ActorID: localThreadActor,
	}
	for _, key := range []*string{req.IdempotencyKey, req.ClientMessageID} {
		if key != nil && (optionalRequestID(key) == "" || len(*key) > 200) {
			writeError(w, http.StatusBadRequest, fmt.Errorf("request IDs must contain between 1 and 200 characters"))
			return
		}
	}
	if creation.Key != "" {
		// Map keys are sorted by encoding/json, including unknown extension fields.
		var fields map[string]any
		decoder := json.NewDecoder(bytes.NewReader(raw))
		decoder.UseNumber()
		_ = decoder.Decode(&fields)
		delete(fields, "idempotency_key")
		fingerprint, _ := json.Marshal(fields)
		hash := sha256.Sum256(fingerprint)
		creation.Fingerprint = hex.EncodeToString(hash[:])
	}
	var receipt *storage.TurnReceipt
	if req.InitialMessage != nil {
		message, err := normalizeCanonicalPrompt(req.InitialMessage)
		if err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		if len(message.AttachmentIDs) > 0 {
			writeError(w, http.StatusBadRequest, fmt.Errorf("opening attachments must be inline images"))
			return
		}
		message.ID = "turn-" + s.Store.NewSessionID()
		message.ClientRequestID = optionalRequestID(req.ClientMessageID)
		message.SentAt = time.Now().UTC().Truncate(time.Millisecond)
		if message.ClientRequestID == "" {
			message.ClientRequestID = creation.Key
		}
		if message.ClientRequestID != "" {
			fingerprint, err := threads.SubmissionFingerprint(message, *req.InitialMessage)
			if err != nil {
				writeError(w, http.StatusBadRequest, err)
				return
			}
			receipt = &storage.TurnReceipt{
				RequestID: message.ClientRequestID, VoiceKey: storage.VoiceDelegationKey(message.Contexts),
				Fingerprint: fingerprint, TurnID: message.ID, CreatedAt: message.SentAt,
			}
		}
		creation.Opening = &message
	}
	creator, ok := s.ACP.(canonicalThreadCreator)
	if !ok {
		writeError(w, http.StatusServiceUnavailable, fmt.Errorf("thread creation is not configured"))
		return
	}
	ctx, cancel := serverACPBootstrapContext()
	defer cancel()
	var staged []storage.Attachment
	result, err := creator.CreateThread(ctx, spawn, creation, func(id string, opening *storage.QueuedMessage) error {
		var err error
		staged, err = s.stageCanonicalImages(id, opening, req.InitialMessage.Images)
		if err == nil {
			opening.Submit(staged)
			opening.Record.Receipt = receipt
		}
		return err
	})
	if err != nil {
		removeStagedAttachments(staged)
	}
	if errors.Is(err, storage.ErrThreadCreationConflict) {
		writeError(w, http.StatusConflict, err)
		return
	}
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, err)
		return
	}
	if result.OpeningTurnID != "" {
		s.drainQueueSoon(result.Session.ID)
		if current, err := s.Store.LoadSession(result.Session.ID); err == nil {
			result.Session = current
		}
	}
	status := http.StatusCreated
	if result.Replayed {
		status = http.StatusOK
	}
	result.Session.Backend = "local"
	writeJSON(w, status, struct {
		sessionview.Response
		OpeningTurnID string `json:"opening_turn_id,omitempty"`
	}{sessionview.Public(result.Session), result.OpeningTurnID})
}

func optionalRequestID(raw *string) string {
	if raw == nil {
		return ""
	}
	return strings.TrimSpace(*raw)
}

func normalizeCanonicalPrompt(p *sessionsapi.ThreadPrompt) (storage.QueuedMessage, error) {
	p.NormalizeContent()
	if p.RequireSandbox {
		return storage.QueuedMessage{}, fmt.Errorf("sandbox execution requires a Cloud thread")
	}
	if len(p.Images) > 5 {
		return storage.QueuedMessage{}, fmt.Errorf("at most five inline images are allowed")
	}
	for _, image := range p.Images {
		if len(image.Base64) == 0 || inlineImageContentType(image) == "" {
			return storage.QueuedMessage{}, fmt.Errorf("inline images require base64-encoded image data")
		}
	}
	if !p.HasContent() {
		return storage.QueuedMessage{}, fmt.Errorf("message is required")
	}
	return storage.QueuedMessage{
		Text: p.Text, Contexts: p.Contexts, AttachmentIDs: p.AttachmentIDs,
		PlanRequested: p.PlanRequested, GoalRequested: p.GoalRequested,
	}, nil
}

func inlineImageContentType(i sessionsapi.InlineImage) string {
	data, err := base64.StdEncoding.DecodeString(i.Base64)
	if err != nil || i.URL != "" {
		return ""
	}
	detected := http.DetectContentType(data)
	if !strings.HasPrefix(detected, "image/") || (i.MediaType != "" && detected != i.MediaType) {
		return ""
	}
	return detected
}

func (s *Server) stageCanonicalImages(sessionID string, message *storage.QueuedMessage, images []sessionsapi.InlineImage) ([]storage.Attachment, error) {
	var staged []storage.Attachment
	for _, image := range images {
		contentType := inlineImageContentType(image)
		extensions, _ := mime.ExtensionsByType(contentType)
		name := "image"
		if len(extensions) > 0 {
			name += extensions[0]
		}
		attachment, err := s.storeAttachment(sessionID, name, contentType, base64.NewDecoder(base64.StdEncoding, strings.NewReader(image.Base64)), attachmentMaxBytes())
		if err != nil {
			return staged, err
		}
		staged = append(staged, attachment)
		message.AttachmentIDs = append(message.AttachmentIDs, attachment.ID)
	}
	return staged, nil
}
