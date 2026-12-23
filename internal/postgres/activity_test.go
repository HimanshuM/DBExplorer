package postgres

import (
	"context"
	"errors"
	"testing"
)

func TestLockRelationNamesCachesLookupsAndBacksOffFailures(t *testing.T) {
	var cache lockRelationNames
	calls := map[string]int{}
	lookup := func(_ context.Context, database string, oids []uint32) (map[uint32]string, error) {
		calls[database]++
		if database == "locked_out" {
			return nil, errors.New("permission denied")
		}
		names := map[uint32]string{}
		for _, oid := range oids {
			if oid != 999 { // dropped since the snapshot
				names[oid] = database + ".t" + string(rune('0'+oid))
			}
		}
		return names, nil
	}
	wanted := map[string][]uint32{"a": {1, 2, 1, 999}, "locked_out": {5}}

	got := cache.resolve(context.Background(), wanted, lookup)
	if got[lockRelation{"a", 1}] != "a.t1" || got[lockRelation{"a", 2}] != "a.t2" || len(got) != 2 {
		t.Fatalf("unexpected names: %v", got)
	}
	got = cache.resolve(context.Background(), map[string][]uint32{"a": {1, 2}, "locked_out": {5}}, lookup)
	if len(got) != 2 {
		t.Fatalf("expected the cached names, got %v", got)
	}
	if calls["a"] != 1 || calls["locked_out"] != 1 {
		t.Fatalf("expected one lookup per database, got %v", calls)
	}
	cache.resolve(context.Background(), map[string][]uint32{"a": {3}}, lookup)
	if calls["a"] != 2 {
		t.Fatalf("a new OID should be looked up, got %v", calls)
	}
}
