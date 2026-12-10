package server

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"time"

	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

var errCloudLocalQueueFull = errors.New("this thread's queue is full")

func isCloudLocalMessage(message storage.QueuedMessage) bool {
	return message.CloudLocal != nil
}

func cloudLocalQueueFull(queue []storage.QueuedMessage, prompt *storage.CloudLocalPrompt) bool {
	if len(queue) >= 16 {
		return true
	}
	bytes := 0
	for _, item := range queue {
		if item.CloudLocal == nil {
			continue
		}
		for _, image := range item.CloudLocal.Images {
			bytes += len(image.Base64)
		}
	}
	for _, image := range prompt.Images {
		bytes += len(image.Base64)
	}
	return bytes > 24<<20
}

func cloudLocalRequest(message storage.QueuedMessage) cloudsync.StartLocalTurnRequest {
	return cloudsync.StartLocalTurnRequest{
		ClientRequestID: firstNonEmpty(message.ClientRequestID, message.ID),
		Text:            message.Text, Contexts: message.Contexts, CloudLocalPrompt: *message.CloudLocal,
		PlanRequested: message.PlanRequested,
	}
}

func (s *Server) serveModeBQueue(w http.ResponseWriter, r *http.Request, workspace string) bool {
	scope := r.URL.Query().Get("local_only")
	if scope == "0" {
		return false
	}
	threadID := r.PathValue("id")
	if r.Method == http.MethodPost {
		defer s.lockSession("cloud-local:" + threadID)()
	}
	runner, err := s.findCloudLocalRunner(workspace, threadID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return true
	}
	localOnly := scope == "1"
	if !slices.ContainsFunc(runner.QueuedMessages, isCloudLocalMessage) && (!localOnly || r.Method == http.MethodGet || runner.ID == "") {
		if localOnly {
			w.WriteHeader(http.StatusNoContent)
			return true
		}
		return false
	}
	if r.Method == http.MethodGet {
		s.writeCanonicalQueue(w, runner)
	} else {
		s.mutateCanonicalQueue(w, r, runner)
	}
	if bridge, ok := s.Cloud.(cloudLocalTurnBridge); ok && s.ACP != nil {
		s.kickCloudLocalQueue(bridge, workspace, threadID, runner.ID)
	}
	return true
}

// The caller holds the Cloud thread's admission lock. The relay owns the next
// wake once a turn starts, and pending turns survive a Desktop restart.
func (s *Server) kickCloudLocalQueue(bridge cloudLocalTurnBridge, workspace, threadID, runnerID string) {
	key := cloudLocalKey(workspace, threadID)
	if _, active := s.activeLocalTurns.Load(key); active {
		return
	}
	if _, draining := s.cloudLocalQueueDrains.LoadOrStore(key, struct{}{}); draining {
		return
	}
	go s.drainCloudLocalQueue(bridge, workspace, threadID, runnerID)
}

func (s *Server) drainCloudLocalQueue(bridge cloudLocalTurnBridge, workspace, threadID, runnerID string) {
	key := cloudLocalKey(workspace, threadID)
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Minute)
	defer cancel()
	for {
		unlock := s.lockSession("cloud-local:" + threadID)
		_, active := s.activeLocalTurns.Load(key)
		again := false
		var err error
		if !active && ctx.Err() == nil && s.activeWorkspaceID() == workspace {
			again, err = s.advanceCloudLocalQueue(ctx, bridge, workspace, threadID, runnerID)
		}
		var upstream *cloudsync.UpstreamError
		retry := errors.As(err, &upstream) && (upstream.StatusCode == http.StatusConflict || upstream.StatusCode >= 500)
		if !again && !retry {
			s.cloudLocalQueueDrains.Delete(key)
		}
		unlock()
		if retry {
			select {
			case <-ctx.Done():
			case <-time.After(2 * time.Second):
			}
			continue
		}
		if !again {
			if err != nil {
				s.logger().Warn("start queued local Cloud turn", "thread", threadID, "error", err)
			}
			return
		}
	}
}

func (s *Server) advanceCloudLocalQueue(ctx context.Context, bridge cloudLocalTurnBridge, workspace, threadID, runnerID string) (bool, error) {
	runner, err := s.Store.LoadSession(runnerID)
	if err != nil {
		return false, err
	}
	index := slices.IndexFunc(runner.QueuedMessages, isCloudLocalMessage)
	if index < 0 {
		return false, nil
	}
	message := runner.QueuedMessages[index]
	started, _, err := s.startCloudLocalTurn(ctx, bridge, workspace, threadID, runner, cloudLocalRequest(message), message.GoalRequested)
	if started.Turn.ID == "" {
		return false, err
	}
	// The remote receipt makes replay safe if updating the local queue fails.
	if _, removeErr := s.mutateSessionQueue(runnerID, queueRequest{Op: "delete", ID: message.ID}); removeErr != nil {
		return false, removeErr
	}
	return started.Replayed || err != nil, nil
}
