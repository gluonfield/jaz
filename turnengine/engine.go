package turnengine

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
)

type State struct {
	ActiveID string
	Waiting  bool
	CanSteer bool
}

type Command struct {
	Mode string
	// A replacement must still target the turn its caller observed.
	ExpectedID string
}

func (s State) Decide(c Command) Action {
	if c.Mode == "cancel" || c.Mode == "interrupt" {
		if s.ActiveID == "" {
			if c.Mode == "cancel" {
				return Idle
			}
			return Start
		}
		if c.ExpectedID != s.ActiveID {
			return Conflict
		}
		if c.Mode == "cancel" {
			return Stop
		}
		return Replace
	}
	if s.ActiveID == "" && !s.Waiting {
		return Start
	}
	if c.Mode == "queue" {
		return Enqueue
	}
	if s.ActiveID != "" && s.CanSteer {
		return Steer
	}
	return Submit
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

func (a Action) Status() string {
	switch a {
	case Enqueue:
		return "queued"
	case Submit:
		return "submitted"
	case Steer:
		return "steered"
	case Stop:
		return "interrupted"
	default:
		return "running"
	}
}

func Delivery(steered, waiting, queued bool) Action {
	switch {
	case steered:
		return Steer
	case !waiting:
		return Start
	case queued:
		return Enqueue
	default:
		return Submit
	}
}
