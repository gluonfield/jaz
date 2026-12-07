// Package swarm defines the durable board, roster and coordination rules.
package swarm

import (
	"slices"
	"strings"
	"time"
)

const EventUpdated = "swarm_updated"

type Swarm struct {
	ThreadID string `json:"thread_id"`
	Title    string `json:"title"`
	HeadSeq  int64  `json:"head_seq"`
}

type MemberState string

const (
	Waiting MemberState = "waiting"
	Working MemberState = "working"
	Stopped MemberState = "stopped"
	Killed  MemberState = "killed"
)

type SwarmMember struct {
	ThreadID string      `json:"thread_id"`
	Name     string      `json:"name"`
	ParentID string      `json:"parent_id,omitempty"`
	Agent    string      `json:"agent"`
	Model    string      `json:"model,omitempty"`
	State    MemberState `json:"state"`
	Cursor
}

type Cursor struct {
	LastReadSeq   int64     `json:"last_read_seq"`
	LastNudgedSeq int64     `json:"last_nudged_seq"`
	WaitSince     time.Time `json:"wait_since,omitzero"`
	PendingSeq    int64     `json:"-"`
}

type SwarmMessage struct {
	Seq         int64     `json:"seq"`
	Author      string    `json:"author"`
	Text        string    `json:"text"`
	At          time.Time `json:"at"`
	Mentions    []string  `json:"mentions,omitempty"`
	Screenshots []string  `json:"screenshots,omitempty"`
}

type SwarmPlan struct {
	Goal   SwarmGoal    `json:"goal"`
	Groups []SwarmGroup `json:"groups,omitempty"`
	Done   bool         `json:"done,omitempty"`
}

type SwarmGoal struct {
	Title string `json:"title"`
	Line  string `json:"line,omitempty"`
}

type SwarmGroup struct {
	Title string      `json:"title"`
	Tasks []SwarmTask `json:"tasks"`
}

type SwarmTask struct {
	Title  string `json:"title"`
	Member string `json:"member,omitempty"`
	Done   bool   `json:"done,omitempty"`
}

type SwarmOverview struct {
	Swarm
	Members  []SwarmMember  `json:"members"`
	Messages []SwarmMessage `json:"messages"`
	Plan     *SwarmPlan     `json:"plan,omitempty"`
}

type Board struct {
	Swarm
	Members    []SwarmMember
	Plan       *SwarmPlan
	ProgressAt time.Time
	Alerted    bool
}

func (b *Board) SetMemberState(threadID string, state MemberState, now time.Time) {
	for i := range b.Members {
		member := &b.Members[i]
		if member.ThreadID != threadID || member.State == Killed || member.State == state {
			continue
		}
		if state == Working || state == Killed {
			member.WaitSince = time.Time{}
		} else if member.WaitSince.IsZero() {
			member.WaitSince = now
		}
		member.State = state
		return
	}
}

func (b *Board) Post(author, body string, now time.Time) SwarmMessage {
	return b.append(author, body, ResolveTargets(ParseMentions(body), author, b.Members), now)
}

func (b *Board) Address(author, name, body string, now time.Time) SwarmMessage {
	var targets []string
	for _, member := range b.Members {
		if member.Name == name && member.State != Killed && name != author {
			targets = []string{name}
			break
		}
	}
	return b.append(author, "@"+name+" "+body, targets, now)
}

func (b *Board) append(author, body string, targets []string, now time.Time) SwarmMessage {
	b.HeadSeq++
	for i := range b.Members {
		member := &b.Members[i]
		if slices.Contains(targets, member.Name) {
			member.PendingSeq = b.HeadSeq
		}
	}
	return SwarmMessage{Seq: b.HeadSeq, Author: author, Text: body, At: now, Mentions: targets, Screenshots: ParseScreenshots(body)}
}

func (b *Board) Progress(now time.Time) {
	b.ProgressAt = now
	b.Alerted = false
}

func (m SwarmMember) PendingWake() (int64, bool) {
	return m.PendingSeq, (m.State == Waiting || m.State == Stopped) && m.PendingSeq > max(m.LastReadSeq, m.LastNudgedSeq)
}

func (b Board) Stall(now time.Time, delay time.Duration) bool {
	if b.Alerted || len(b.Members) < 2 || b.Plan == nil || b.Plan.Done {
		return false
	}
	since := b.ProgressAt
	workers := 0
	for _, member := range b.Members {
		if member.State == Killed {
			continue
		}
		if member.State == Working {
			return false
		}
		if _, pending := member.PendingWake(); pending {
			return false
		}
		if member.ThreadID != b.ThreadID {
			workers++
		}
		if member.WaitSince.After(since) {
			since = member.WaitSince
		}
	}
	return workers > 0 && !since.IsZero() && !now.Before(since.Add(delay))
}

func GroupMember(name, group string) bool {
	suffix, ok := strings.CutPrefix(name, group+"-")
	return ok && suffix != "" && strings.Trim(suffix, "0123456789") == ""
}
