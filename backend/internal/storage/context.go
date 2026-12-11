package storage

import (
	"encoding/json"
	"strings"

	"github.com/gluonfield/jaz/protocol"
)

const (
	ContextTypeVoice             = protocol.ContextTypeVoice
	ContextTypeSelection         = protocol.ContextTypeSelection
	ContextTypeBrowserAnnotation = protocol.ContextTypeBrowserAnnotation
	ContextTypeCanvas            = protocol.ContextTypeCanvas
	ContextTypeApp               = protocol.ContextTypeApp
	ContextTypeReply             = protocol.ContextTypeReply
)

type MessageContext = protocol.MessageContext
type BrowserAnnotation = protocol.BrowserAnnotation
type BrowserAnnotationPosition = protocol.BrowserAnnotationPosition
type BrowserAnnotationViewport = protocol.BrowserAnnotationViewport
type Attachment = protocol.Attachment

func SelectionContexts(selections []string) []MessageContext {
	return protocol.SelectionContexts(selections)
}

func NormalizeMessageContexts(contexts []MessageContext) []MessageContext {
	return protocol.NormalizeMessageContexts(contexts)
}

func VoiceDelegationKey(contexts []MessageContext) string {
	return protocol.VoiceDelegationKey(contexts)
}

func HasInputMessageReceipt(store Store, sessionID, clientRequestID string, contexts []MessageContext) (bool, error) {
	var voiceID, requestID string
	for _, item := range NormalizeMessageContexts(contexts) {
		if item.Type == ContextTypeVoice && item.ID != "" && item.RequestID != "" {
			voiceID, requestID = item.ID, item.RequestID
			break
		}
	}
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
	return protocol.HasMessageContent(message, contexts, attachments)
}

func BrowserAnnotationFromBlock(block Block) *BrowserAnnotation {
	if block.Type != BlockTypeBrowserAnnotation || strings.TrimSpace(block.InputJSON) == "" {
		return nil
	}
	var annotation BrowserAnnotation
	if err := json.Unmarshal([]byte(block.InputJSON), &annotation); err != nil {
		return nil
	}
	return protocol.NormalizeBrowserAnnotation(&annotation)
}
