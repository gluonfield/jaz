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
	ThreadID, Name, Status              string
	ID, QuestionSeq, OpenedMS, ClosedMS int64
}

func (facts ThreadFacts) Page(bot string, limit int) protocol.BotThreadPage {
	tasks := make(map[string][]Assignment)
	for _, a := range facts.Assignments {
		tasks[a.ThreadID] = append(tasks[a.ThreadID], a)
	}
	questions := facts.threadQuestions(bot, tasks)
	page := protocol.BotThreadPage{Threads: make([]protocol.BotThreadRow, 0, min(limit, len(facts.Workers))), Questions: questions[bot]}
	slices.SortFunc(facts.Workers, func(a, b Thread) int {
		return cmp.Or(b.UpdatedAt.Compare(a.UpdatedAt), cmp.Compare(a.ID, b.ID))
	})
	for _, w := range facts.Workers {
		row := w.row(tasks[w.ID], questions[w.ID])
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

func (a Assignment) waiting() bool {
	return a.Status == WaitingForUser && a.ClosedMS == 0
}

func (facts ThreadFacts) threadQuestions(bot string, tasks map[string][]Assignment) map[string][]protocol.SessionEvent {
	targets := make(map[int64][]string)
	for _, w := range facts.Workers {
		for _, a := range tasks[w.ID] {
			if a.waiting() && a.QuestionSeq > 0 && !slices.Contains(targets[a.QuestionSeq], w.ID) {
				targets[a.QuestionSeq] = append(targets[a.QuestionSeq], w.ID)
			}
		}
	}
	questions := make(map[string][]protocol.SessionEvent)
	for _, event := range facts.Questions[bot] {
		m := event.RoomMessage
		if event.Type != protocol.TypeRoomMessage || event.SessionID != bot || m == nil || m.Speaker != "bot" || m.Text == "" {
			continue
		}
		for _, id := range targets[event.Seq] {
			questions[id] = append(questions[id], event.Wire(nil))
		}
	}
	for owner, events := range facts.Questions {
		for _, event := range protocol.BotQuestions(events, owner, nil) {
			id := owner
			if owner == bot {
				if err := event.Permission.BindWorker(targets[event.Seq]); err != nil {
					event.Permission.WorkerThreadID = ""
				}
				id = cmp.Or(event.Permission.WorkerThreadID, owner)
			}
			questions[id] = append(questions[id], event.Wire(nil))
		}
	}
	return questions
}

func (w Thread) row(tasks []Assignment, questions []protocol.SessionEvent) protocol.BotThreadRow {
	moving := !w.Archived && (w.Moving || w.Status == "running" || w.Status == "queued")
	row := protocol.BotThreadRow{ID: w.ID, Title: w.Title, Description: w.Description, UpdatedAt: w.UpdatedAt}
	if len(tasks) == 1 && row.Description == "" && tasks[0].Name != w.Title {
		row.Description = tasks[0].Name
	}
	var working, waiting, stopped bool
	var latest Assignment
	for _, task := range tasks {
		switch {
		case task.waiting():
			waiting = true
		case active(task.Status):
			working = true
		case task.Status == Stopped:
			stopped = true
		default:
			if task.ClosedMS > latest.ClosedMS || task.ClosedMS == latest.ClosedMS && task.ID > latest.ID {
				latest = task
			}
		}
	}
	row.Questions = slices.DeleteFunc(questions, func(q protocol.SessionEvent) bool {
		if q.Type == protocol.TypeRoomMessage {
			return moving
		}
		return q.SessionID == w.ID && questionTasksClosed(tasks, q.At.UnixMilli())
	})
	switch {
	case len(row.Questions) > 0 || waiting && !moving:
		slices.SortFunc(row.Questions, func(a, b protocol.SessionEvent) int {
			return cmp.Or(a.At.Compare(b.At), cmp.Compare(a.SessionID, b.SessionID), cmp.Compare(a.Seq, b.Seq))
		})
		row.Section = "waiting"
	case moving || working:
		row.Section = "working"
		row.Reviewing = !moving
	case stopped || latest.Status == Cancelled || w.Status == "interrupted" || w.Status == "failed" || w.Status == "error":
		row.Section = "stopped"
	default:
		row.Section = "resolved"
	}
	return row
}

// Worker forms have no task ID. Keep the question if any task open when
// it was asked still needs work, or if it predates all linked tasks.
func questionTasksClosed(tasks []Assignment, at int64) bool {
	closed := false
	for _, task := range tasks {
		if task.OpenedMS > at {
			continue
		}
		if task.ClosedMS == 0 {
			return false
		}
		closed = closed || task.ClosedMS >= at
	}
	return closed
}
