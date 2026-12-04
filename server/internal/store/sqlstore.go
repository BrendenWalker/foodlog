package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/BrendenWalker/foodlog/server/internal/config"
)

type dialect int

const (
	dialectPostgres dialect = iota
	dialectSQLite
)

type SQLStore struct {
	db  *sql.DB
	d   dialect
	now func() int64
}

type scopedStore struct {
	root   *SQLStore
	userID string
}

func newSQLStore(db *sql.DB, d dialect) *SQLStore {
	return &SQLStore{db: db, d: d, now: func() int64 { return time.Now().UnixMilli() }}
}

func (s *SQLStore) Close() error { return s.db.Close() }

func (s *SQLStore) Ping(ctx context.Context) error { return s.db.PingContext(ctx) }

func (s *SQLStore) For(userID string) UserStore {
	return &scopedStore{root: s, userID: userID}
}

func (s *SQLStore) Migrate(ctx context.Context) error {
	if err := s.ensureModernTables(ctx); err != nil {
		return err
	}
	if err := s.migrateLegacyIfNeeded(ctx); err != nil {
		return err
	}
	return nil
}

func (s *SQLStore) ensureModernTables(ctx context.Context) error {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS meta (
			user_id TEXT NOT NULL,
			table_name TEXT NOT NULL,
			changed_ms BIGINT NOT NULL,
			PRIMARY KEY (user_id, table_name)
		)`,
		`CREATE TABLE IF NOT EXISTS mutations (
			user_id TEXT NOT NULL,
			id TEXT NOT NULL,
			applied_ms BIGINT NOT NULL,
			PRIMARY KEY (user_id, id)
		)`,
	}
	for _, table := range Tables {
		stmts = append(stmts, fmt.Sprintf(
			`CREATE TABLE IF NOT EXISTS %s (
				user_id TEXT NOT NULL,
				id TEXT NOT NULL,
				doc TEXT NOT NULL,
				updated_ms BIGINT NOT NULL,
				PRIMARY KEY (user_id, id)
			)`, quoteIdent(table, s.d),
		))
	}
	for _, stmt := range stmts {
		if _, err := s.db.ExecContext(ctx, stmt); err != nil {
			return err
		}
	}
	return nil
}

func (s *SQLStore) migrateLegacyIfNeeded(ctx context.Context) error {
	hasUser, err := s.columnExists(ctx, "meta", "user_id")
	if err != nil {
		return err
	}
	if hasUser {
		// Table may have been created modern; still need to handle a legacy
		// meta that was created without user_id then altered — already done.
		// Also handle case where CREATE IF NOT EXISTS left an old schema:
		// columnExists false triggers rebuild below. If true, ensure no
		// orphaned legacy-only shape on document tables.
		return s.ensureDocTablesHaveUserID(ctx)
	}
	return s.rebuildAllFromLegacy(ctx)
}

func (s *SQLStore) ensureDocTablesHaveUserID(ctx context.Context) error {
	for _, table := range Tables {
		ok, err := s.columnExists(ctx, table, "user_id")
		if err != nil {
			return err
		}
		if !ok {
			if err := s.rebuildTable(ctx, table); err != nil {
				return err
			}
		}
	}
	ok, err := s.columnExists(ctx, "mutations", "user_id")
	if err != nil {
		return err
	}
	if !ok {
		if err := s.rebuildMutations(ctx); err != nil {
			return err
		}
	}
	return nil
}

func (s *SQLStore) rebuildAllFromLegacy(ctx context.Context) error {
	if err := s.rebuildMeta(ctx); err != nil {
		return err
	}
	if err := s.rebuildMutations(ctx); err != nil {
		return err
	}
	for _, table := range Tables {
		if err := s.rebuildTable(ctx, table); err != nil {
			return err
		}
	}
	return nil
}

func (s *SQLStore) rebuildMeta(ctx context.Context) error {
	tmp := "meta__legacy"
	modern := `CREATE TABLE meta (
		user_id TEXT NOT NULL,
		table_name TEXT NOT NULL,
		changed_ms BIGINT NOT NULL,
		PRIMARY KEY (user_id, table_name)
	)`
	return s.rebuildNamed(ctx, "meta", tmp, modern, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO meta (user_id, table_name, changed_ms)
			SELECT `+s.ph(1)+`, table_name, changed_ms FROM `+quoteIdent(tmp, s.d), config.DefaultUserID)
		return err
	})
}

