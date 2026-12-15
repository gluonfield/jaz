package cloudsync

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"time"

	"github.com/gluonfield/jaz/protocol"
)

var ErrTurnFenced = errors.New("local turn is no longer active")

type LocalTurnRef struct {
	RunnerID    string
	WorkspaceID string
	ThreadID    string
	TurnID      string
	Epoch       int64
}

func isTurnFencedError(err error) bool {
	var uerr *UpstreamError
	if !errors.As(err, &uerr) {
		return false
	}
	if uerr.StatusCode == http.StatusForbidden || uerr.StatusCode == http.StatusNotFound {
		return true
	}
	if uerr.StatusCode != http.StatusConflict || len(uerr.Body) == 0 {
		return false
	}
	var payload struct {
		Code string `json:"code"`
	}
	return json.Unmarshal(uerr.Body, &payload) == nil && payload.Code == "turn_fenced"
}

func postLocalTurn[T any](ctx context.Context, s *Service, ref LocalTurnRef, operation string, req any) (T, error) {
	var response T
	path := "/v1/threads/local-leases"
	if ref.ThreadID != "" {
		if err := validatePathSegment(ref.ThreadID); err != nil {
			return response, err
		}
		path = "/v1/threads/" + url.PathEscape(ref.ThreadID) + "/local-turns"
		if operation != "" {
			if err := validatePathSegment(ref.TurnID); err != nil {
				return response, err
			}
			path += "/" + url.PathEscape(ref.TurnID) + "/" + operation
		}
	}
	acc, ok := s.currentAccountToken(ref.WorkspaceID)
	if !ok || acc.Token == "" {
		return response, ErrNotConnected
	}
	raw, _, err := s.clientFor(acc.ID).doJSON(ctx, http.MethodPost, acc.BaseURL, path, acc.Token, req)
	if isTurnFencedError(err) {
		err = errors.Join(ErrTurnFenced, err)
	}
	if err == nil {
		err = json.Unmarshal(raw, &response)
	}
	return response, err
}

func (s *Service) PollLocalLeases(ctx context.Context, workspace string, runners []protocol.LocalRunner) ([]string, error) {
	offers, err := postLocalTurn[protocol.LocalLeaseOffers](ctx, s, LocalTurnRef{WorkspaceID: workspace}, "", protocol.LocalLeasePoll{Runners: runners})
	return offers.Threads, err
}

func (s *Service) ClaimLocalTurn(ctx context.Context, workspace string, runner protocol.LocalRunner) (protocol.LocalTurnLease, error) {
	ref := LocalTurnRef{WorkspaceID: workspace, ThreadID: runner.ThreadID}
	lease, err := postLocalTurn[protocol.LocalTurnLease](ctx, s, ref, "", protocol.LocalTurnRequest{RunnerID: runner.RunnerID, ClaimNext: true, ActiveTurnID: runner.ActiveTurnID})
	if err != nil || lease.Turn.ID == "" {
		return lease, err
	}
	turn := lease.Turn
	if turn.ThreadID != runner.ThreadID || validatePathSegment(turn.ID) != nil || turn.TurnEpoch <= 0 || !lease.LeaseUntil.After(time.Now()) {
		return protocol.LocalTurnLease{}, errors.New("invalid Cloud local turn lease")
	}
	if lease.Input == nil && (!lease.Replayed || runner.ActiveTurnID != turn.ID) {
		return protocol.LocalTurnLease{}, errors.New("missing input for new Cloud local turn")
	}
	return lease, nil
}

func (s *Service) AppendLocalTurnEvents(ctx context.Context, ref LocalTurnRef, request protocol.AppendLocalTurnEventsRequest) (time.Time, error) {
	request.RunnerID = ref.RunnerID
	request.TurnEpoch = ref.Epoch
	type receipt struct {
		LeaseUntil time.Time `json:"lease_until"`
	}
	resp, err := postLocalTurn[receipt](ctx, s, ref, "events", request)
	return resp.LeaseUntil, err
}

func (s *Service) CompleteLocalTurn(ctx context.Context, ref LocalTurnRef, req protocol.CompleteLocalTurnRequest) error {
	req.TurnEpoch = ref.Epoch
	req.RunnerID = ref.RunnerID
	type receipt struct {
		Thread wireThread `json:"thread"`
	}
	resp, err := postLocalTurn[receipt](ctx, s, ref, "complete", req)
	if err == nil && s.ActiveWorkspaceID() == ref.WorkspaceID {
		if resp.Thread.ID == ref.ThreadID {
			thread := resp.Thread.toStorage()
			thread.AccountID = ref.WorkspaceID
			_ = s.store.UpsertCloudThread(ctx, ref.WorkspaceID, thread)
		}
		s.TriggerSync()
	}
	return err
}

func (s *Service) OpenWorkspaceRunFile(ctx context.Context, workspace, runID, relpath string) (*http.Response, error) {
	acc, ok := s.currentAccountToken(workspace)
	if !ok || acc.Token == "" {
		return nil, ErrNotConnected
	}
	return s.clientFor(acc.ID).openRunFile(ctx, acc.BaseURL, acc.Token, runID, relpath)
}
