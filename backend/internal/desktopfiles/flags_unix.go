//go:build unix

package desktopfiles

import "syscall"

const nonblocking = syscall.O_NONBLOCK | syscall.O_NOCTTY
