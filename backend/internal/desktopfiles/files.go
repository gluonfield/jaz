package desktopfiles

import (
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

const maxFileBytes = 5 << 20

func Run(args []string, in io.Reader, out io.Writer) error {
	if len(args) != 3 || !filepath.IsAbs(args[1]) {
		return errors.New("desktop-files requires an operation, an absolute folder and a relative path")
	}
	name := filepath.Clean(args[2])
	if !filepath.IsLocal(name) {
		return errors.New("path escapes approved folder")
	}
	root, err := os.OpenRoot(args[1])
	if err != nil {
		return err
	}
	defer root.Close()
	folder, err := filepath.EvalSymlinks(args[1])
	if err != nil {
		return err
	}
	name, err = resolve(root, folder, name, 0)
	if err != nil {
		return err
	}
	switch args[0] {
	case "list":
		return list(root, name, out)
	case "read":
		return read(root, name, out)
	case "write":
		return write(root, name, in)
	default:
		return errors.New("unknown desktop-files operation")
	}
}

// Resolve existing links through the held root, including absolute links into
// that root. Root still confines each subsequent open if a component changes.
func resolve(root *os.Root, folder, name string, links int) (string, error) {
	parts := strings.Split(name, string(filepath.Separator))
	dir := "."
	for i, part := range parts {
		candidate := filepath.Join(dir, part)
		info, err := root.Lstat(candidate)
		if errors.Is(err, fs.ErrNotExist) {
			return filepath.Join(candidate, strings.Join(parts[i+1:], string(filepath.Separator))), nil
		}
		if err != nil {
			return "", err
		}
		if info.Mode()&os.ModeSymlink == 0 {
			dir = candidate
			continue
		}
		if links == 8 {
			return "", errors.New("too many scoped symlinks")
		}
		link, err := root.Readlink(candidate)
		if err != nil {
			return "", err
		}
		if filepath.IsAbs(link) {
			link, err = filepath.EvalSymlinks(link)
			if err != nil {
				return "", err
			}
			link, err = filepath.Rel(folder, link)
			if err != nil {
				return "", err
			}
		} else {
			link = filepath.Join(dir, link)
		}
		if !filepath.IsLocal(link) {
			return "", errors.New("symlink escapes approved folder")
		}
		dir, err = resolve(root, folder, link, links+1)
		if err != nil {
			return "", err
		}
		if _, err := root.Stat(dir); err != nil {
			return "", err
		}
	}
	return dir, nil
}

type entry struct {
	Name  string `json:"name"`
	IsDir bool   `json:"isDir"`
	Size  int64  `json:"size"`
}

func list(root *os.Root, name string, out io.Writer) error {
	dir, err := root.OpenRoot(name)
	if err != nil {
		return err
	}
	defer dir.Close()
	files, err := fs.ReadDir(dir.FS(), ".")
	if err != nil {
		return err
	}
	entries := make([]entry, 0, len(files))
	for _, file := range files {
		item := entry{Name: file.Name(), IsDir: file.IsDir()}
		if file.Type().IsRegular() {
			if info, err := dir.Lstat(file.Name()); err == nil && info.Mode().IsRegular() {
				item.Size = info.Size()
			}
		}
		entries = append(entries, item)
	}
	return json.NewEncoder(out).Encode(entries)
}

func openRegular(root *os.Root, name string, flags int) (*os.File, error) {
	file, err := root.OpenFile(name, flags|nonblocking, 0o666)
	if err != nil {
		return nil, err
	}
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		_ = file.Close()
		return nil, errors.Join(err, errors.New("scoped path must be a regular file"))
	}
	return file, nil
}

func read(root *os.Root, name string, out io.Writer) error {
	file, err := openRegular(root, name, os.O_RDONLY)
	if err != nil {
		return err
	}
	defer file.Close()
	data, err := readLimited(file)
	if err != nil {
		return err
	}
	_, err = out.Write(data)
	return err
}

func write(root *os.Root, name string, in io.Reader) error {
	data, err := readLimited(in)
	if err != nil {
		return err
	}
	file, err := openRegular(root, name, os.O_WRONLY)
	if errors.Is(err, fs.ErrNotExist) {
		file, err = openRegular(root, name, os.O_WRONLY|os.O_CREATE|os.O_EXCL)
	}
	if err != nil {
		return err
	}
	if err := file.Truncate(0); err != nil {
		_ = file.Close()
		return err
	}
	_, err = file.Write(data)
	return errors.Join(err, file.Close())
}

func readLimited(in io.Reader) ([]byte, error) {
	data, err := io.ReadAll(io.LimitReader(in, maxFileBytes+1))
	if len(data) > maxFileBytes {
		return nil, errors.New("file exceeds 5 MiB desktop app limit")
	}
	return data, err
}
