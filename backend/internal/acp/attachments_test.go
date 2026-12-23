package acp

import (
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	acpschema "github.com/gluonfield/acp-transport/acp"
	"github.com/gluonfield/jaz/backend/internal/attachments"
	"github.com/gluonfield/jaz/backend/internal/filepathx"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

var localAttachmentResources = attachmentResourceResolver{localFiles: true}

func TestPromptContentBlocksUsesResourceLinks(t *testing.T) {
	blocks, err := promptContentBlocks("read this", []storage.Attachment{{
		Name:     "note.txt",
		URI:      "file:///tmp/note.txt",
		MimeType: "text/plain",
		Size:     12,
	}}, localAttachmentResources)
	if err != nil {
		t.Fatal(err)
	}
	if len(blocks) != 2 {
		t.Fatalf("blocks = %d, want text + resource_link", len(blocks))
	}

	first, err := acpschema.DecodeContentBlock(blocks[0])
	if err != nil {
		t.Fatal(err)
	}
	text, ok := first.(acpschema.TextContentBlock)
	if !ok || text.Text != "read this" {
		t.Fatalf("text block = %#v", first)
	}

	second, err := acpschema.DecodeContentBlock(blocks[1])
	if err != nil {
		t.Fatal(err)
	}
	link, ok := second.(acpschema.ResourceLinkContentBlock)
	if !ok {
		t.Fatalf("attachment block type = %T, want resource_link", second)
	}
	if link.Name != "note.txt" || link.URI != "file:///tmp/note.txt" || link.MimeType != "text/plain" || link.Size != 12 {
		t.Fatalf("resource link = %#v", link)
	}
}

func TestPromptContentBlocksAllowsAttachmentWithoutText(t *testing.T) {
	blocks, err := promptContentBlocks("", []storage.Attachment{{
		Name: "image.png",
		URI:  "file:///tmp/image.png",
	}}, localAttachmentResources)
	if err != nil {
		t.Fatal(err)
	}
	if len(blocks) != 1 {
		t.Fatalf("blocks = %d, want resource_link only", len(blocks))
	}
	decoded, err := acpschema.DecodeContentBlock(blocks[0])
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := decoded.(acpschema.ResourceLinkContentBlock); !ok {
		t.Fatalf("attachment block type = %T, want resource_link", decoded)
	}
}

func TestPromptContentBlocksDerivesResourceURIFromServerPath(t *testing.T) {
	path := filepath.Join(t.TempDir(), "note.txt")
	blocks, err := promptContentBlocks("read this", []storage.Attachment{{
		Name:       "note.txt",
		URI:        "file:///stale.txt",
		ServerPath: path,
	}}, localAttachmentResources)
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := acpschema.DecodeContentBlock(blocks[1])
	if err != nil {
		t.Fatal(err)
	}
	link, ok := decoded.(acpschema.ResourceLinkContentBlock)
	if !ok {
		t.Fatalf("attachment block type = %T, want resource_link", decoded)
	}
	if link.URI != filepathx.FileURI(path) {
		t.Fatalf("resource link uri = %q, want %q", link.URI, filepathx.FileURI(path))
	}
}

func TestPromptContentBlocksRejectsServerLocalAttachmentForRemoteACP(t *testing.T) {
	path := filepath.Join(t.TempDir(), "note.txt")
	_, err := promptContentBlocks("read this", []storage.Attachment{{
		Name:       "note.txt",
		ServerPath: path,
	}}, attachmentResourceResolver{})
	if err == nil || !strings.Contains(err.Error(), "remote ACP attachment resources") {
		t.Fatalf("error = %v, want remote ACP attachment resource error", err)
	}
}

func TestAudioPromptNegotiationAndReplay(t *testing.T) {
	workspace := t.TempDir()
	m := &Manager{cfg: Config{Workspace: workspace}, agents: AgentCatalog{AgentCodex: {}}}
	job := &jobState{Job: Job{ID: "one", ACPAgent: AgentCodex, ACPSession: "native"}}
	dir := filepath.Join(workspace, attachments.Directory, job.ID)
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	a := storage.Attachment{ID: "recording", Name: "song.wav", MimeType: "Audio/WAV; codecs=pcm"}
	a.ServerPath = filepath.Join(dir, a.ID+"-"+a.Name)
	original := []byte("RIFF\x00\xff")
	if err := os.WriteFile(a.ServerPath, original, 0600); err != nil {
		t.Fatal(err)
	}
	pending := storage.TurnPrompt{Message: "Listen", Attachments: []storage.Attachment{a, {Name: "clip.mp4", MimeType: "video/mp4", URI: "file:///clip.mp4"}}}
	links, err := m.promptRequest(job, pending.Message, pending.Attachments)
	if err != nil {
		t.Fatal(err)
	}
	job.setPromptCapabilities(json.RawMessage(`{"protocolVersion":1,"agentCapabilities":{"promptCapabilities":{"audio":true}}}`))
	request, err := m.journalPrompt(job, &pending)
	if err != nil {
		t.Fatal(err)
	}
	if len(request.Prompt) != 3 || string(request.Prompt[2]) != string(links.Prompt[2]) {
		t.Fatalf("unexpected mixed prompt: %s", request.Prompt)
	}
	fallback, err := acpschema.DecodeContentBlock(links.Prompt[1])
	if _, ok := fallback.(acpschema.ResourceLinkContentBlock); !ok || err != nil {
		t.Fatalf("unnegotiated block = %T, %v", fallback, err)
	}
	if err := os.Remove(a.ServerPath); err != nil {
		t.Fatal(err)
	}
	replay, err := m.journalPrompt(job, &pending)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := acpschema.DecodeContentBlock(replay.Prompt[1])
	audio, ok := raw.(acpschema.AudioContentBlock)
	if err != nil || !ok || audio.MimeType != "audio/wav" || audio.Data != base64.StdEncoding.EncodeToString(original) {
		t.Fatalf("replayed block = %#v, %v", raw, err)
	}
	if _, err := m.promptRequest(job, "", pending.Attachments); err == nil {
		t.Fatal("missing recording silently accepted")
	}
}

func TestAudioPromptRefusesSymlinkReplacement(t *testing.T) {
	workspace := t.TempDir()
	dir := filepath.Join(workspace, attachments.Directory, "session")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "private"), []byte("private"), 0600); err != nil {
		t.Fatal(err)
	}
	a := storage.Attachment{ID: "id", Name: "clip.wav", MimeType: "audio/wav", ServerPath: filepath.Join(dir, "id-clip.wav")}
	if err := os.Symlink("private", a.ServerPath); err != nil {
		t.Skipf("symlink unavailable: %v", err)
	}
	resolver := attachmentResourceResolver{localFiles: true, audio: true, workspace: workspace, sessionID: "session"}
	if _, err := promptContentBlocks("listen", []storage.Attachment{a}, resolver); err == nil {
		t.Fatal("read a symlink")
	}
}

