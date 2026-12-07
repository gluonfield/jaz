package storage

import (
	"encoding/json"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/messagepayload"
)

const (
	ContextTypeVoice             = messagepayload.ContextTypeVoice
	ContextTypeSelection         = messagepayload.ContextTypeSelection
	ContextTypeBrowserAnnotation = messagepayload.ContextTypeBrowserAnnotation
	ContextTypeCanvas            = messagepayload.ContextTypeCanvas
	ContextTypeApp               = messagepayload.ContextTypeApp
	ContextTypeReply             = messagepayload.ContextTypeReply
)

type MessageContext = messagepayload.MessageContext
type BrowserAnnotation = messagepayload.BrowserAnnotation
type BrowserAnnotationPosition = messagepayload.BrowserAnnotationPosition
type BrowserAnnotationViewport = messagepayload.BrowserAnnotationViewport
type Attachment = messagepayload.Attachment

func SelectionContexts(selections []string) []MessageContext {
	return messagepayload.SelectionContexts(selections)
}

func NormalizeMessageContexts(contexts []MessageContext) []MessageContext {
	return messagepayload.NormalizeMessageContexts(contexts)
}

func VoiceDelegationKey(contexts []MessageContext) string {
	return messagepayload.VoiceDelegationKey(contexts)
}

func HasInputMessageReceipt(store Store, sessionID, clientRequestID string, contexts []MessageContext) (bool, error) {
	var voiceID, requestID string
	for _, item := range NormalizeMessageContexts(contexts) {
		if item.Type == ContextTypeVoice && item.ID != "" && item.RequestID != "" {
			voiceID, requestID = item.ID, item.RequestID
			break
		}
	}
	clientRequestID = strings.TrimSpace(clientRequestID)
	if voiceID == "" && clientRequestID == "" {
		return false, nil
	}
	reader, ok := store.(MessageRecordReader)
	if !ok {
		return false, nil
	}
	records, err := reader.LoadMessageRecords(sessionID)
	if err != nil {
		return false, err
	}
	for _, record := range records {
		if record.Role != "user" {
			continue
		}
		for _, block := range record.Blocks {
			if voiceID != "" && block.Type == BlockTypeVoiceContext && block.ID == voiceID && block.RequestID == requestID {
				return true, nil
			}
			if clientRequestID != "" && block.Type == BlockTypeClientRequest && block.RequestID == clientRequestID {
				return true, nil
			}
		}
	}
	return false, nil
}

func HasMessageContent(message string, contexts []MessageContext, attachments []Attachment) bool {
	return messagepayload.HasMessageContent(message, contexts, attachments)
}

func BrowserAnnotationFromBlock(block Block) *BrowserAnnotation {
	if block.Type != BlockTypeBrowserAnnotation || strings.TrimSpace(block.InputJSON) == "" {
		return nil
	}
	var annotation BrowserAnnotation
	if err := json.Unmarshal([]byte(block.InputJSON), &annotation); err != nil {
		return nil
	}
	return messagepayload.NormalizeBrowserAnnotation(&annotation)
}
