package storage

func InputMessageReceipts(clientRequestID string, contexts []MessageContext) []Block {
	var receipts []Block
	if clientRequestID != "" {
		receipts = append(receipts, Block{Type: BlockTypeClientRequest, RequestID: clientRequestID})
	}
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