func TestAudioPromptRequiresLocalUnchangedRecordingWithinLimit(t *testing.T) {
	workspace := t.TempDir()
	dir := filepath.Join(workspace, attachments.Directory, "one")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	a := storage.Attachment{ID: "id", Name: "clip.wav", ServerPath: filepath.Join(dir, "id-clip.wav"), MimeType: "audio/wav", Size: 3}
	if err := os.WriteFile(a.ServerPath, []byte("RIFF"), 0600); err != nil {
		t.Fatal(err)
	}
	r := attachmentResourceResolver{audio: true, workspace: workspace, sessionID: "one"}
	if _, err := promptContentBlocks("", []storage.Attachment{a}, r); err == nil || !strings.Contains(err.Error(), "server-local") {
		t.Fatalf("unexpected remote audio delivery: %v", err)
	}
	r.localFiles = true
	if _, err := promptContentBlocks("", []storage.Attachment{a}, r); err == nil || !strings.Contains(err.Error(), "changed") {
		t.Fatalf("accepted a changed recording: %v", err)
	}
	// The encoded bytes alone reach 50 MiB. The prefix puts this over the wire limit.
	a.Size = (50 << 20) / 4 * 3
	if err := os.Truncate(a.ServerPath, a.Size); err != nil {
		t.Fatal(err)
	}
	if _, err := promptContentBlocks("", []storage.Attachment{a}, r); err == nil || !strings.Contains(err.Error(), "50 MiB") {
		t.Fatalf("incorrect inline limit: %v", err)
	}
}
