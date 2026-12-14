package jsonstore

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	stdjson "encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/gluonfield/jaz/backend/internal/provider"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

type Store struct {
	root string
	mu   sync.Mutex
}

func DefaultRoot() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ".jaz"
	}
	return filepath.Join(home, ".jaz")
}

func New(root string) (*Store, error) {
	if root == "" {
		root = DefaultRoot()
	}
	store := &Store{root: root}
	for _, dir := range []string{store.SessionsDir(), store.WorkspacesDir()} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return nil, err
		}
	}
	return store, nil
}

func (s *Store) RootDir() string {
	return s.root
}

func (s *Store) SessionsDir() string {
	return filepath.Join(s.root, "sessions")
}

func (s *Store) WorkspacesDir() string {
	return filepath.Join(s.root, "workspaces")
}

func (s *Store) DefaultWorkspace() string {
	return filepath.Join(s.WorkspacesDir(), "default")
}

func (s *Store) NewSessionID() string {
	var b [4]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("%s-00000000", time.Now().UTC().Format("20060102T150405"))
	}
	return fmt.Sprintf("%s-%s", time.Now().UTC().Format("20060102T150405"), hex.EncodeToString(b[:]))
}

func (s *Store) CreateSession(input storage.CreateSession) (storage.Session, error) {
	if input.Commitment != 0 {
		return storage.Session{}, fmt.Errorf("JSON storage does not keep commitments")
	}
	now := time.Now().UTC()
	runtime := input.Runtime
	if runtime == "" {
		runtime = storage.RuntimeACP
	}
	workspaceID := input.WorkspaceID
	if workspaceID == "" {
		workspaceID = storage.LocalWorkspaceID
	}
	session := storage.Session{
		ID:              s.NewSessionID(),
		Slug:            input.Slug,
		Title:           input.Title,
		TitleLocked:     input.TitleLocked,
		ParentID:        input.ParentID,
		SpaceID:         input.SpaceID,
		Status:          storage.StatusIdle,
		Runtime:         runtime,
		RuntimeRef:      input.RuntimeRef,
		ModelProvider:   input.ModelProvider,
		Model:           input.Model,
		ReasoningEffort: input.ReasoningEffort,
		SourceType:      input.SourceType,
		SourceID:        input.SourceID,
		WorkspaceID:     workspaceID,
		CreatedAt:       now,
		UpdatedAt:       now,
		LastAttentionAt: now,
	}
	if session.Slug == "" {
		session.Slug = defaultSlug(session)
	}
	slug, err := s.uniqueSlug(session.Slug, "")
	if err != nil {
		return storage.Session{}, err
	}
	session.Slug = slug
	if err := s.SaveSession(session); err != nil {
		return storage.Session{}, err
	}
	return session, nil
}

func (s *Store) EnsureSession(id string) error {
	if id == "" {
		return fmt.Errorf("session id is empty")
	}
	return os.MkdirAll(s.sessionDir(id), 0o755)
}

func (s *Store) LoadSession(ref string) (storage.Session, error) {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return storage.Session{}, fmt.Errorf("session id or slug is required")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if session, err := s.loadSessionByID(ref); err == nil {
		return session, nil
	}
	sessions, err := s.listSessionsLocked(storage.SessionFilter{IncludeChildren: true})
	if err != nil {
		return storage.Session{}, err
	}
	var matches []storage.Session
	for _, session := range sessions {
		if session.Slug == ref {
			matches = append(matches, session)
		}
	}
	if len(matches) == 0 {
		return storage.Session{}, fmt.Errorf("%w: %s", storage.ErrSessionNotFound, ref)
	}
	if len(matches) > 1 {
		ids := make([]string, 0, len(matches))
		for _, session := range matches {
			ids = append(ids, session.ID)
		}
		return storage.Session{}, fmt.Errorf("ambiguous session slug %q: %s", ref, strings.Join(ids, ", "))
	}
	return matches[0], nil
}

