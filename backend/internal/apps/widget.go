package apps

import (
	"context"
	"errors"
	"time"

	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol/appbundle"
)

const widgetScope = "app_widget"

func (s *Service) widget(ctx context.Context, id string) (appbundle.WidgetSnapshot, error) {
	app, err := s.store.GetApp(ctx, id)
	if err != nil {
		return appbundle.WidgetSnapshot{}, err
	}
	file, meta, err := s.openBundleFile(ctx, id, app.BundleSHA256, appbundle.WidgetPath)
	if err != nil {
		return appbundle.WidgetSnapshot{}, err
	}
	defer file.Close()
	w, err := appbundle.ReadPublishedWidget(file, meta.SHA256, app.Capabilities, app.AllowedTools)
	if errors.Is(err, appbundle.ErrInvalidManifest) {
		return appbundle.WidgetSnapshot{}, storage.ErrAppNotFound
	}
	if err != nil {
		return appbundle.WidgetSnapshot{}, err
	}
	snap := appbundle.WidgetSnapshot{ID: id, Title: app.Title, Bundle: app.BundleSHA256, Widget: w}
	if len(w.Fields) == 0 {
		return snap, nil
	}
	entry, err := s.store.GetAppKV(ctx, id, storage.AppKVScopePersonal, storage.AppKVLocalOwnerID, appbundle.WidgetKey)
	if err != nil && !errors.Is(err, storage.ErrAppNotFound) {
		return appbundle.WidgetSnapshot{}, err
	}
	if err := snap.LoadState(entry.Value, entry.Revision); err != nil {
		return appbundle.WidgetSnapshot{}, storage.ErrAppConflict
	}
	return snap, nil
}

func (s *Service) IssueWidget(ctx context.Context, id string) (appbundle.WidgetGrant, error) {
	snap, err := s.widget(ctx, id)
	if err != nil {
		return appbundle.WidgetGrant{}, err
	}
	key, err := s.signingKey()
	if err != nil {
		return appbundle.WidgetGrant{}, err
	}
	now := time.Now()
	expires := now.Add(24 * time.Hour).Unix()
	token, err := signHS256(key, TicketClaims{
		AppID: id, BundleSHA256: snap.Bundle, Scope: widgetScope, Iss: ticketIssuer, Aud: widgetScope,
		Iat: now.Unix(), Nbf: now.Unix(), Exp: expires,
	})
	return appbundle.WidgetGrant{Snapshot: snap, Ticket: token, Expires: expires}, err
}

// Widget tickets follow a loop's next publication for reads. Only the bundle
// the phone enabled can change state, once per displayed revision.
func (s *Service) Widget(ctx context.Context, token string, action *appbundle.WidgetAction) (appbundle.WidgetSnapshot, error) {
	key, err := s.signingKey()
	if err != nil {
		return appbundle.WidgetSnapshot{}, err
	}
	claims, err := verifyHS256(key, token, widgetScope, widgetScope)
	if err != nil {
		return appbundle.WidgetSnapshot{}, storage.ErrAppForbidden
	}
	if action != nil {
		s.publishMu.Lock()
		defer s.publishMu.Unlock()
	}
	snap, err := s.widget(ctx, claims.AppID)
	if err != nil {
		return appbundle.WidgetSnapshot{}, err
	}
	snap.ReadOnly = snap.Bundle != claims.BundleSHA256
	if action == nil {
		return snap, nil
	}
	value, err := snap.Apply(*action)
	if err != nil {
		return appbundle.WidgetSnapshot{}, storage.ErrAppKVConflict
	}
	entry, _, err := s.PutKV(ctx, snap.ID, storage.AppKVScopePersonal, appbundle.WidgetKey, value, &action.Revision)
	snap.Revision = entry.Revision
	return snap, err
}
