package cloudsync_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
)

func TestCancelAndSteerThreadRequests(t *testing.T) {
	ctx := context.Background()
	var (
		mu          sync.Mutex
		cancelCalls int
		steerBodies []map[string]any
	)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/.well-known/jaz-server":
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "mode": "cloud", "auth": "oidc"})
		case r.URL.Path == "/v1/auth/me":
			_ = json.NewEncoder(w).Encode(map[string]any{"user_id": "u1", "org_id": "org1", "email": "u@example.com", "display_name": "Dev", "role": "member"})
		case r.URL.Path == "/v1/spaces":
			_ = json.NewEncoder(w).Encode(map[string]any{"spaces": []any{}})
		case r.URL.Path == "/v1/threads":
			mu.Lock()
			status := "running"
			if cancelCalls != 0 {
				status = "idle"
			}
			mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{
				"threads": []map[string]any{
					{
						"id": "th_1", "org_id": "org1", "owner_user_id": "u1", "run_id": "th_1",
						"title": "Active", "status": status,
						"updated_at": time.Now().UTC().Format(time.RFC3339),
					},
				},
			})
		case r.URL.Path == "/v1/usage/events":
			_ = json.NewEncoder(w).Encode(map[string]any{"events": []any{}})
		case r.URL.Path == "/v1/threads/th_1/cancel" && r.Method == http.MethodPost:
			mu.Lock()
			cancelCalls++
			mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{"canceled": true, "thread_id": "th_1"})
		case r.URL.Path == "/v1/threads/th_1/turns" && r.Method == http.MethodPost:
			_, _ = w.Write([]byte(`{"replayed":true,"turn":{"id":"old","status":"interrupted"}}`))
		case r.URL.Path == "/v1/threads/th_1/steer" && r.Method == http.MethodPost:
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			mu.Lock()
			steerBodies = append(steerBodies, body)
			mu.Unlock()
			w.WriteHeader(http.StatusAccepted)
			_ = json.NewEncoder(w).Encode(map[string]any{"mode": body["mode"], "action": "queued", "queued": true})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatalf("sqlite.New: %v", err)
	}
	defer store.Close()

	svc := cloudsync.New(store, nil)
	if _, err := svc.Connect(ctx, cloudsync.ConnectRequest{URL: srv.URL, Token: "tok-1"}); err != nil {
		t.Fatalf("Connect: %v", err)
	}

	if _, _, err := svc.SendThreadInput(ctx, svc.ActiveWorkspaceID(), "../evil", cloudsync.CancelTurn, nil); !errors.Is(err, cloudsync.ErrInvalidPath) {
		t.Fatalf("CancelThread invalid path err = %v, want ErrInvalidPath", err)
	}
	if _, _, err := svc.SendThreadInput(ctx, svc.ActiveWorkspaceID(), "../evil", cloudsync.SteerTurn, json.RawMessage(`{"text":"hi","mode":"steer"}`)); !errors.Is(err, cloudsync.ErrInvalidPath) {
		t.Fatalf("SendThreadInput invalid path err = %v, want ErrInvalidPath", err)
	}
	if _, _, err := svc.SendThreadInput(ctx, "stale-workspace", "th_1", cloudsync.SteerTurn, json.RawMessage(`{"text":"hi"}`)); !errors.Is(err, cloudsync.ErrWorkspaceChanged) {
		t.Fatalf("SendThreadInput after workspace switch err = %v, want ErrWorkspaceChanged", err)
	}

	raw, code, err := svc.SendThreadInput(ctx, svc.ActiveWorkspaceID(), "th_1", cloudsync.CancelTurn, nil)
	if err != nil || code != http.StatusOK || len(raw) == 0 {
		t.Fatalf("CancelThread failed: code=%d raw=%s err=%v", code, string(raw), err)
	}
	if _, err := svc.SyncNow(ctx); err != nil {
		t.Fatal(err)
	}
	sess, found, err := svc.GetSession(ctx, "th_1")
	if err != nil || !found || sess.Status != storage.StatusIdle {
		t.Fatalf("expected mirrored thread status idle after cancel, got found=%v status=%q err=%v", found, sess.Status, err)
	}

	if _, _, err := svc.SendThreadInput(ctx, svc.ActiveWorkspaceID(), "th_1", cloudsync.SubmitTurn, json.RawMessage(`{"client_request_id":"old","text":"previous input"}`)); err != nil {
		t.Fatal(err)
	}
	if reply, ok, err := svc.GetSession(ctx, "th_1"); err != nil || !ok || reply.Status != storage.StatusIdle {
		t.Fatalf("interrupted replay changed the current thread: status %q, err %v", reply.Status, err)
	}
	rawSteer, codeSteer, err := svc.SendThreadInput(ctx, svc.ActiveWorkspaceID(), "th_1", cloudsync.SteerTurn, json.RawMessage(`{"text":"switch to plan B","mode":"queue"}`))
	if err != nil || codeSteer != http.StatusAccepted || len(rawSteer) == 0 {
		t.Fatalf("SendThreadInput failed: code=%d raw=%s err=%v", codeSteer, string(rawSteer), err)
	}
	sess, found, err = svc.GetSession(ctx, "th_1")
	if err != nil || !found || sess.Status != storage.StatusIdle {
		t.Fatalf("queued steer overwrote synchronized status, got found=%v status=%q err=%v", found, sess.Status, err)
	}

	mu.Lock()
	defer mu.Unlock()
	if cancelCalls != 1 {
		t.Fatalf("expected 1 cancel call, got %d", cancelCalls)
	}
	if len(steerBodies) != 1 || steerBodies[0]["text"] != "switch to plan B" || steerBodies[0]["mode"] != "queue" {
		t.Fatalf("unexpected steer payload: %+v", steerBodies)
	}
}

