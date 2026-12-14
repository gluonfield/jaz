// Package threadcontext builds the read_thread view from a backend's visible records and events.
package threadcontext

import (
	"cmp"
	"errors"
	"sort"
	"strings"
	"time"
	"unicode"

	"github.com/gluonfield/jaz/protocol"
)

const IncludeToolsNone = "none"

type Request struct {
	Session      string `json:"threadId"`
	Query        string `json:"query,omitempty"`
	Limit        int    `json:"limit,omitempty"`
	Context      int    `json:"context,omitempty"`
	BeforeSeq    int64  `json:"before_seq,omitempty"`
	AfterSeq     int64  `json:"after_seq,omitempty"`
	AroundSeq    int64  `json:"around_seq,omitempty"`
	IncludeTools string `json:"include_tools,omitempty"`
	MaxTextChars int    `json:"max_text_chars,omitempty"`
}

type Response struct {
	Session       Session        `json:"thread"`
	Mode          string         `json:"mode"`
	Query         string         `json:"query,omitempty"`
	Messages      []Message      `json:"messages"`
	MatchCount    int            `json:"match_count,omitempty"`
	ToolCounts    map[string]int `json:"tool_counts,omitempty"`
	HasMoreBefore bool           `json:"has_more_before,omitempty"`
	HasMoreAfter  bool           `json:"has_more_after,omitempty"`
	NextBeforeSeq int64          `json:"next_before_seq,omitempty"`
	NextAfterSeq  int64          `json:"next_after_seq,omitempty"`
	Truncated     bool           `json:"truncated,omitempty"`
}

type Session struct {
	ID           string    `json:"threadId"`
	Slug         string    `json:"slug"`
	Title        string    `json:"title,omitempty"`
	ParentID     string    `json:"parent_id,omitempty"`
	Status       string    `json:"status"`
	Runtime      string    `json:"runtime"`
	Agent        string    `json:"agent,omitempty"`
	MessageCount int       `json:"message_count"`
	UpdatedAt    time.Time `json:"updated_at"`
}

type Message struct {
	Seq           int64     `json:"seq"`
	Role          string    `json:"role"`
	Text          string    `json:"text,omitempty"`
	DeliveryError string    `json:"delivery_error,omitempty"`
	Tools         []Tool    `json:"tools,omitempty"`
	CreatedAt     time.Time `json:"created_at"`
	Matched       bool      `json:"matched,omitempty"`
	Truncated     bool      `json:"truncated,omitempty"`
}

type Tool struct {
	Name string `json:"name,omitempty"`
}

// Record keeps searchable tool detail out of the response.
type Record struct {
	Message
	SearchDetail string `json:"-"`
}

// FromEvents consumes the backend’s projected, visible history in order.
func FromEvents(id string, events []protocol.Event, bot bool) []Record {
	var records []Record
	for _, event := range events {
		m := Message{Seq: cmp.Or(event.FirstSeq, event.Seq), Role: "assistant", CreatedAt: event.At}
		switch {
		case bot && event.SessionID == id && event.RoomMessage != nil && event.RoomMessage.Speaker == "bot":
			m.Text = event.RoomMessage.Text
		case event.ACP == nil || event.ACP.ID != id:
			continue
		case !bot && event.Type == protocol.TypeACPMessage && event.ACP.AssistantPhase != protocol.PhaseCommentary:
			m.Text = event.Content
		case event.Type == "acp_tool":
			for _, call := range event.ACP.ToolCalls {
				m.Tools = append(m.Tools, Tool{Name: cmp.Or(call.ToolName, call.Title, "unknown")})
			}
		}
		if m.Text != "" || len(m.Tools) > 0 {
			records = append(records, Record{Message: m})
		}
	}
	return records
}

func (req Request) validate() error {
	cursors := 0
	for _, seq := range []int64{req.BeforeSeq, req.AfterSeq, req.AroundSeq} {
		if seq < 0 {
			return errors.New("sequence cursors must be positive")
		}
		if seq > 0 {
			cursors++
		}
	}
	if cursors > 1 || cursors > 0 && strings.TrimSpace(req.Query) != "" {
		return errors.New("use either query or one sequence cursor")
	}
	if req.Limit < 0 || req.MaxTextChars < 0 || req.Context < 0 || req.Context > 4 {
		return errors.New("invalid limit, max_text_chars or context")
	}
	switch strings.ToLower(strings.TrimSpace(req.IncludeTools)) {
	case "", IncludeToolsNone, "summary":
		return nil
	}
	return errors.New("include_tools must be none or summary")
}

