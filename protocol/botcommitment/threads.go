package botcommitment

import (
	"cmp"
	"slices"
	"time"

	"github.com/gluonfield/jaz/protocol"
)

type ThreadFacts struct {
	Workers     []Thread
	Assignments []Assignment
	Questions   map[string][]protocol.Event
}

type Thread struct {
	ID, Title, Description, Status string
	UpdatedAt                      time.Time
	Moving, Archived               bool
}

type Assignment struct {
	ThreadID, Name, Status    string
	ID, QuestionSeq, ClosedMS int64
}

func (facts ThreadFacts) Page(bot string, limit int) protocol.BotThreadPage {
	tasks := make(map[string][]Assignment, len(facts.Workers))
	for _, worker := range facts.Workers {
		tasks[worker.ID] = nil
	}
	targets := make(map[int64][]string)
	for _, a := range facts.Assignments {
		if _, visible := tasks[a.ThreadID]; !visible {
			continue
		}
		tasks[a.ThreadID] = append(tasks[a.ThreadID], a)
		if a.Status == WaitingForUser && a.QuestionSeq != 0 {
			targets[a.QuestionSeq] = append(targets[a.QuestionSeq], a.ThreadID)
		}
	}
	forms := make(map[string][]protocol.SessionEvent)
	for owner, events := range facts.Questions {
		for _, event := range protocol.BotQuestions(events, owner, nil) {
			id := owner
			if owner == bot {
				if err := event.Permission.BindWorker(targets[event.Seq]); err != nil {
					event.Permission.WorkerThreadID = ""
				}
				id = cmp.Or(event.Permission.WorkerThreadID, owner)
			}
			forms[id] = append(forms[id], event.Wire(nil))
		}
	}
	page := protocol.BotThreadPage{Threads: make([]protocol.BotThreadRow, 0, min(limit, len(facts.Workers))), Questions: forms[bot]}
	slices.SortFunc(facts.Workers, func(a, b Thread) int {
		return cmp.Or(b.UpdatedAt.Compare(a.UpdatedAt), cmp.Compare(a.ID, b.ID))
	})
	for _, w := range facts.Workers {
		row := w.row(tasks[w.ID], forms[w.ID])
		if row.Section == "resolved" || row.Section == "stopped" {
			if limit <= 0 {
				page.More = true
				continue
			}
			limit--
		}
		page.Threads = append(page.Threads, row)
	}
	return page
}

func (w Thread) row(tasks []Assignment, questions []protocol.SessionEvent) protocol.BotThreadRow {
	row := protocol.BotThreadRow{ID: w.ID, Title: w.Title, Description: w.Description, UpdatedAt: w.UpdatedAt, Questions: questions}
	if len(tasks) == 1 && row.Description == "" && tasks[0].Name != w.Title {
		row.Description = tasks[0].Name
	}
	var active, stopped bool
	var latest Assignment
	for _, task := range tasks {
		switch {
		case editable(task.Status):
			active = true
		case task.Status == Stopped:
			stopped = true
		default:
			if task.ClosedMS > latest.ClosedMS || task.ClosedMS == latest.ClosedMS && task.ID > latest.ID {
				latest = task
			}
		}
	}
	moving := !w.Archived && (w.Moving || w.Status == "running" || w.Status == "queued")
	switch {
	case len(questions) > 0:
		slices.SortFunc(questions, func(a, b protocol.SessionEvent) int {
			return cmp.Or(a.At.Compare(b.At), cmp.Compare(a.SessionID, b.SessionID), cmp.Compare(a.Seq, b.Seq))
		})
		row.Section = "waiting"
	case moving || active:
		row.Section = "working"
		row.Reviewing = active && !moving
	case stopped || latest.Status == Cancelled || w.Status == "interrupted" || w.Status == "failed" || w.Status == "error":
		row.Section = "stopped"
	default:
		row.Section = "resolved"
	}
	return row
}
