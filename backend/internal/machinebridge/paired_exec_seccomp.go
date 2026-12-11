//go:build linux || windows

package machinebridge

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"errors"
	"os"
	"slices"
)

// Moby's default profile, seccomp/v0.3.0 (Apache-2.0). Keep the default
// allowlist and narrow it for paired host folder mounts.
//
//go:embed moby-seccomp.json
var mobySeccomp []byte

type seccompRule struct {
	Names    []string        `json:"names"`
	Action   string          `json:"action"`
	ErrnoRet *uint32         `json:"errnoRet,omitempty"`
	Comment  string          `json:"comment,omitempty"`
	Args     json.RawMessage `json:"args,omitempty"`
	Includes json.RawMessage `json:"includes,omitempty"`
	Excludes json.RawMessage `json:"excludes,omitempty"`
}

func writePairedSeccomp(filename string, allowDelete bool) error {
	var profile struct {
		DefaultAction   string          `json:"defaultAction"`
		DefaultErrnoRet uint32          `json:"defaultErrnoRet"`
		ArchMap         json.RawMessage `json:"archMap"`
		Syscalls        []seccompRule   `json:"syscalls"`
	}
	decoder := json.NewDecoder(bytes.NewReader(mobySeccomp))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&profile); err != nil {
		return err
	}
	if profile.DefaultAction != "SCMP_ACT_ERRNO" || len(profile.Syscalls) == 0 {
		return errors.New("paired shell requires a default-deny seccomp profile")
	}
	blocked := []string{"socket", "socketcall", "link", "linkat"}
	if !allowDelete {
		blocked = append(blocked, "unlink", "unlinkat", "rename", "renameat", "renameat2", "rmdir")
	}
	rules := profile.Syscalls[:0]
	for _, rule := range profile.Syscalls {
		rule.Names = slices.DeleteFunc(rule.Names, func(name string) bool { return slices.Contains(blocked, name) })
		if len(rule.Names) > 0 {
			rules = append(rules, rule)
		}
	}
	profile.Syscalls = rules
	body, err := json.Marshal(profile)
	if err != nil {
		return err
	}
	return os.WriteFile(filename, body, 0o600)
}
