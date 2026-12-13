package storage

func AppendClientRequest(blocks []Block, id string) []Block {
	if id == "" {
		return blocks
	}
	return append(blocks, Block{Type: BlockTypeClientRequest, RequestID: id})
}

func InputMessageReceipts(clientRequestID string, contexts []MessageContext) []Block {
	receipts := AppendClientRequest(nil, clientRequestID)
	for _, item := range NormalizeMessageContexts(contexts) {
		if item.Type == ContextTypeVoice && item.ID != "" && item.RequestID != "" {
			receipts = append(receipts, Block{Type: BlockTypeVoiceContext, ID: item.ID, RequestID: item.RequestID})
			break
		}
	}
	return receipts
}

type InputMessageReceiptReader interface {
	HasInputMessageReceipt(id string, receipts []Block) (bool, error)
}

func HasInputMessageReceipt(store Store, sessionID string, receipts []Block) (bool, error) {
	if reader, ok := store.(InputMessageReceiptReader); ok && len(receipts) != 0 {
		return reader.HasInputMessageReceipt(sessionID, receipts)
	}
	return false, nil
}

// A voice input can be retried with just its call and request IDs after the
// renderer that supplied a client ID has gone away.
func TurnRequestKeys(requestID, voiceKey string) []string {
	var keys []string
	if requestID != "" {
		keys = append(keys, requestID)
	}
	if voiceKey != "" && voiceKey != requestID {
		keys = append(keys, voiceKey)
	}
	return keys
}

func FindTurnReceipt(store ThreadTurnQueue, threadID, requestID, voiceKey string) (TurnReceipt, bool, error) {
	for _, key := range TurnRequestKeys(requestID, voiceKey) {
		receipt, found, err := store.LoadTurnReceipt(threadID, key)
		if err != nil || found {
			return receipt, found, err
		}
	}
	return TurnReceipt{}, false, nil
}

func QueuedVoiceInput(messages []QueuedMessage, voiceKey string) (QueuedMessage, bool) {
	if voiceKey != "" {
		for _, item := range messages {
			if VoiceDelegationKey(item.Contexts) == voiceKey {
				return item, true
			}
		}
	}
	return QueuedMessage{}, false
}
