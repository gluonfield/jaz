package protocol

import "testing"

func TestMatchesETagUsesWeakComparisonAcrossFieldLines(t *testing.T) {
	tag := `"page,one"`
	for _, tc := range []struct {
		name   string
		fields []string
		want   bool
	}{
		{"wildcard", []string{" * "}, true},
		{"weak match in list", []string{`"other", W/"page,one"`}, true},
		{"repeated field line", []string{`"other"`, tag}, true},
		{"different opaque value", []string{`"page", "one"`}, false},
		{"invalid suffix", []string{tag + "invalid"}, false},
		{"no precondition", nil, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := MatchesETag(tc.fields, tag); got != tc.want {
				t.Fatalf("MatchesETag(%q, %s) = %v, want %v", tc.fields, tag, got, tc.want)
			}
		})
	}
}
