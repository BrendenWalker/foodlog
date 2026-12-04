package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"path/filepath"
	"testing"

	"github.com/BrendenWalker/foodlog/server/internal/config"
	_ "modernc.org/sqlite"
)

func TestSQLiteRoundTrip(t *testing.T) {
	path := filepath.Join(t.TempDir(), "t.db")
	st, err := Open("sqlite:" + path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	ctx := context.Background()
	if err := st.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	user := st.For("alice")
	doc := json.RawMessage(`{"id":"f1","name":"Apple","calories":95}`)
	if err := user.Put(ctx, "foods", "f1", doc); err != nil {
		t.Fatal(err)
	}
	meta, err := user.Meta(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if meta["foods"] <= 0 {
		t.Fatalf("expected foods watermark, got %#v", meta)
	}
	list, err := user.List(ctx, "foods")
	if err != nil || len(list) != 1 {
		t.Fatalf("list=%v err=%v", list, err)
	}
	if err := user.Delete(ctx, "foods", "f1"); err != nil {
		t.Fatal(err)
	}
	list, err = user.List(ctx, "foods")
	if err != nil || len(list) != 0 {
		t.Fatalf("after delete list=%v err=%v", list, err)
	}
}

func TestCrossUserIsolation(t *testing.T) {
	path := filepath.Join(t.TempDir(), "iso.db")
	st, err := Open("sqlite:" + path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	ctx := context.Background()
	if err := st.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	alice := st.For("alice")
	bob := st.For("bob")
	if err := alice.Put(ctx, "foods", "f1", json.RawMessage(`{"id":"f1","name":"A"}`)); err != nil {
		t.Fatal(err)
	}
	if err := bob.Put(ctx, "foods", "f1", json.RawMessage(`{"id":"f1","name":"B"}`)); err != nil {
		t.Fatal(err)
	}
	aList, err := alice.List(ctx, "foods")
	if err != nil || len(aList) != 1 || string(aList[0]) != `{"id":"f1","name":"A"}` {
		t.Fatalf("alice=%v err=%v", aList, err)
	}
	bList, err := bob.List(ctx, "foods")
	if err != nil || len(bList) != 1 || string(bList[0]) != `{"id":"f1","name":"B"}` {
		t.Fatalf("bob=%v err=%v", bList, err)
	}
	if err := alice.ReplaceAll(ctx, "foods", nil); err != nil {
		t.Fatal(err)
	}
	bList, err = bob.List(ctx, "foods")
	if err != nil || len(bList) != 1 {
		t.Fatalf("bob wiped? %v err=%v", bList, err)
	}
	aMeta, _ := alice.Meta(ctx)
	bMeta, _ := bob.Meta(ctx)
	if aMeta["foods"] == 0 || bMeta["foods"] == 0 {
		t.Fatalf("meta alice=%v bob=%v", aMeta, bMeta)
	}
	if aMeta["foods"] == bMeta["foods"] {
		// timestamps may collide; isolation of values already checked via list
	}
}

func TestMutationScopedPerUser(t *testing.T) {
	path := filepath.Join(t.TempDir(), "mut.db")
	st, err := Open("sqlite:" + path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	ctx := context.Background()
	if err := st.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	alice := st.For("alice")
	bob := st.For("bob")
	if err := alice.RememberMutation(ctx, "m1"); err != nil {
		t.Fatal(err)
	}
	seen, err := alice.SeenMutation(ctx, "m1")
	if err != nil || !seen {
		t.Fatalf("alice seen=%v err=%v", seen, err)
	}
	seen, err = bob.SeenMutation(ctx, "m1")
	if err != nil || seen {
		t.Fatalf("bob should not see alice mutation seen=%v err=%v", seen, err)
	}
}

func TestLegacyMigrateBackfillsDefault(t *testing.T) {
	path := filepath.Join(t.TempDir(), "legacy.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	stmts := []string{
		`CREATE TABLE meta (table_name TEXT PRIMARY KEY, changed_ms BIGINT NOT NULL)`,
		`CREATE TABLE mutations (id TEXT PRIMARY KEY, applied_ms BIGINT NOT NULL)`,
		`CREATE TABLE foods (id TEXT PRIMARY KEY, doc TEXT NOT NULL, updated_ms BIGINT NOT NULL)`,
		`INSERT INTO meta (table_name, changed_ms) VALUES ('foods', 42)`,
		`INSERT INTO foods (id, doc, updated_ms) VALUES ('f1', '{"id":"f1"}', 42)`,
		`INSERT INTO mutations (id, applied_ms) VALUES ('m1', 42)`,
	}
	for _, table := range Tables {
		if table == "foods" {
			continue
		}
		stmts = append(stmts, `CREATE TABLE "`+table+`" (id TEXT PRIMARY KEY, doc TEXT NOT NULL, updated_ms BIGINT NOT NULL)`)
	}
	for _, stmt := range stmts {
		if _, err := db.ExecContext(ctx, stmt); err != nil {
			t.Fatalf("%s: %v", stmt, err)
		}
	}
	_ = db.Close()

	st, err := Open("sqlite:" + path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	user := st.For(config.DefaultUserID)
	list, err := user.List(ctx, "foods")
	if err != nil || len(list) != 1 {
		t.Fatalf("list=%v err=%v", list, err)
	}
	meta, err := user.Meta(ctx)
	if err != nil || meta["foods"] != 42 {
		t.Fatalf("meta=%v err=%v", meta, err)
	}
	seen, err := user.SeenMutation(ctx, "m1")
	if err != nil || !seen {
		t.Fatalf("mutation seen=%v err=%v", seen, err)
	}
	other, err := st.For("brenden").List(ctx, "foods")
	if err != nil || len(other) != 0 {
		t.Fatalf("other user should be empty: %v err=%v", other, err)
	}
}
