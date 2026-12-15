package server

import (
	"cmp"
	"context"
	"errors"
	"sync"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/cloudlocal"
	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol"
)

func (s *Server) RunCloudLeases(ctx context.Context) {
	bridge, ok := s.Cloud.(cloudLocalTurnBridge)
	if !ok || s.ACP == nil {
		return
	}
	var claiming sync.Map
	ticker := time.NewTicker(3 * time.Second)
	defer ticker.Stop()
	for {
		workspace := s.activeWorkspaceID()
		if workspace != storage.LocalWorkspaceID {
			err := s.pollCloudLeases(ctx, bridge, workspace, func(binding protocol.LocalRunner) {
				key := cloudLocalKey(workspace, binding.ThreadID)
				if _, busy := claiming.LoadOrStore(key, true); busy {
					return
				}
				go func() {
					defer claiming.Delete(key)
					if err := s.claimCloudLease(ctx, bridge, workspace, binding); err != nil && ctx.Err() == nil {
						s.logger().Warn("claim native turn", "thread", binding.ThreadID, "error", err)
					}
				}()
			})
			if err != nil && ctx.Err() == nil && !errors.Is(err, cloudsync.ErrNotConnected) {
				s.logger().Warn("poll native leases", "error", err)
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (s *Server) pollCloudLeases(ctx context.Context, bridge cloudLocalTurnBridge, workspace string, claim func(protocol.LocalRunner)) error {
	runners, err := s.Store.ListSessions(storage.SessionFilter{WorkspaceID: workspace, SourceType: storage.SourceCloudLocalExec, IncludeChildren: true, IncludeSourced: true})
	if err != nil || len(runners) == 0 {
		return err
	}
	bindings := make([]protocol.LocalRunner, 0, len(runners))
	for _, runner := range runners {
		binding := protocol.LocalRunner{ThreadID: runner.SourceID, RunnerID: runner.ID}
		if active, ok := s.activeLocalTurns.Load(cloudLocalKey(workspace, runner.SourceID)); ok {
			binding.ActiveTurnID = active.(*activeCloudLocalTurn).turnID
			binding.CanSteer = s.ACP.CanSteer(runner.ID)
		}
		bindings = append(bindings, binding)
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	offers, err := bridge.PollLocalLeases(ctx, workspace, bindings)
	if err != nil {
		return err
	}
	for _, id := range offers {
		for _, binding := range bindings {
			if binding.ThreadID == id {
				claim(binding)
				break
			}
		}
	}
	return nil
}

func (s *Server) claimCloudLease(ctx context.Context, bridge cloudLocalTurnBridge, workspace string, runner protocol.LocalRunner) error {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	lease, err := bridge.ClaimLocalTurn(ctx, workspace, runner)
	if err != nil || lease.Turn.ID == "" || workspace != s.activeWorkspaceID() {
		return err
	}
	key := cloudLocalKey(workspace, runner.ThreadID)
	active := &activeCloudLocalTurn{runnerID: runner.RunnerID, turnID: lease.Turn.ID, admission: cancel, finished: make(chan *sessionevents.ACPEvent, 1)}
	if current, loaded := s.activeLocalTurns.Load(key); loaded {
		running := current.(*activeCloudLocalTurn)
		if running.turnID != lease.Turn.ID {
			s.cancelCloudLocalTurn(workspace, runner.ThreadID, running.turnID)
			return nil
		}
		for _, command := range lease.Commands {
			_, err := s.ACP.Steer(ctx, acp.SteerRequest{
				Session: runner.RunnerID, Message: command.Text, Contexts: command.Contexts, FromUser: true,
				ClientRequestID: command.ClientRequestID, InputEvent: cloudlocal.InputEvent(command.ClientRequestID),
				PlanRequested: command.PlanRequested, GoalRequested: command.GoalRequested,
			})
			if err != nil {
				return err
			}
		}
		return nil
	}
	if lease.Input == nil {
		return nil
	}
	s.activeLocalTurns.Store(key, active)
	relay := cloudlocal.Relay{
		Ref:       cloudsync.LocalTurnRef{WorkspaceID: workspace, ThreadID: runner.ThreadID, RunnerID: runner.RunnerID, TurnID: lease.Turn.ID, Epoch: lease.TurnEpoch},
		ExpiresAt: lease.LeaseUntil, Finished: active.finished, Events: s.Store, Bus: s.Events, Cloud: bridge, Log: s.logger(),
		Cancel: func() {
			_, _ = s.ACP.Cancel(context.Background(), runner.RunnerID)
			select {
			case <-active.finished:
			case <-time.After(5 * time.Second):
			}
		},
	}
	if s.MachineStatus != nil {
		relay.DeviceID = s.MachineStatus().DeviceID
	}
	saved, err := s.Store.LoadSession(runner.RunnerID)
	if err == nil && saved.SpaceID != lease.SpaceID {
		err = s.Store.SetThreadSpace(runner.RunnerID, lease.SpaceID)
	}
	if err != nil {
		s.activeLocalTurns.CompareAndDelete(key, active)
		return err
	}
	restored, err := relay.Restore(lease.Replayed)
	if err != nil {
		s.activeLocalTurns.CompareAndDelete(key, active)
		return err
	}
	if restored != nil {
		active.finished <- restored
	} else {
		input := lease.Input
		staged, err := s.stageCloudLocalInputs(ctx, bridge, workspace, runner.RunnerID, lease.RunID, input.Images, lease.Attachments)
		if err == nil && len(staged) > 0 {
			relay.ExpiresAt, err = bridge.AppendLocalTurnEvents(ctx, relay.Ref, protocol.AppendLocalTurnEventsRequest{})
		}
		if err == nil {
			_, err = s.ACP.Send(ctx, acp.SendRequest{
				Session: runner.RunnerID, Message: input.Text, Contexts: input.Contexts, Attachments: staged,
				ClientRequestID: cmp.Or(lease.Turn.ClientRequestID, lease.Turn.ID), FromUser: true,
				PlanRequested: input.PlanRequested, GoalRequested: input.GoalRequested, Completion: acp.CompletionAsync,
			})
		}
		if err != nil {
			defer s.activeLocalTurns.CompareAndDelete(key, active)
			removeStagedAttachments(staged)
			relay.Complete(protocol.CompleteLocalTurnRequest{Status: "failed", ErrorMessage: err.Error()})
			return err
		}
	}
	go func() {
		defer s.activeLocalTurns.CompareAndDelete(key, active)
		relay.Run()
	}()
	return nil
}
