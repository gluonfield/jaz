package threads

import (
	"cmp"
	"slices"
	"time"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

// OutboxEntry is a delivery the desktop still owns. Only the original
// queued prompt holds attachments, context and execution settings for retry.
type OutboxEntry struct {
	ClientRequestID string    `json:"client_request_id"`
	Text            string    `json:"text"`
	CreatedAt       time.Time `json:"created_at"`
	Error           string    `json:"error,omitempty"`
}

func deliveryID(item storage.QueuedMessage) string {
	if item.CloudLocal == nil && item.StartError == "" {
		return ""
	}
	return cmp.Or(item.ClientRequestID, item.ID)
}

func Outbox(queue []storage.QueuedMessage) []OutboxEntry {
	entries := []OutboxEntry{}
	for _, item := range queue {
		if id := deliveryID(item); id != "" {
			entries = append(entries, OutboxEntry{
				ClientRequestID: id,
				Text:            item.Text,
				CreatedAt:       item.SentAt,
				Error:           item.StartError,
			})
		}
	}
	return entries
}

func ChangeDelivery(store storage.ThreadTurnQueue, session storage.Session, requestID string, retry bool) ([]OutboxEntry, error) {
	queue := session.QueuedMessages
	for i, item := range queue {
		if requestID == "" || deliveryID(item) != requestID {
			continue
		}
		update := storage.QueueUpdate{Before: queue, After: slices.Clone(queue)}
		if retry {
			if item.StartError == "" {
				return nil, storage.ErrQueueChanged
			}
			update.After[i].StartError = ""
		} else {
			update.DiscardID = item.ID
			update.After = slices.Delete(update.After, i, i+1)
		}
		if err := store.SaveSessionQueue(session.ID, update); err != nil {
			return nil, err
		}
		return Outbox(update.After), nil
	}
	return nil, storage.ErrQueueChanged
}