func (s *Store) SaveSession(session storage.Session) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	current, err := s.loadSessionByID(session.ID)
	if err == nil {
		session.Goal = current.Goal
		session.Turn = current.Turn
	} else if !errors.Is(err, storage.ErrSessionNotFound) {
		return err
	}
	return s.saveSession(session)
}

func (s *Store) SaveSessionSnapshot(session storage.Session) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.saveSession(session)
}

func (s *Store) HasAgentTranscript(id string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.loadSessionByID(id); err != nil {
		return false, err
	}
	events, err := s.loadSessionEvents(id)
	if err != nil {
		return false, err
	}
	start := 0
	for i, event := range events {
		if event.Type == sessionevents.TypeAgentSwitch {
			start = i + 1
		}
	}
	for _, event := range events[start:] {
		if !slices.Contains(sessionevents.OutsideAgentTranscript, event.Type) {
			return true, nil
		}
	}
	if start > 0 {
		return false, nil
	}
	info, err := os.Stat(filepath.Join(s.sessionDir(id), "messages.jsonl"))
	if err != nil && !os.IsNotExist(err) {
		return false, err
	}
	return err == nil && info.Size() > 0, nil
}

func (s *Store) ReplaceRuntimeSessionID(id, oldID, newID string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	session, err := s.loadSessionByID(id)
	if err != nil {
		return false, err
	}
	if session.RuntimeRef == nil || session.RuntimeRef.SessionID != oldID {
		return false, nil
	}
	session.RuntimeRef.SessionID = newID
	if err := s.saveSession(session); err != nil {
		return false, err
	}
	return true, nil
}

