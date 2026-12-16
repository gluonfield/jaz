package protocol

import (
	"encoding/hex"
	"slices"
	"strings"

	"github.com/gluonfield/jaz/protocol/appbundle"
)

type PushRegistration struct {
	InstallationID string   `json:"installation_id,omitempty"`
	Token          string   `json:"token"`
	Environment    string   `json:"environment"`
	WidgetToken    string   `json:"widget_token,omitempty"`
	WidgetApps     []string `json:"widget_apps,omitempty"`
}

func (r *PushRegistration) Normalize() {
	r.InstallationID = strings.TrimSpace(r.InstallationID)
	r.Environment = strings.TrimSpace(r.Environment)
	r.Token = strings.ToLower(strings.TrimSpace(r.Token))
	r.WidgetToken = strings.ToLower(strings.TrimSpace(r.WidgetToken))
}

func validPushToken(token string) bool {
	if len(token) < 32 || len(token) > 1024 {
		return false
	}
	_, err := hex.DecodeString(token)
	return err == nil
}

func (r PushRegistration) ValidTarget() bool {
	return len(r.InstallationID) <= 128 && validPushToken(r.Token) &&
		(r.Environment == "development" || r.Environment == "production")
}

func (r PushRegistration) Valid() bool {
	if r.InstallationID == "" || !r.ValidTarget() {
		return false
	}
	if len(r.WidgetApps) == 0 {
		return r.WidgetToken == ""
	}
	if len(r.WidgetApps) > 64 || r.WidgetToken == r.Token || !validPushToken(r.WidgetToken) {
		return false
	}
	for i, id := range r.WidgetApps {
		if !appbundle.ValidID(id) || slices.Contains(r.WidgetApps[:i], id) {
			return false
		}
	}
	return true
}
