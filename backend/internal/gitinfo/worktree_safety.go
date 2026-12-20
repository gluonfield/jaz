package gitinfo

import (
	"context"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

func EnsureProjectWorktree(ctx context.Context, project, slug string) (string, error) {
	if filepath.Base(slug) != slug || !filepath.IsLocal(slug) || slug == "." {
		return "", fmt.Errorf("invalid worktree name %q", slug)
	}
	dir := project
	for _, name := range []string{".worktrees", slug} {
		dir = filepath.Join(dir, name)
		info, err := os.Lstat(dir)
		if os.IsNotExist(err) {
			path, _, err := AddWorktree(ctx, project, project, slug, "")
			return path, err
		}
		if err != nil {
			return "", err
		}
		if !info.IsDir() {
			return "", fmt.Errorf("worktree path %s is not a directory", dir)
		}
	}
	root, _, _ := mainCheckout(ctx, project)
	return dir, CheckWorktree(ctx, dir, root)
}

func CheckWorktree(ctx context.Context, dir, project string) error {
	info, err := os.Lstat(dir)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return fmt.Errorf("worktree path %s is not a directory", dir)
	}
	root, _, linked := mainCheckout(ctx, dir)
	expected, err := filepath.EvalSymlinks(project)
	if err != nil {
		return err
	}
	if !linked || root != expected {
		return fmt.Errorf("checkout at %s does not belong to %s", dir, project)
	}
	top, err := git(ctx, dir, "rev-parse", "--show-toplevel")
	if err != nil {
		return err
	}
	resolved, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return err
	}
	if top != resolved {
		return fmt.Errorf("%s is not the checkout root", dir)
	}
	return nil
}

func StampWorktreeAdoption(ctx context.Context, dir, ticket string) error {
	path, err := adoptionStampPath(ctx, dir, ticket)
	if err != nil {
		return err
	}
	stamp, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	return stamp.Close()
}

func CheckWorktreeAdoption(ctx context.Context, dir, ticket string) error {
	path, err := adoptionStampPath(ctx, dir, ticket)
	if err != nil {
		return err
	}
	info, err := os.Lstat(path)
	if err != nil {
		return fmt.Errorf("checkout has no matching adoption stamp: %w", err)
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("checkout adoption stamp is not a regular file")
	}
	return nil
}

func adoptionStampPath(ctx context.Context, dir, ticket string) (string, error) {
	return git(ctx, dir, "rev-parse", "--path-format=absolute", "--git-path", "jaz-adopt-"+ticket)
}

func checkWorktreeOperation(ctx context.Context, dir string) error {
	gitDir, err := git(ctx, dir, "rev-parse", "--absolute-git-dir")
	if err != nil {
		return err
	}
	for _, state := range []string{"MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "sequencer", "BISECT_START"} {
		if _, err := os.Lstat(filepath.Join(gitDir, state)); err == nil {
			return fmt.Errorf("worktree has a Git operation in progress (%s)", state)
		} else if !os.IsNotExist(err) {
			return err
		}
	}
	return nil
}

func checkWorktreeIndex(ctx context.Context, dir string) error {
	entries, err := git(ctx, dir, "ls-files", "-v", "-z")
	if err != nil {
		return err
	}
	for entry := range strings.SplitSeq(entries, "\x00") {
		tag, path, _ := strings.Cut(entry, " ")
		switch tag {
		case "", "H":
		case "M":
			return fmt.Errorf("worktree contains unresolved conflicts")
		case "S":
			if _, err := os.Lstat(filepath.Join(dir, path)); os.IsNotExist(err) {
				continue
			} else if err != nil {
				return err
			}
			fallthrough
		default:
			return fmt.Errorf("worktree has a tracked path hidden from Git status: %q", path)
		}
	}
	return nil
}

func checkNestedGit(dir string) error {
	return filepath.WalkDir(dir, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.Name() == ".git" && filepath.Dir(path) != dir {
			return fmt.Errorf("worktree contains a nested repository at %s", filepath.Dir(path))
		}
		if entry.Name() == "HEAD" && entry.Type().IsRegular() {
			parent := filepath.Dir(path)
			if objects, oerr := os.Stat(filepath.Join(parent, "objects")); oerr == nil && objects.IsDir() {
				if refs, rerr := os.Stat(filepath.Join(parent, "refs")); rerr == nil && refs.IsDir() {
					return fmt.Errorf("worktree contains a bare repository at %s", parent)
				}
			}
		}
		return nil
	})
}

func IncludedIn(ctx context.Context, repo, branch, head string) bool {
	if branch == "" || head == "" {
		return false
	}
	_, err := git(ctx, repo, "merge-base", "--is-ancestor", head, "refs/heads/"+branch)
	return err == nil
}

func UntrackedDirectory(ctx context.Context, dir string) bool {
	files, err := git(ctx, filepath.Dir(dir), "--literal-pathspecs", "ls-files", "-z", "--", filepath.Base(dir))
	return err == nil && files == ""
}

func PinRevision(ctx context.Context, dir, head string) error {
	_, err := git(ctx, dir, "update-ref", "refs/jaz/recovery/"+head, head)
	return err
}

func CanRecover(ctx context.Context, repo, branch, head string) bool {
	current, err := git(ctx, repo, "rev-parse", "--verify", "--quiet", "refs/heads/"+branch)
	if err == nil {
		return current == head
	}
	pinned, err := git(ctx, repo, "rev-parse", "--verify", "--quiet", "refs/jaz/recovery/"+head)
	return err == nil && pinned == head
}

func RecoverBranch(ctx context.Context, repo, branch, head string) error {
	if !CanRecover(ctx, repo, branch, head) {
		return fmt.Errorf("branch %q has moved or its saved commit is unavailable", branch)
	}
	if BranchExists(ctx, repo, branch) {
		return nil
	}
	_, err := git(ctx, repo, "branch", "--", branch, head)
	return err
}

func MergedCheckout(ctx context.Context, dir, project string) (Revision, bool) {
	info, err := os.Lstat(filepath.Join(dir, ".git"))
	if err != nil || !info.Mode().IsRegular() || CheckClean(ctx, dir) != nil {
		return Revision{}, false
	}
	root, target, linked := mainCheckout(ctx, dir)
	if project == "" {
		project = root
	}
	rev := CurrentRevision(ctx, dir)
	return rev, linked && rev.Branch != "" && IncludedIn(ctx, root, target, rev.Head) && CheckWorktree(ctx, dir, project) == nil
}
