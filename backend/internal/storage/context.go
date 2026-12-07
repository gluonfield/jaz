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