func TestUpdateDeleteThreadAndDeleteSpaceMirrorSync(t *testing.T) {
	ctx := context.Background()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/.well-known/jaz-server":
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "mode": "cloud", "auth": "oidc"})
		case r.URL.Path == "/v1/auth/me":
			_ = json.NewEncoder(w).Encode(map[string]any{"user_id": "u1", "org_id": "org1", "email": "u@example.com", "display_name": "Dev", "role": "member"})
		case r.URL.Path == "/v1/spaces" && r.Method == http.MethodGet:
			_ = json.NewEncoder(w).Encode(map[string]any{"spaces": []map[string]any{{"id": "sp_1", "org_id": "org1", "name": "Q4", "visibility": "private"}}})
		case r.URL.Path == "/v1/spaces/sp_1" && r.Method == http.MethodDelete:
			_ = json.NewEncoder(w).Encode(map[string]any{"deleted": true, "id": "sp_1"})
		case r.URL.Path == "/v1/threads" && r.Method == http.MethodGet:
			_ = json.NewEncoder(w).Encode(map[string]any{
				"threads": []map[string]any{
					{"id": "th_1", "org_id": "org1", "owner_user_id": "u1", "run_id": "th_1", "title": "Old", "status": "idle", "updated_at": time.Now().UTC().Format(time.RFC3339)},
				},
			})
		case r.URL.Path == "/v1/threads/th_1" && r.Method == http.MethodPatch:
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id": "th_1", "org_id": "org1", "owner_user_id": "u1", "run_id": "th_1", "space_id": "sp_1", "title": "Renamed", "status": "idle", "updated_at": time.Now().UTC().Format(time.RFC3339),
			})
		case r.URL.Path == "/v1/threads/th_1" && r.Method == http.MethodDelete:
			_ = json.NewEncoder(w).Encode(map[string]any{"deleted": true, "id": "th_1"})
		case r.URL.Path == "/v1/usage/events":
			_ = json.NewEncoder(w).Encode(map[string]any{"events": []any{}})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatalf("sqlite.New: %v", err)
	}
	defer store.Close()
	svc := cloudsync.New(store, nil)
	if _, err := svc.Connect(ctx, cloudsync.ConnectRequest{URL: srv.URL, Token: "tok-1"}); err != nil {
		t.Fatalf("Connect: %v", err)
	}

	if _, code, err := svc.UpdateThread(ctx, svc.ActiveWorkspaceID(), "th_1", json.RawMessage(`{"title":"Renamed","space_id":"sp_1"}`)); err != nil || code != http.StatusOK {
		t.Fatalf("UpdateThread: code=%d err=%v", code, err)
	}
	sess, found, err := svc.GetSession(ctx, "th_1")
	if err != nil || !found || sess.Title != "Renamed" || sess.SpaceID != "sp_1" {
		t.Fatalf("expected mirrored renamed/moved session, got found=%v sess=%+v err=%v", found, sess, err)
	}

	if _, code, err := svc.DeleteThread(ctx, svc.ActiveWorkspaceID(), "th_1"); err != nil || code != http.StatusOK {
		t.Fatalf("DeleteThread: code=%d err=%v", code, err)
	}
	if _, found, err := svc.GetSession(ctx, "th_1"); err != nil || found {
		t.Fatalf("expected deleted thread removed from mirror, got found=%v err=%v", found, err)
	}

	if _, code, err := svc.DeleteSpace(ctx, "sp_1"); err != nil || code != http.StatusOK {
		t.Fatalf("DeleteSpace: code=%d err=%v", code, err)
	}
}
