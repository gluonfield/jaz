package sqlite

import (
	"testing"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

func TestMigrateBotPromptsIntoInstructions(t *testing.T) {
	store, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	ids := map[string]string{}
	for _, existing := range []string{"", "Additional rules", "Role", "Role\n\nAdditional rules"} {
		session, err := store.CreateSession(storage.CreateSession{SourceType: storage.SourceBot})
		if err != nil {
			t.Fatal(err)
		}
		ids[existing] = session.ID
	}
	downgradeSchema(t, store, 126)
	for existing, id := range ids {
		if _, err := store.db.Exec(`INSERT INTO bots (thread_id, kind, shape, color, prompt) VALUES (?, 'bot', 'circle', 'blue', 'Role')`, id); err != nil {
			t.Fatal(err)
		}
		for kind, body := range map[string]string{"memory": "Facts", "bots": existing} {
			if body == "" {
				continue
			}
			if _, err := store.db.Exec(`INSERT INTO local_instructions (scope, scope_id, kind, body_md, version)
				VALUES ('bot', ?, ?, ?, 'v1')`, id, kind, body); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := store.migrate(); err != nil {
		t.Fatal(err)
	}
	role, _, err := store.GetLocalInstruction(t.Context(), "bot", ids[""], "bots")
	if err != nil || role.Origin != "role" {
		t.Fatalf("legacy role: %+v, %v", role, err)
	}
	downgradeSchema(t, store, 126)
	if err := store.migrate(); err != nil {
		t.Fatal(err)
	}
	for existing, id := range ids {
		doc, _, err := store.GetLocalInstruction(t.Context(), "bot", id, "bots")
		want := "Role"
		if existing != "" && existing != "Role" {
			want += "\n\nAdditional rules"
		}
		if err != nil || doc.BodyMD != want || doc.Version == "" || doc.Version == "v1" && existing != want {
			t.Errorf("migrating %q: %+v, %v", existing, doc, err)
		}
		memory, _, err := store.GetLocalInstruction(t.Context(), "bot", id, "memory")
		if err != nil || memory.BodyMD != "Facts" || memory.Version != "v1" {
			t.Errorf("Memory changed: %+v, %v", memory, err)
		}
	}
}