func (s *SQLStore) rebuildMutations(ctx context.Context) error {
	tmp := "mutations__legacy"
	modern := `CREATE TABLE mutations (
		user_id TEXT NOT NULL,
		id TEXT NOT NULL,
		applied_ms BIGINT NOT NULL,
		PRIMARY KEY (user_id, id)
	)`
	return s.rebuildNamed(ctx, "mutations", tmp, modern, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO mutations (user_id, id, applied_ms)
			SELECT `+s.ph(1)+`, id, applied_ms FROM `+quoteIdent(tmp, s.d), config.DefaultUserID)
		return err
	})
}

func (s *SQLStore) rebuildTable(ctx context.Context, table string) error {
	tmp := table + "__legacy"
	modern := fmt.Sprintf(`CREATE TABLE %s (
		user_id TEXT NOT NULL,
		id TEXT NOT NULL,
		doc TEXT NOT NULL,
		updated_ms BIGINT NOT NULL,
		PRIMARY KEY (user_id, id)
	)`, quoteIdent(table, s.d))
	return s.rebuildNamed(ctx, table, tmp, modern, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, fmt.Sprintf(
			`INSERT INTO %s (user_id, id, doc, updated_ms) SELECT %s, id, doc, updated_ms FROM %s`,
			quoteIdent(table, s.d), s.ph(1), quoteIdent(tmp, s.d),
		), config.DefaultUserID)
		return err
	})
}

func (s *SQLStore) rebuildNamed(ctx context.Context, table, tmp, createModern string, copyFn func(*sql.Tx) error) error {
	exists, err := s.tableExists(ctx, table)
	if err != nil {
		return err
	}
	if !exists {
		_, err := s.db.ExecContext(ctx, createModern)
		return err
	}
	hasUser, err := s.columnExists(ctx, table, "user_id")
	if err != nil {
		return err
	}
	if hasUser {
		return nil
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, fmt.Sprintf(`ALTER TABLE %s RENAME TO %s`, quoteIdent(table, s.d), quoteIdent(tmp, s.d))); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, createModern); err != nil {
		return err
	}
	if err := copyFn(tx); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DROP TABLE `+quoteIdent(tmp, s.d)); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *SQLStore) tableExists(ctx context.Context, table string) (bool, error) {
	var q string
	var args []any
	if s.d == dialectPostgres {
		q = `SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1`
		args = []any{table}
	} else {
		q = `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`
		args = []any{table}
	}
	var one int
	err := s.db.QueryRowContext(ctx, q, args...).Scan(&one)
	if err == sql.ErrNoRows {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

func (s *SQLStore) columnExists(ctx context.Context, table, column string) (bool, error) {
	if s.d == dialectPostgres {
		var one int
		err := s.db.QueryRowContext(ctx,
			`SELECT 1 FROM information_schema.columns
			 WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
			table, column).Scan(&one)
		if err == sql.ErrNoRows {
			return false, nil
		}
		if err != nil {
			return false, err
		}
		return true, nil
	}
	rows, err := s.db.QueryContext(ctx, `PRAGMA table_info(`+quoteIdent(table, s.d)+`)`)
	if err != nil {
		// Table missing
		if strings.Contains(err.Error(), "no such table") {
			return false, nil
		}
		return false, err
	}
	defer rows.Close()
	for rows.Next() {
		var cid int
		var name, ctype string
		var notnull, pk int
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); err != nil {
			return false, err
		}
		if name == column {
			return true, nil
		}
	}
	return false, rows.Err()
}

func (u *scopedStore) Meta(ctx context.Context) (Meta, error) {
	s := u.root
	rows, err := s.db.QueryContext(ctx,
		`SELECT table_name, changed_ms FROM meta WHERE user_id = `+s.ph(1), u.userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := Meta{}
	for _, t := range Tables {
		out[t] = 0
	}
	for rows.Next() {
		var name string
		var ms int64
		if err := rows.Scan(&name, &ms); err != nil {
			return nil, err
		}
		out[name] = ms
	}
	return out, rows.Err()
}

func (u *scopedStore) List(ctx context.Context, table string) ([]json.RawMessage, error) {
	if !ValidTable(table) {
		return nil, fmt.Errorf("unknown table")
	}
	s := u.root
	rows, err := s.db.QueryContext(ctx,
		`SELECT doc FROM `+quoteIdent(table, s.d)+` WHERE user_id = `+s.ph(1)+` ORDER BY id`, u.userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []json.RawMessage
	for rows.Next() {
		var doc string
		if err := rows.Scan(&doc); err != nil {
			return nil, err
		}
		out = append(out, json.RawMessage(doc))
	}
	if out == nil {
		out = []json.RawMessage{}
	}
	return out, rows.Err()
}

func (u *scopedStore) Put(ctx context.Context, table, id string, doc json.RawMessage) error {
	if !ValidTable(table) {
		return fmt.Errorf("unknown table")
	}
	if !json.Valid(doc) {
		return fmt.Errorf("invalid json")
	}
	s := u.root
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	now := s.now()
	if err := u.upsertDoc(ctx, tx, table, id, string(doc), now); err != nil {
		return err
	}
	if err := u.touch(ctx, tx, table, now); err != nil {
		return err
	}
	return tx.Commit()
}

func (u *scopedStore) Delete(ctx context.Context, table, id string) error {
	if !ValidTable(table) {
		return fmt.Errorf("unknown table")
	}
	s := u.root
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	res, err := tx.ExecContext(ctx,
		`DELETE FROM `+quoteIdent(table, s.d)+` WHERE user_id = `+s.ph(1)+` AND id = `+s.ph(2),
		u.userID, id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n > 0 {
		if err := u.touch(ctx, tx, table, s.now()); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (u *scopedStore) ReplaceAll(ctx context.Context, table string, docs []json.RawMessage) error {
	if !ValidTable(table) {
		return fmt.Errorf("unknown table")
	}
	s := u.root
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx,
		`DELETE FROM `+quoteIdent(table, s.d)+` WHERE user_id = `+s.ph(1), u.userID); err != nil {
		return err
	}
	now := s.now()
	for _, doc := range docs {
		if !json.Valid(doc) {
			return fmt.Errorf("invalid json")
		}
		id, err := DocID(table, doc)
		if err != nil {
			return err
		}
		if err := u.upsertDoc(ctx, tx, table, id, string(doc), now); err != nil {
			return err
		}
	}
	if err := u.touch(ctx, tx, table, now); err != nil {
		return err
	}
	return tx.Commit()
}

func (u *scopedStore) SeenMutation(ctx context.Context, id string) (bool, error) {
	s := u.root
	var existing string
	err := s.db.QueryRowContext(ctx,
		`SELECT id FROM mutations WHERE user_id = `+s.ph(1)+` AND id = `+s.ph(2),
		u.userID, id).Scan(&existing)
	if err == sql.ErrNoRows {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

func (u *scopedStore) RememberMutation(ctx context.Context, id string) error {
	s := u.root
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO mutations (user_id, id, applied_ms) VALUES (`+s.ph(1)+`, `+s.ph(2)+`, `+s.ph(3)+`)
		 ON CONFLICT (user_id, id) DO NOTHING`, u.userID, id, s.now())
	return err
}

func (u *scopedStore) upsertDoc(ctx context.Context, tx *sql.Tx, table, id, doc string, now int64) error {
	s := u.root
	q := `INSERT INTO ` + quoteIdent(table, s.d) + ` (user_id, id, doc, updated_ms) VALUES (` +
		s.ph(1) + `, ` + s.ph(2) + `, ` + s.ph(3) + `, ` + s.ph(4) + `)
		ON CONFLICT (user_id, id) DO UPDATE SET doc = ` + s.excluded("doc") + `, updated_ms = ` + s.excluded("updated_ms")
	_, err := tx.ExecContext(ctx, q, u.userID, id, doc, now)
	return err
}

func (u *scopedStore) touch(ctx context.Context, tx *sql.Tx, table string, now int64) error {
	s := u.root
	_, err := tx.ExecContext(ctx,
		`INSERT INTO meta (user_id, table_name, changed_ms) VALUES (`+s.ph(1)+`, `+s.ph(2)+`, `+s.ph(3)+`)
		 ON CONFLICT (user_id, table_name) DO UPDATE SET changed_ms = `+s.excluded("changed_ms"),
		u.userID, table, now)
	return err
}

func (s *SQLStore) ph(n int) string {
	if s.d == dialectPostgres {
		return fmt.Sprintf("$%d", n)
	}
	return "?"
}

func (s *SQLStore) excluded(col string) string {
	if s.d == dialectPostgres {
		return "EXCLUDED." + col
	}
	return "excluded." + col
}

func quoteIdent(name string, d dialect) string {
	// Table names are from a fixed allowlist; quote for camelCase foodComponents.
	_ = d
	return `"` + strings.ReplaceAll(name, `"`, `""`) + `"`
}
