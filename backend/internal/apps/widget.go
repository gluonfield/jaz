package apps

import (
	"context"
	"errors"
	"strconv"
	"time"

	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol/appbundle"
)

const (
	widgetScope = "app_widget"
	widgetKey   = "widget.count"
)

type WidgetSnapshot struct {
	ID       string           `json:"id"`
	Title    string           `json:"title"`
	Bundle   string           `json:"bundle"`
	Widget   appbundle.Widget `json:"widget"`
	Revision int64            `json:"revision"`
}

func (s *Service) widget(ctx context.Context, id string) (WidgetSnapshot, error) {
	app, err := s.store.GetApp(ctx, id)
	if err != nil {
		return WidgetSnapshot{}, err
	}
	file, err := s.readBundleFile(ctx, id, app.BundleSHA256, appbundle.WidgetPath)
	if err != nil {
		return WidgetSnapshot{}, err
	}
	w, err := appbundle.ParseWidget(file.Data, app.Capabilities, app.AllowedTools)
	if err != nil {
		return WidgetSnapshot{}, storage.ErrAppNotFound
	}
	snap := WidgetSnapshot{ID: id, Title: app.Title, Bundle: app.BundleSHA256, Widget: w}
	if w.Step == 0 {
		return snap, nil
	}
	entry, err := s.GetKV(ctx, id, storage.AppKVScopePersonal, widgetKey)
	if errors.Is(err, storage.ErrAppNotFound) {
		return snap, nil
	}
	if err != nil {
		return WidgetSnapshot{}, err
	}
	n, err := strconv.Atoi(entry.Value)
	if err != nil || n < 0 || n > appbundle.MaxWidgetValue {
		return WidgetSnapshot{}, storage.ErrAppConflict
	}
	snap.Widget.Value = n
	snap.Revision = entry.Revision
	return snap, nil
}

type WidgetGrant struct {
	Snapshot WidgetSnapshot `json:"snapshot"`
	Ticket   string         `json:"ticket"`
	Expires  int64          `json:"expires"`
}

func (s *Service) IssueWidget(ctx context.Context, id string) (WidgetGrant, error) {
	snap, err := s.widget(ctx, id)
	if err != nil {
		return WidgetGrant{}, err
	}
	key, err := s.signingKey()
	if err != nil {
		return WidgetGrant{}, err
	}
	now := time.Now()
	expires := now.Add(24 * time.Hour).Unix()
	token, err := signHS256(key, TicketClaims{
		AppID: id, BundleSHA256: snap.Bundle, Scope: widgetScope, Iss: ticketIssuer, Aud: widgetScope,
		Iat: now.Unix(), Nbf: now.Unix(), Exp: expires,
	})
	return WidgetGrant{Snapshot: snap, Ticket: token, Expires: expires}, err
}

// Widget tickets follow a loop's next publication for reads. Only the bundle
// the phone enabled can change the counter, once per displayed revision.
func (s *Service) Widget(ctx context.Context, token string, increment *int64) (WidgetSnapshot, error) {
	key, err := s.signingKey()
	if err != nil {
		return WidgetSnapshot{}, err
	}
	claims, err := verifyHS256(key, token, widgetScope, widgetScope)
	if err != nil {
		return WidgetSnapshot{}, storage.ErrAppForbidden
	}
	if increment != nil {
		s.publishMu.Lock()
		defer s.publishMu.Unlock()
	}
	snap, err := s.widget(ctx, claims.AppID)
	if err != nil {
		return WidgetSnapshot{}, err
	}
	w := &snap.Widget
	if snap.Bundle != claims.BundleSHA256 || w.Value+w.Step > appbundle.MaxWidgetValue {
		w.Step = 0
	}
	if increment == nil {
		return snap, nil
	}
	if w.Step == 0 || snap.Revision != *increment {
		return WidgetSnapshot{}, storage.ErrAppKVConflict
	}
	w.Value += w.Step
	entry, _, err := s.PutKV(ctx, snap.ID, storage.AppKVScopePersonal, widgetKey, strconv.Itoa(w.Value), increment)
	snap.Revision = entry.Revision
	return snap, err
}
