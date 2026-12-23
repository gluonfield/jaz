package acp

import (
	"cmp"
	"encoding/base64"
	"fmt"
	"io"
	"mime"
	"strings"

	acpschema "github.com/gluonfield/acp-transport/acp"
	"github.com/gluonfield/jaz/backend/internal/attachments"
	"github.com/gluonfield/jaz/backend/internal/filepathx"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

func (m *Manager) attachmentResourceResolver(job *jobState) (attachmentResourceResolver, error) {
	cfg, ok, err := m.configuredAgent(job.ACPAgent)
	if err != nil {
		return attachmentResourceResolver{}, err
	}
	if !ok {
		return attachmentResourceResolver{}, fmt.Errorf("acp agent %q is not configured", job.ACPAgent)
	}
	return attachmentResourceResolver{
		localFiles: strings.TrimSpace(cfg.URL) == "" && !cfg.BuiltinBridge,
		audio:      job.audioPrompts,
		workspace:  cmp.Or(strings.TrimSpace(m.cfg.Workspace), strings.TrimSpace(m.cfg.Root)),
		sessionID:  job.ID,
	}, nil
}

type attachmentResourceResolver struct {
	localFiles           bool
	audio                bool
	workspace, sessionID string
}

func (m *Manager) promptRequest(job *jobState, message string, attachments []storage.Attachment) (acpschema.PromptRequest, error) {
	var resolver attachmentResourceResolver
	if len(attachments) > 0 {
		var err error
		resolver, err = m.attachmentResourceResolver(job)
		if err != nil {
			return acpschema.PromptRequest{}, err
		}
	}
	prompt, err := promptContentBlocks(message, attachments, resolver)
	if err != nil {
		return acpschema.PromptRequest{}, err
	}
	return acpschema.PromptRequest{
		SessionID: acpschema.SessionID(job.ACPSession),
		Prompt:    prompt,
	}, nil
}

func (r attachmentResourceResolver) URI(attachment storage.Attachment) (string, error) {
	serverPath := strings.TrimSpace(attachment.ServerPath)
	if serverPath != "" {
		if r.localFiles {
			return filepathx.FileURI(serverPath), nil
		}
		if uri := strings.TrimSpace(attachment.URI); uri != "" && !strings.HasPrefix(strings.ToLower(uri), "file:") {
			return uri, nil
		}
		return "", fmt.Errorf("attachment %q is server-local; remote ACP attachment resources are not supported yet", attachment.Name)
	}
	if uri := strings.TrimSpace(attachment.URI); uri != "" {
		return uri, nil
	}
	return "", fmt.Errorf("attachment %q has no resource URI", attachment.Name)
}

func promptContentBlocks(message string, attachments []storage.Attachment, resolver attachmentResourceResolver) ([]acpschema.ContentBlock, error) {
	out := make([]acpschema.ContentBlock, 0, 1+len(attachments))
	if strings.TrimSpace(message) != "" {
		block, err := promptTextBlock(message)
		if err != nil {
			return nil, err
		}
		out = append(out, block)
	}
	for _, attachment := range attachments {
		raw, err := resolver.block(attachment)
		if err != nil {
			return nil, err
		}
		out = append(out, raw)
	}
	return out, nil
}

func (r attachmentResourceResolver) block(attachment storage.Attachment) (acpschema.ContentBlock, error) {
	if r.audio && r.localFiles && attachment.ID != "" && attachment.ServerPath != "" {
		mimeType, _, err := mime.ParseMediaType(attachment.MimeType)
		if err != nil && strings.HasPrefix(strings.ToLower(strings.TrimSpace(attachment.MimeType)), "audio/") {
			return nil, fmt.Errorf("invalid audio MIME type for %q", attachment.Name)
		}
		if strings.HasPrefix(mimeType, "audio/") {
			return r.audioBlock(attachment, mimeType)
		}
	}
	uri, err := r.URI(attachment)
	if err != nil {
		return nil, err
	}
	block := acpschema.ResourceLinkContentBlock{
		Kind: acpschema.ContentBlockResourceLink,
		ResourceLink: acpschema.ResourceLink{
			Name:     attachment.Name,
			URI:      uri,
			MimeType: attachment.MimeType,
			Size:     attachment.Size,
		},
	}
	return marshalContentBlock(block)
}

func (r attachmentResourceResolver) audioBlock(a storage.Attachment, mimeType string) (acpschema.ContentBlock, error) {
	root, err := attachments.OpenSession(r.workspace, r.sessionID)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	file, info, err := attachments.OpenFile(root, a.ID+"-"+a.Name)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	const maxURL = 50 << 20
	maxEncoded := maxURL - len("data:;base64,") - len(mimeType)
	if info.Size() <= 0 || info.Size() > int64(base64.StdEncoding.DecodedLen(maxEncoded)) {
		return nil, fmt.Errorf("audio attachment %q is empty or exceeds the 50 MiB inline limit", a.Name)
	}
	if a.Size > 0 && info.Size() != a.Size {
		return nil, fmt.Errorf("audio attachment %q changed after upload", a.Name)
	}
	var data strings.Builder
	data.Grow(base64.StdEncoding.EncodedLen(int(info.Size())))
	encoder := base64.NewEncoder(base64.StdEncoding, &data)
	n, err := io.Copy(encoder, io.LimitReader(file, info.Size()+1))
	if err != nil {
		return nil, err
	}
	if err := encoder.Close(); err != nil {
		return nil, err
	}
	if n != info.Size() {
		return nil, fmt.Errorf("audio attachment %q changed while reading", a.Name)
	}
	return marshalContentBlock(acpschema.AudioContentBlock{
		Kind:         acpschema.ContentBlockAudio,
		AudioContent: acpschema.AudioContent{MimeType: mimeType, Data: data.String()},
	})
}
