package vault

import (
	"fmt"
	"net/netip"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

var merchantHost = regexp.MustCompile(`^[a-zA-Z0-9_-]+(\.[a-zA-Z0-9_-]+)*\.?$`)

func NormalizeMerchantOrigin(raw string) (string, error) {
	raw = strings.TrimSuffix(strings.TrimSpace(raw), "/")
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || !strings.EqualFold(raw, "https://"+u.Host) || strings.HasSuffix(u.Host, ":") {
		return "", fmt.Errorf("%w: expected an exact HTTPS merchant origin", ErrInvalidInput)
	}
	host := u.Hostname()
	if strings.HasPrefix(u.Host, "[") {
		ip, err := netip.ParseAddr(host)
		if err != nil || !ip.Is6() || ip.Zone() != "" {
			return "", fmt.Errorf("%w: invalid merchant address", ErrInvalidInput)
		}
		host = "[" + ip.String() + "]"
	} else if !merchantHost.MatchString(host) {
		return "", fmt.Errorf("%w: invalid merchant hostname", ErrInvalidInput)
	}
	origin := "https://" + strings.ToLower(host)
	if u.Port() != "" {
		port, err := strconv.ParseUint(u.Port(), 10, 16)
		if err != nil {
			return "", fmt.Errorf("%w: invalid merchant port", ErrInvalidInput)
		}
		if port != 443 {
			origin += ":" + strconv.Itoa(int(port))
		}
	}
	return origin, nil
}
