package bots

import (
	"errors"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

func TestTheMainBotIsCreatedOnceAndOutlivesRenamesAndRestarts(t *testing.T) {
	root := t.TempDir()
	service, store, manager := newConfiguredBotService(t, root)
	research, err := service.Create(t.Context(), CreateBot{Name: "Research"})
	if err != nil {
		t.Fatal(err)
	}
	if err := service.Pin([]string{research.ID}); err != nil {
		t.Fatal(err)
	}
	if err := service.EnsureMain(t.Context()); err != nil {
		t.Fatal(err)
	}
	main := mainBot(t, service)
	if main.Name != "Prime" || main.Agent != "fixture" || main.Model != "default-model" || main.Pinned != 1 {
		t.Fatalf("main bot = %+v, want Prime pinned first on the default agent and model", main)
	}
	if research, err = service.Load(research.ID); err != nil || research.Pinned != 2 {
		t.Fatalf("pinned bot = %+v, %v", research, err)
	}
	for _, bot := range []Bot{main, research} {
		session, err := store.LoadSession(bot.ID)
		if err != nil {
			t.Fatal(err)
		}
		modules, err := Prompt(store, session)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(strings.Join(modules, "\n"), "## You are "+bot.Name+", a Jaz bot") {
			t.Fatalf("%s's prompt does not use its saved name", bot.Name)
		}
		if strings.Contains(strings.Join(modules, "\n"), mainRole) != bot.Main {
			t.Fatalf("%s's prompt has the main role: %v, want %v", bot.Name, !bot.Main, bot.Main)
		}
	}
	name := "Assistant"
	if _, err := service.Update(t.Context(), main.ID, UpdateBot{Name: &name}); err != nil {
		t.Fatal(err)
	}
	if err := service.Delete(main.ID); err == nil {
		t.Fatal("the main bot was deleted")
	}

	manager.Close()
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	service, store, _ = newConfiguredBotService(t, root)
	if err := service.EnsureMain(t.Context()); err != nil {
		t.Fatal(err)
	}
	if after := mainBot(t, service); after.ID != main.ID || after.Name != "Assistant" {
		t.Fatalf("main bot after a rename and a restart = %+v, want %s renamed", after, main.ID)
	}
	if bots, err := service.List(); err != nil || len(bots) != 2 {
		t.Fatalf("bots = %+v, %v", bots, err)
	}
	if err := store.SetArchived(main.ID, true); !errors.Is(err, storage.ErrMainBot) {
		t.Fatalf("archiving the main bot's thread: %v", err)
	}
}

func TestAConfiguredBotNamedPrimeBecomesTheMainBot(t *testing.T) {
	service, _, _ := newConfiguredBotService(t, t.TempDir())
	config := []Config{{Name: "Prime", Prompt: "Keep my week in order."}}
	// Startup declares the configured bots, then makes sure of the main bot,
	// and does both again at every start.
	for range 2 {
		if err := service.Declare(t.Context(), config); err != nil {
			t.Fatal(err)
		}
		if err := service.EnsureMain(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	if main := mainBot(t, service); main.Name != "Prime" || botRules(t, service, main.ID) != config[0].Prompt || main.Pinned != 1 {
		t.Fatalf("main bot = %+v, want the configured Prime pinned first", main)
	}
	if bots, err := service.List(); err != nil || len(bots) != 1 {
		t.Fatalf("bots = %+v, %v", bots, err)
	}
}

func TestListAndPrimaryConcurrentlyBackfillPrimeWithoutAnEnabledAgent(t *testing.T) {
	service, store, _ := newConfiguredBotService(t, t.TempDir(), acp.AgentCatalog{})
	start := make(chan struct{})
	var callers sync.WaitGroup
	for i := range 12 {
		callers.Go(func() {
			<-start
			if i%2 == 0 {
				bot, err := service.Primary(t.Context())
				if err != nil || !bot.Main || bot.Name != "Prime" {
					t.Errorf("primary bot = %+v, %v", bot, err)
				}
			} else {
				bots, err := service.ListWithPrimary(t.Context())
				if err != nil || len(bots) != 1 || !bots[0].Main {
					t.Errorf("bot list = %+v, %v", bots, err)
				}
			}
		})
	}
	close(start)
	callers.Wait()
	main := mainBot(t, service)
	if main.Agent != acp.AgentCodex || main.Pinned != 1 || main.Model != "" {
		t.Fatalf("unconfigured primary bot = %+v", main)
	}
	unset := false
	if _, err := service.Update(t.Context(), main.ID, UpdateBot{Main: &unset}); !errors.Is(err, storage.ErrMainBot) {
		t.Fatalf("unset primary = %v", err)
	}
	if err := service.Delete(main.ID); !errors.Is(err, storage.ErrMainBot) {
		t.Fatalf("delete primary = %v", err)
	}
	record, err := store.LoadBot(main.ID)
	if err != nil {
		t.Fatal(err)
	}
	record.Main = false
	if err := store.SaveBot(record); err != nil {
		t.Fatal(err)
	}
	if after := mainBot(t, service); after.ID != main.ID {
		t.Fatalf("stale bot write lost the primary: %+v", after)
	}
}

func TestAnExistingMainNamedJazKeepsItsIdentityAfterRestart(t *testing.T) {
	root := t.TempDir()
	service, store, manager := newConfiguredBotService(t, root)
	main, err := service.Create(t.Context(), CreateBot{Name: "Jaz", Main: true, Prompt: "Keep my week in order."})
	if err != nil {
		t.Fatal(err)
	}
	prime, err := service.Create(t.Context(), CreateBot{Name: "Prime"})
	if err != nil {
		t.Fatal(err)
	}
	if err := service.Pin([]string{main.ID, prime.ID}); err != nil {
		t.Fatal(err)
	}
	manager.Close()
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	service, _, _ = newConfiguredBotService(t, root)
	if err := service.EnsureMain(t.Context()); err != nil {
		t.Fatal(err)
	}
	if after := mainBot(t, service); after.ID != main.ID || after.Name != "Jaz" || botRules(t, service, after.ID) != "Keep my week in order." || after.Pinned != 1 {
		t.Fatalf("existing main bot = %+v, want the saved Jaz unchanged", after)
	}
	if bots, err := service.List(); err != nil || len(bots) != 2 {
		t.Fatalf("bots = %+v, %v", bots, err)
	}
}

func mainBot(t *testing.T, service *Service) Bot {
	t.Helper()
	bots, err := service.List()
	if err != nil {
		t.Fatal(err)
	}
	bots = slices.DeleteFunc(bots, func(bot Bot) bool { return !bot.Main })
	if len(bots) != 1 {
		t.Fatalf("main bots = %+v, want one", bots)
	}
	return bots[0]
}