func (s *Store) saveSession(session storage.Session) error {
	session = storage.CanonicalSessionQueue(session)
	if session.Status != storage.StatusRunning && session.Status != storage.StatusInterrupted {
		session.Turn = nil
	}
	if session.ID == "" {
		return fmt.Errorf("session id is empty")
	}
	if session.Runtime == "" {
		session.Runtime = storage.RuntimeACP
	}
	if session.Status == "" {
		session.Status = storage.StatusIdle
	}
	if session.Status != storage.StatusError {
		session.Error = ""
	}
	if session.CreatedAt.IsZero() {
		session.CreatedAt = time.Now().UTC()
	}
	if session.LastAttentionAt.IsZero() {
		storage.MarkSessionAttention(&session, storage.SessionAttentionAt(session))
	}
	session.UpdatedAt = time.Now().UTC()
	if err := s.EnsureSession(session.ID); err != nil {
		return err
	}
	data, err := stdjson.MarshalIndent(session, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(s.metaPath(session.ID), data, 0o644)
}

// SetArchived archives or restores a session together with its children.
func (s *Store) SetArchived(id string, archived bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.loadSessionByID(id); err != nil {
		return err
	}
	filter := storage.SessionFilter{IncludeChildren: true, IncludeSourced: true}
	sessions, err := s.listSessionsLocked(filter)
	if err != nil {
		return err
	}
	filter.Archived = true
	archivedSessions, err := s.listSessionsLocked(filter)
	if err != nil {
		return err
	}
	sessions = append(sessions, archivedSessions...)
	children := make(map[string][]storage.Session, len(sessions))
	for _, session := range sessions {
		children[session.ParentID] = append(children[session.ParentID], session)
	}
	seen := make(map[string]bool, len(sessions))
	for stack := []string{id}; len(stack) > 0; {
		current := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		if seen[current] {
			continue
		}
		seen[current] = true
		session, err := s.loadSessionByID(current)
		if err != nil {
			return err
		}
		session.Archived = archived
		if archived {
			session.Unread = false
		}
		if err := s.saveSession(session); err != nil {
			return err
		}
		for _, child := range children[current] {
			stack = append(stack, child.ID)
		}
	}
	return nil
}

func (s *Store) SetThreadSpace(id, spaceID string) error {
	session, err := s.loadSessionByID(id)
	if err != nil {
		return err
	}
	session.SpaceID = spaceID
	return s.saveSession(session)
}

// LoadBot finds no bot: this store keeps none.
func (s *Store) LoadBot(string) (storage.BotRecord, error) {
	return storage.BotRecord{}, storage.ErrBotNotFound
}

// DeleteSpaceLoops has nothing to delete: this store keeps no routines.
func (s *Store) DeleteSpaceLoops(string, time.Time) error {
	return nil
}

func (s *Store) SetPinned(id string, pinned bool) error {
	session, err := s.loadSessionByID(id)
	if err != nil {
		return err
	}
	session.Pinned = pinned
	if err := s.saveSession(session); err != nil {
		return err
	}
	children, err := s.ListSessions(storage.SessionFilter{ParentID: id, ParentOnly: true})
	if err != nil {
		return err
	}
	for _, child := range children {
		child.Pinned = pinned
		if err := s.saveSession(child); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) UpdateSessionTitle(id, title string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.updateSessionTitleLocked(id, title)
}

func (s *Store) UpdateSessionTitleFromRuntime(id, title string) (storage.Session, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	session, err := s.loadSessionByID(id)
	if err != nil {
		return storage.Session{}, false, err
	}
	if session.ManualTitle || session.TitleLocked {
		return session, false, nil
	}
	session.Title = title
	session.ManualTitle = false
	if err := s.saveSession(session); err != nil {
		return storage.Session{}, false, err
	}
	return session, true, nil
}

func (s *Store) UpdateSessionTitleFromAgent(id, title string) (storage.Session, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	session, err := s.loadSessionByID(id)
	if err != nil {
		return storage.Session{}, false, err
	}
	if session.ManualTitle {
		return session, false, nil
	}
	session.Title = title
	session.TitleLocked = true
	if err := s.saveSession(session); err != nil {
		return storage.Session{}, false, err
	}
	return session, true, nil
}

func (s *Store) UpdateGeneratedSessionTitle(id, title string) (storage.Session, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	session, err := s.loadSessionByID(id)
	if err != nil {
		return storage.Session{}, false, err
	}
	if session.ManualTitle || session.TitleLocked {
		return session, false, nil
	}
	session.Title = title
	session.TitleLocked = true
	if err := s.saveSession(session); err != nil {
		return storage.Session{}, false, err
	}
	return session, true, nil
}

func (s *Store) updateSessionTitleLocked(id, title string) error {
	session, err := s.loadSessionByID(id)
	if err != nil {
		return err
	}
	session.Title = title
	session.ManualTitle = true
	return s.saveSession(session)
}

func (s *Store) UpdateSessionStatus(id, status, errorMessage string, attentionAt time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	session, err := s.loadSessionByID(id)
	if err != nil {
		return err
	}
	session.Status = status
	if status == storage.StatusError {
		session.Error = errorMessage
	} else {
		session.Error = ""
	}
	if !attentionAt.IsZero() {
		storage.MarkSessionAttention(&session, attentionAt)
	}
	return s.saveSession(session)
}

func (s *Store) CompleteSession(id string, completedAt time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	session, err := s.loadSessionByID(id)
	if err != nil {
		return err
	}
	session.Status = storage.StatusIdle
	session.Error = ""
	session.Unread = true
	session.CompletedAt = completedAt
	if session.Turn != nil {
		session.CompletedTurnStartedAt = session.Turn.StartedAt
	}
	storage.MarkSessionAttention(&session, completedAt)
	return s.saveSession(session)
}

// SetBackgroundWork and ClearBackgroundWork keep nothing: only commitments,
// which JSON storage does not keep, read background work.
func (s *Store) SetBackgroundWork(string, bool) error {
	return nil
}

func (s *Store) ClearBackgroundWork() error {
	return nil
}

func (s *Store) SetThreadUnread(id string, unread bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	session, err := s.loadSessionByID(id)
	if err != nil {
		return err
	}
	session.Unread = unread
	return s.saveSession(session)
}

func (s *Store) ListSessions(filter storage.SessionFilter) ([]storage.Session, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.listSessionsLocked(filter)
}

func (s *Store) listSessionsLocked(filter storage.SessionFilter) ([]storage.Session, error) {
	entries, err := os.ReadDir(s.SessionsDir())
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	sessions := make([]storage.Session, 0, len(entries))
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		session, err := s.loadSessionByID(entry.Name())
		if err != nil {
			continue
		}
		if !storage.SessionMatchesFilter(session, filter) {
			continue
		}
		sessions = append(sessions, session)
	}
	sort.Slice(sessions, func(i, j int) bool {
		left := storage.SessionAttentionAt(sessions[i]).UnixMilli()
		right := storage.SessionAttentionAt(sessions[j]).UnixMilli()
		if left == right {
			return sessions[i].ID < sessions[j].ID
		}
		return left > right
	})
	if filter.Limit > 0 && len(sessions) > filter.Limit {
		sessions = sessions[:filter.Limit]
	}
	return sessions, nil
}

func (s *Store) LastRootSession() (storage.Session, error) {
	sessions, err := s.ListSessions(storage.SessionFilter{RootOnly: true, Limit: 1})
	if err != nil {
		return storage.Session{}, err
	}
	if len(sessions) == 0 {
		return storage.Session{}, fmt.Errorf("no root sessions found")
	}
	return sessions[0], nil
}

func (s *Store) TouchSessionAttention(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	session, err := s.loadSessionByID(id)
	if err != nil {
		return err
	}
	now := time.Now().UTC()
	session.UpdatedAt = now
	storage.MarkSessionAttention(&session, now)
	return s.saveSession(session)
}

func (s *Store) AddUsage(id string, usage storage.Usage) error {
	if usage.IsZero() {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	session, err := s.loadSessionByID(id)
	if err != nil {
		return err
	}
	total := usage.TotalTokens
	if total == 0 {
		total = usage.ComponentTotal()
	}
	session.Usage.InputTokens += usage.InputTokens
	session.Usage.CachedInputTokens += usage.CachedInputTokens
	session.Usage.CachedWriteTokens += usage.CachedWriteTokens
	session.Usage.OutputTokens += usage.OutputTokens
	session.Usage.ReasoningOutputTokens += usage.ReasoningOutputTokens
	session.Usage.TotalTokens += total
	if context := usage.ContextTokens; context > 0 {
		session.Usage.ContextTokens = context
	}
	if usage.ContextWindowTokens > 0 {
		session.Usage.ContextWindowTokens = usage.ContextWindowTokens
	}
	if err := s.saveSession(session); err != nil {
		return err
	}
	return s.appendUsageEvent(session, usage, total, usage.ContextTokens, time.Now().UTC())
}

func (s *Store) LoadMessages(id string) ([]provider.Message, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.loadMessages(id)
}

func (s *Store) loadMessages(id string) ([]provider.Message, error) {
	path := filepath.Join(s.sessionDir(id), "messages.jsonl")
	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	return unmarshalMessagesJSONL(data)
}

func (s *Store) SaveMessages(id string, messages []provider.Message) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.saveMessages(id, messages)
}

func (s *Store) AppendMessages(id string, messages ...provider.Message) error {
	if len(messages) == 0 {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.EnsureSession(id); err != nil {
		return err
	}
	path := filepath.Join(s.sessionDir(id), "messages.jsonl")
	if _, err := os.Stat(path); os.IsNotExist(err) {
		existing, err := s.loadMessages(id)
		if err != nil {
			return err
		}
		return s.saveMessages(id, append(existing, messages...))
	} else if err != nil {
		return err
	}
	if err := appendMessagesJSONL(path, messages); err != nil {
		return err
	}
	s.touchSession(id)
	return nil
}

func (s *Store) saveMessages(id string, messages []provider.Message) error {
	if err := s.EnsureSession(id); err != nil {
		return err
	}
	path := filepath.Join(s.sessionDir(id), "messages.jsonl")
	if _, err := os.Stat(path); err != nil && !os.IsNotExist(err) {
		return err
	}
	lines, err := marshalMessagesJSONL(messages)
	if err != nil {
		return err
	}
	if err := os.WriteFile(path, lines, 0o644); err != nil {
		return err
	}
	s.touchSession(id)
	return nil
}

func unmarshalMessagesJSONL(data []byte) ([]provider.Message, error) {
	dec := stdjson.NewDecoder(bytes.NewReader(data))
	var messages []provider.Message
	for {
		var message provider.Message
		if err := dec.Decode(&message); err != nil {
			if err == io.EOF {
				return messages, nil
			}
			return nil, err
		}
		messages = append(messages, message)
	}
}

func marshalMessagesJSONL(messages []provider.Message) ([]byte, error) {
	var out bytes.Buffer
	enc := stdjson.NewEncoder(&out)
	for _, message := range messages {
		if err := enc.Encode(message); err != nil {
			return nil, err
		}
	}
	return out.Bytes(), nil
}

func appendMessagesJSONL(path string, messages []provider.Message) error {
	file, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return err
	}
	defer file.Close()
	enc := stdjson.NewEncoder(file)
	for _, message := range messages {
		if err := enc.Encode(message); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) touchSession(id string) {
	if session, err := s.loadSessionByID(id); err == nil {
		session.UpdatedAt = time.Now().UTC()
		_ = s.saveSession(session)
	}
}

func (s *Store) sessionDir(id string) string {
	return filepath.Join(s.SessionsDir(), id)
}

func (s *Store) metaPath(id string) string {
	return filepath.Join(s.sessionDir(id), "meta.json")
}

func (s *Store) loadSessionByID(id string) (storage.Session, error) {
	data, err := os.ReadFile(s.metaPath(id))
	if os.IsNotExist(err) {
		return storage.Session{}, fmt.Errorf("%w: %s", storage.ErrSessionNotFound, id)
	}
	if err != nil {
		return storage.Session{}, err
	}
	var session storage.Session
	if err := stdjson.Unmarshal(data, &session); err != nil {
		return storage.Session{}, err
	}
	if session.Status == "" {
		session.Status = storage.StatusIdle
	}
	return storage.CanonicalSessionQueue(session), nil
}

var slugUnsafe = regexp.MustCompile(`[^a-z0-9]+`)

func defaultSlug(session storage.Session) string {
	if session.Title != "" {
		return session.Title
	}
	return "chat-" + time.Now().UTC().Format("2006-01-02-150405")
}

func normalizeSlug(value string) string {
	slug := strings.ToLower(strings.TrimSpace(value))
	slug = slugUnsafe.ReplaceAllString(slug, "-")
	slug = strings.Trim(slug, "-")
	if slug == "" {
		return "session"
	}
	if len(slug) > 64 {
		slug = strings.Trim(slug[:64], "-")
	}
	return slug
}

func (s *Store) uniqueSlug(value, currentID string) (string, error) {
	base := normalizeSlug(value)
	slug := base
	for i := 2; ; i++ {
		exists, err := s.slugExists(slug, currentID)
		if err != nil {
			return "", err
		}
		if !exists {
			return slug, nil
		}
		slug = fmt.Sprintf("%s-%d", base, i)
	}
}

func (s *Store) slugExists(slug, currentID string) (bool, error) {
	entries, err := os.ReadDir(s.SessionsDir())
	if os.IsNotExist(err) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	for _, entry := range entries {
		if !entry.IsDir() || entry.Name() == currentID {
			continue
		}
		session, err := s.loadSessionByID(entry.Name())
		if err != nil {
			continue
		}
		if session.Slug == slug {
			return true, nil
		}
	}
	return false, nil
}

func (s *Store) UpdateSessionModel(id, model, effort string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	session, err := s.loadSessionByID(id)
	if err != nil {
		return err
	}
	if session.Model != model {
		session.Usage.ContextWindowTokens = 0
	}
	session.Model = model
	session.ReasoningEffort = effort
	return s.saveSession(session)
}
