package botcommitment

const WakePrompt = "[owed] Your turn ended with unfinished tasks and no active worker or unmet prerequisite. Reconcile active tasks now: compare each result with its requested outcome and completion check; a finished worker/thread is not task completion. Deliver only reached outcomes with bot_task_update status completed and a message explaining how the check was met. Keep partial work in_progress and update next with what remains, ask an actual missing question with status waiting_for_user and message, stop it with a specific reason when no useful path remains, or cancel it. Stopped tasks remain dormant until explicitly resumed to pending with a justified message. Use bot_task_list for the full current list."

type Watch struct {
	Status    string
	CheckAtMS int64
	Retry     Retry
	Moving    bool
	Blocked   bool
	// Progress changes when the recorded worker count or turns ended change.
	Progress string
}

func (w Watch) unattended() bool {
	return active(w.Status) && !w.Moving && !w.Blocked
}

func (w Watch) Stalled() bool {
	return w.unattended() && w.Retry.Attempts > 0
}

// Owed also applies to queued wakes, which may outlive the work that caused them.
func (w Watch) Owed(nowMS int64) bool {
	return w.unattended() && w.CheckAtMS <= nowMS
}

// NextWake returns the retry to persist in the same write as the queued wake.
// botReady means the bot is available with no turn, queued work, or background work.
func (w Watch) NextWake(nowMS int64, botReady bool) (Retry, bool) {
	if !botReady || !w.Owed(nowMS) {
		return Retry{}, false
	}
	const maxAttempts = 4
	var attempts int64
	if w.Progress == w.Retry.Progress {
		if nowMS < w.Retry.AtMS {
			return Retry{}, false
		}
		attempts = min(max(w.Retry.Attempts, 0), maxAttempts)
	}
	return Retry{
		Progress: w.Progress,
		Attempts: min(maxAttempts, attempts+1),
		AtMS:     nowMS + min(300_000, int64(30_000)<<attempts),
	}, true
}
