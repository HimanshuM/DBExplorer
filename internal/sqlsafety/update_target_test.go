package sqlsafety

import "testing"

func TestUpdateTarget(t *testing.T) {
	cases := []struct {
		sql, table, ref string
		ok              bool
	}{
		{"update customers set name = 'x' where id = 1", "customers", "customers", true},
		{"UPDATE public.customers c SET name = 'x'", "public.customers", "c", true},
		{"update only public.customers as c set x = 1", "public.customers", "c", true},
		{"update \"Sales\".\"Big Table\" t set x = 1;", `"Sales"."Big Table"`, "t", true},
		{"update customers * set x = 1", "customers", "customers", true},
		{"/* hi */ update -- note\n customers\n set x = 1", "customers", "customers", true},
		{"update customers c set x = 1 from orders o where o.cid = c.id", "customers", "c", true},
		{"update customers set x = 1 returning *", "", "", false},
		{"with x as (select 1) update customers set x = 1", "", "", false},
		{"delete from customers", "", "", false},
		{"update customers", "", "", false},
		{"update customers set x = 1; update orders set y = 2", "", "", false},
	}
	for _, c := range cases {
		table, ref, ok := UpdateTarget(c.sql)
		if table != c.table || ref != c.ref || ok != c.ok {
			t.Errorf("UpdateTarget(%q) = %q, %q, %v; want %q, %q, %v", c.sql, table, ref, ok, c.table, c.ref, c.ok)
		}
	}
}
