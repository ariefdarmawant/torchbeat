package torchbeat

import (
	"testing"

	"gno.land/p/nt/uassert/v0"
	"gno.land/p/nt/urequire/v0"
	"gno.land/r/sys/names"
)

// This file sorts last: gno test runs files in name order, and
// TestZNamespace must run after every other test.

// Runs last: enabling r/sys/names cannot be undone.
func TestZNamespace(cur realm, t *testing.T) {
	testing.SetRealm(testing.NewUserRealm("g1skl80cuz8zq3lul9pgz5pc35l2pfzgxgfpsqkx")) // r/sys/names admin
	names.Enable(cross(cur))
	urequire.True(t, names.IsEnabled())

	reset()
	world.Set("1,0", "launch") // admin's namespace is unregistered now
	p := valid(alice, cellar, 2, 0, 2)
	uassert.Equal(t, "namespace", p.publish())
	// CheckRoom has no caller, so it cannot check the namespace.
	uassert.Equal(t, "", p.checkRoom())
	// A personal-address namespace authorizes its address.
	p.id = "gno.land/r/" + alice.String() + "/cellar"
	uassert.Equal(t, "", p.publish())
	// Namespace comes before dup.
	p.author = admin
	uassert.Equal(t, "namespace", p.publish())
}
