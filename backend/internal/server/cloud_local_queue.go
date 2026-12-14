package server

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"time"

	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol"
)

var errCloudLocalQueueFull = errors.New("this thread's queue is full")

func isCloudLocalMessage(message storage.QueuedMessage) bool {
	return message.CloudLocal != nil && message.StartError == ""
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
	mode := "queue"
	if message.Submitted {
		mode = "steer"
	}
	return protocol.LocalTurnRequest{
		SubmitTurn: protocol.SubmitTurn{
			Mode:            mode,
			ClientRequestID: firstNonEmpty(message.ClientRequestID, message.ID),
			ExecutorTarget:  message.CloudLocal.ExecutorTarget,
			ThreadPrompt: protocol.ThreadPrompt{
				Text: message.Text, Contexts: message.Contexts, Images: message.CloudLocal.Images, AttachmentIDs: message.CloudLocal.AttachmentIDs,
				PlanRequested: message.PlanRequested, GoalRequested: message.GoalRequested,
			},
		},
		Interrupt: message.CloudLocal.Interrupt,
	}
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
		retry := ctx.Err() == nil && err != nil && (!errors.As(err, &upstream) || upstream.StatusCode == http.StatusConflict || !rejectedLocalTurn(upstream.StatusCode))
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
		claimed, _, err := s.startCloudLocalTurn(ctx, bridge, workspace, threadID, runner, protocol.LocalTurnRequest{ClaimNext: true})
		return claimed.Turn.ID != "" && err == nil, err
	}
	message := runner.QueuedMessages[index]
	lease, status, err := s.startCloudLocalTurn(ctx, bridge, workspace, threadID, runner, cloudLocalRequest(message))
	if pendingCloudLocalDelivery(lease, status) {
		return false, err
	}
	// With no connected sender, keep a definitive refusal available for retry.
	if lease.Turn.ID == "" && err != nil {
		next := slices.Clone(runner.QueuedMessages)
		next[index].StartError = err.Error()
		_, err = s.persistQueue(runner, storage.QueueUpdate{After: next})
		return err == nil, err
	}
	err = s.removeCloudLocalSend(runner, message.ID)
	return err == nil, err
}

func (s *Server) removeCloudLocalSend(runner storage.Session, id string) error {
	index, err := queuedPromptIndex(runner.QueuedMessages, id)
	if err != nil {
		return err
	}
	_, err = s.persistQueue(runner, storage.QueueUpdate{After: removeQueuedPrompt(runner.QueuedMessages, index)})
	return err
}

// A receipt transfers ownership to Cloud, even if local execution then
// fails. Only a definitive refusal can settle a send without a receipt.
func pendingCloudLocalDelivery(lease protocol.LocalTurnLease, status int) bool {
	return lease.Turn.ID == "" && !rejectedLocalTurn(status)
}

func rejectedLocalTurn(status int) bool {
	return status >= 400 && status < 500 && status != http.StatusTooManyRequests && status != http.StatusRequestTimeout
}
