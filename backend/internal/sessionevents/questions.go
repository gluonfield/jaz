package sessionevents

import "github.com/gluonfield/jaz/protocol"

func Questions(events []Event) []ACPPermission {
	forms := protocol.QuestionEvents(events)
	questions := make([]ACPPermission, len(forms))
	for i, form := range forms {
		questions[i] = *form.Permission
	}
	return questions
}
