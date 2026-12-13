package vault

import (
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"
)

var ErrInvalidInput = errors.New("invalid vault item input")

var nonDigitRe = regexp.MustCompile(`\D+`)

func NormalizeOrigin(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", fmt.Errorf("%w: origin is required", ErrInvalidInput)
	}
	if !strings.Contains(raw, "://") {
		raw = "https://" + raw
	}
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" {
		return "", fmt.Errorf("%w: invalid origin", ErrInvalidInput)
	}
	scheme := strings.ToLower(u.Scheme)
	host := strings.ToLower(u.Hostname())
	switch scheme {
	case "https":
	case "http":
		if host != "localhost" && host != "127.0.0.1" && host != "::1" {
			return "", fmt.Errorf("%w: origin must use HTTPS or localhost", ErrInvalidInput)
		}
	default:
		return "", fmt.Errorf("%w: unsupported origin scheme", ErrInvalidInput)
	}
	port := u.Port()
	if (scheme == "https" && port == "443") || (scheme == "http" && port == "80") {
		port = ""
	}
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	if port != "" {
		return scheme + "://" + host + ":" + port, nil
	}
	return scheme + "://" + host, nil
}

func NormalizeOrigins(origins []string) ([]string, error) {
	seen := make(map[string]bool, len(origins))
	out := make([]string, 0, len(origins))
	for _, raw := range origins {
		raw = strings.TrimSpace(raw)
		if raw == "" {
			continue
		}
		norm, err := NormalizeOrigin(raw)
		if err != nil {
			return nil, err
		}
		if !seen[norm] {
			seen[norm] = true
			out = append(out, norm)
		}
	}
	return out, nil
}

// DomainMatchesFilter matches exact origin or exact hostname when listing items by domain.
func DomainMatchesFilter(itemOrigins []string, domain string) bool {
	domain = strings.TrimSpace(domain)
	if domain == "" {
		return true
	}
	normQuery, err := NormalizeOrigin(domain)
	if err != nil {
		return false
	}
	queryURL, err := url.Parse(normQuery)
	if err != nil {
		return false
	}
	queryHost := strings.ToLower(queryURL.Hostname())
	hasScheme := strings.Contains(domain, "://")
	for _, raw := range itemOrigins {
		normItem, err := NormalizeOrigin(raw)
		if err != nil {
			continue
		}
		if normItem == normQuery {
			return true
		}
		if !hasScheme {
			if itemURL, err := url.Parse(normItem); err == nil && strings.ToLower(itemURL.Hostname()) == queryHost {
				return true
			}
		}
	}
	return false
}

func NormalizeDigits(raw string) string {
	return nonDigitRe.ReplaceAllString(strings.TrimSpace(raw), "")
}

func DetectCardBrand(pan string) string {
	switch {
	case strings.HasPrefix(pan, "4"):
		return "Visa"
	case len(pan) >= 2 && (pan[:2] == "34" || pan[:2] == "37"):
		return "Amex"
	case len(pan) >= 2 && pan[:2] >= "51" && pan[:2] <= "55":
		return "Mastercard"
	case len(pan) >= 4 && pan[:4] >= "2221" && pan[:4] <= "2720":
		return "Mastercard"
	case strings.HasPrefix(pan, "6011") || strings.HasPrefix(pan, "65") || (len(pan) >= 3 && pan[:3] >= "644" && pan[:3] <= "649"):
		return "Discover"
	case len(pan) >= 4 && pan[:4] >= "3528" && pan[:4] <= "3589":
		return "JCB"
	case strings.HasPrefix(pan, "36") || strings.HasPrefix(pan, "38") || (len(pan) >= 3 && pan[:3] >= "300" && pan[:3] <= "305"):
		return "Diners"
	default:
		return "Card"
	}
}

func SummarizeBillingAddress(address, explicit string) string {
	if trimmed := strings.TrimSpace(explicit); trimmed != "" {
		return trimmed
	}
	lines := strings.Split(strings.ReplaceAll(address, "\r\n", "\n"), "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		line := strings.TrimSpace(lines[i])
		if line != "" {
			if len(line) > 80 {
				return strings.ToValidUTF8(line[:80], "")
			}
			return line
		}
	}
	return ""
}
