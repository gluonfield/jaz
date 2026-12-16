package appbundle

import "net/http"

func ReadWidgetRequest(w http.ResponseWriter, r *http.Request) (string, *WidgetAction, bool) {
	w.Header().Set("Cache-Control", "private, no-store")
	reject := func(status int) (string, *WidgetAction, bool) {
		w.WriteHeader(status)
		return "", nil, false
	}
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		w.Header().Set("Allow", "GET, POST")
		return reject(http.StatusMethodNotAllowed)
	}
	const header = "X-Jaz-Widget-Ticket"
	if r.ContentLength != 0 || len(r.Header.Values(header)) > 1 {
		return reject(http.StatusBadRequest)
	}
	ticket := r.Header.Get(header)
	if r.Method == http.MethodGet {
		return ticket, nil, true
	}
	match := r.Header.Get("If-Match")
	rev, err := ExpectedRevision(match, "", nil)
	if err != nil || rev == nil || match != RevisionETag(*rev) || len(r.Header.Values("If-Match")) != 1 {
		return reject(http.StatusPreconditionRequired)
	}
	kinds := r.Header.Values("X-Jaz-Widget-Action")
	fields := r.Header.Values("X-Jaz-Widget-Field")
	if len(kinds) != 1 || len(fields) != 1 || !fieldName.MatchString(fields[0]) {
		return reject(http.StatusBadRequest)
	}
	switch kinds[0] {
	case "increment", "decrement", "toggle", "cycle":
		return ticket, &WidgetAction{Revision: *rev, Kind: kinds[0], Field: fields[0]}, true
	default:
		return reject(http.StatusBadRequest)
	}
}