// Read consumes records in cursor order. Match full text before truncating the selected page.
func (req Request) Read(session Session, records []Record) (Response, error) {
	if err := req.validate(); err != nil {
		return Response{}, err
	}
	out := Response{Session: session, Mode: "tail", Messages: []Message{}, ToolCounts: map[string]int{}}
	hideTools := strings.EqualFold(strings.TrimSpace(req.IncludeTools), IncludeToolsNone)
	visible := make([]Record, 0, len(records))
	for _, r := range records {
		r.Text = strings.TrimSpace(r.Text)
		for _, tool := range r.Tools {
			out.ToolCounts[cmp.Or(tool.Name, "unknown")]++
		}
		if hideTools {
			r.Tools = nil
		}
		if r.Text != "" || len(r.Tools) != 0 {
			visible = append(visible, r)
		}
	}
	out.Session.MessageCount = len(visible)
	limit := min(cmp.Or(req.Limit, 16), 60)
	out.Query = strings.TrimSpace(req.Query)
	if out.Query != "" {
		out.search(visible, limit, req.Context)
	} else {
		out.page(visible, limit, req)
	}
	maxChars := min(cmp.Or(req.MaxTextChars, 2000), 8000)
	for i := range out.Messages {
		m := &out.Messages[i]
		if text := []rune(m.Text); len(text) > maxChars {
			m.Text, m.Truncated = string(text[:maxChars])+"...", true
		}
	}
	return out, nil
}

func (out *Response) page(records []Record, limit int, req Request) {
	index := func(seq int64) int {
		return sort.Search(len(records), func(i int) bool { return records[i].Seq >= seq })
	}
	start, end := max(0, len(records)-limit), len(records)
	switch {
	case req.BeforeSeq > 0:
		out.Mode = "before"
		end = index(req.BeforeSeq)
		start = max(0, end-limit)
	case req.AfterSeq > 0:
		out.Mode = "after"
		start = sort.Search(len(records), func(i int) bool { return records[i].Seq > req.AfterSeq })
		end = min(len(records), start+limit)
	case req.AroundSeq > 0:
		out.Mode = "around"
		start = min(start, max(0, index(req.AroundSeq)-limit/2))
		end = min(len(records), start+limit)
	}
	for _, r := range records[start:end] {
		out.Messages = append(out.Messages, r.Message)
	}
	out.HasMoreBefore, out.HasMoreAfter = start > 0, end < len(records)
	if start < end && out.HasMoreBefore {
		out.NextBeforeSeq = records[start].Seq
	}
	if start < end && out.HasMoreAfter {
		out.NextAfterSeq = records[end-1].Seq
	}
}

func SearchTokens(query string) []string {
	return strings.FieldsFunc(strings.ToLower(query), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r)
	})
}

func (out *Response) search(records []Record, limit, radius int) {
	out.Mode = "query"
	tokens := SearchTokens(out.Query)
	if len(tokens) == 0 {
		return
	}
	selected := map[int]bool{}
	add := func(i int) {
		if i < 0 || i >= len(records) || selected[i] {
			return
		}
		if len(selected) == limit {
			out.Truncated = true
			return
		}
		selected[i] = true
	}
nextRecord:
	for i, r := range records {
		text := r.Text + "\n" + r.SearchDetail
		for _, tool := range r.Tools {
			text += "\n" + tool.Name
		}
		text = strings.ToLower(text)
		for _, token := range tokens {
			if !strings.Contains(text, token) {
				continue nextRecord
			}
		}
		out.MatchCount++
		records[i].Matched = true
		add(i)
	}
	for i, r := range records {
		if r.Matched && selected[i] {
			for distance := 1; distance <= radius; distance++ {
				add(i - distance)
				add(i + distance)
			}
		}
	}
	for i, r := range records {
		if selected[i] {
			out.Messages = append(out.Messages, r.Message)
		}
	}
}
