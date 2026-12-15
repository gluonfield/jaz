package turnengine

import "slices"

type Action uint8

const (
	Idle Action = iota
	Start
	Steer
	Submit
	Enqueue
	Stop
	Replace
	Replay
	Conflict
	Edit
	Delete
	ReorderQueue
	PromoteNext
	Missing
)

type Mode string

const (
	SendMode      Mode = "send"
	ImmediateMode Mode = "immediate"
	SteerMode     Mode = "steer"
	QueueMode     Mode = "queue"
	InterruptMode Mode = "interrupt"
	CancelMode    Mode = "cancel"
	EditMode      Mode = "edit"
	DeleteMode    Mode = "delete"
	ReorderMode   Mode = "reorder"
	PromoteMode   Mode = "promote"
	RecoverMode   Mode = "recover"
)

func InputMode(mode string, strict bool) Mode {
	switch mode {
	case "", "steer":
		if strict {
			return SteerMode
		}
		return SendMode
	case "queue":
		return QueueMode
	case "interrupt":
		return InterruptMode
	default:
		return ""
	}
}

func QueueModeFor(op string) Mode {
	switch op {
	case "steer":
		return PromoteMode
	case "edit", "delete", "reorder":
		return Mode(op)
	default:
		return ""
	}
}

type State struct {
	ActiveID string
	Waiting  bool
	CanSteer bool
	Queue    []string
}

type Command struct {
	Mode       Mode
	ExpectedID string
	ID         string
	IDs        []string
}

func (s State) Decide(c Command) Action {
	matches := c.ExpectedID == "" || c.ExpectedID == s.ActiveID
	if !matches && (c.Mode == SteerMode || c.Mode == PromoteMode || c.Mode == ImmediateMode) {
		return Conflict
	}
	switch c.Mode {
	case RecoverMode:
		if s.ActiveID == "" && s.Waiting {
			return PromoteNext
		}
		return Idle
	case EditMode, DeleteMode, PromoteMode:
		if c.ID == "" || !slices.Contains(s.Queue, c.ID) {
			return Missing
		}
		if c.Mode == EditMode {
			return Edit
		}
		if c.Mode == DeleteMode {
			return Delete
		}
		if s.ActiveID == "" || !s.CanSteer {
			return Conflict
		}
		return Steer
	case ReorderMode:
		if _, ok := Reorder(s.Queue, c.IDs, func(id string) string { return id }); !ok {
			return Conflict
		}
		return ReorderQueue
	case ImmediateMode:
		if matches && s.ActiveID != "" && s.CanSteer {
			return Steer
		}
		fallthrough
	case CancelMode, InterruptMode:
		if s.ActiveID == "" {
			if c.Mode == CancelMode {
				return Idle
			}
			return Start
		}
		if c.ExpectedID != s.ActiveID {
			return Conflict
		}
		if c.Mode == CancelMode {
			return Stop
		}
		return Replace
	case SendMode, SteerMode, QueueMode:
		if s.ActiveID == "" && !s.Waiting {
			return Start
		}
		if c.Mode == QueueMode {
			return Enqueue
		}
		if matches && s.ActiveID != "" && s.CanSteer {
			return Steer
		}
		if c.Mode == SteerMode && s.ActiveID != "" {
			return Conflict
		}
		return Submit
	default:
		return Conflict
	}
}

type Receipt[T comparable] struct {
	Key         T
	Fingerprint string
	Steered     bool
	Discarded   bool
}

// A failed steer can fall back to a new turn. Both aliases must still
// match the original input, and the accepted turn wins over the steer.
func Resolve[T comparable](receipts []Receipt[T], fingerprint string) (Receipt[T], Action) {
	var turn, steer, empty Receipt[T]
	for _, r := range receipts {
		if r.Discarded || r.Fingerprint != fingerprint {
			return empty, Conflict
		}
		match := &turn
		if r.Steered {
			match = &steer
		}
		if *match != empty && match.Key != r.Key {
			return empty, Conflict
		}
		*match = r
	}
	if turn != empty {
		return turn, Replay
	}
	if steer != empty {
		return steer, Replay
	}
	return empty, Idle
}

type Lane uint8

const (
	Blocked Lane = iota
	Background
	Queued
	Submitted
)

// Each lane is FIFO. Hosts can supply just the head of each lane.
func Next[T any](items []T, lane func(T) Lane) (T, bool) {
	var next T
	var best Lane
	for _, item := range items {
		if priority := lane(item); priority > best {
			next, best = item, priority
			if best == Submitted {
				break
			}
		}
	}
	return next, best != Blocked
}

func Reorder[T any](items []T, ids []string, key func(T) string) ([]T, bool) {
	if len(items) != len(ids) {
		return nil, false
	}
	byID := make(map[string]T, len(items))
	for _, item := range items {
		byID[key(item)] = item
	}
	ordered := make([]T, 0, len(items))
	for _, id := range ids {
		item, ok := byID[id]
		if !ok || id == "" {
			return nil, false
		}
		ordered = append(ordered, item)
		delete(byID, id)
	}
	return ordered, true
}

type Delivery struct {
	StoredStatus string
	Steered      bool
	Waiting      bool
	Queued       bool
}

func (d Delivery) Status() string {
	if d.Steered {
		return "steered"
	}
	switch d.StoredStatus {
	case "interrupted", "completed", "failed":
		return d.StoredStatus
	}
	switch {
	case !d.Waiting:
		return "running"
	case d.Queued:
		return "queued"
	default:
		return "submitted"
	}
}
