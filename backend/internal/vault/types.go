package vault

import (
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base32"
	"encoding/binary"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"

	"github.com/gluonfield/jaz/backend/internal/storage"
	rules "github.com/gluonfield/jaz/protocol/vault"
)

var (
	ErrInvalidInput    = rules.ErrInvalidInput
	ErrOriginMismatch  = errors.New("vault item origin does not match active browser page")
	ErrApprovalDenied  = errors.New("vault autofill was denied by user")
	ErrSessionRequired = errors.New("vault action requires an active Jaz thread")
)

type CreateInput struct {
	Hints          string   `json:"hints,omitempty"`
	Kind           string   `json:"kind"`
	Label          string   `json:"label"`
	Origins        []string `json:"origins,omitempty"`
	Username       string   `json:"username,omitempty"`
	Password       string   `json:"password,omitempty"`
	TOTPSecret     string   `json:"totp_secret,omitempty"`
	CardholderName string   `json:"cardholder_name,omitempty"`
	PAN            string   `json:"pan,omitempty"`
	CardExpMonth   int      `json:"card_exp_month,omitempty"`
	CardExpYear    int      `json:"card_exp_year,omitempty"`
	CVV            string   `json:"cvv,omitempty"`
	BillingAddress string   `json:"billing_address,omitempty"`
	BillingSummary string   `json:"billing_summary,omitempty"`
	Email          string   `json:"email,omitempty"`
	FullName       string   `json:"full_name,omitempty"`
	Phone          string   `json:"phone,omitempty"`
	AddressLines   string   `json:"address_lines,omitempty"`
	PostalCode     string   `json:"postal_code,omitempty"`
	Country        string   `json:"country,omitempty"`
	CityCountry    string   `json:"city_country,omitempty"`
}

type UpdateInput struct {
	Hints          *string  `json:"hints,omitempty"`
	Label          *string  `json:"label,omitempty"`
	Origins        []string `json:"origins,omitempty"`
	ReplaceOrigins bool     `json:"replace_origins,omitempty"`
	Username       *string  `json:"username,omitempty"`
	Password       *string  `json:"password,omitempty"`
	TOTPSecret     *string  `json:"totp_secret,omitempty"`
	CardholderName *string  `json:"cardholder_name,omitempty"`
	PAN            *string  `json:"pan,omitempty"`
	CardExpMonth   *int     `json:"card_exp_month,omitempty"`
	CardExpYear    *int     `json:"card_exp_year,omitempty"`
	CVV            *string  `json:"cvv,omitempty"`
	BillingAddress *string  `json:"billing_address,omitempty"`
	BillingSummary *string  `json:"billing_summary,omitempty"`
	Email          *string  `json:"email,omitempty"`
	FullName       *string  `json:"full_name,omitempty"`
	Phone          *string  `json:"phone,omitempty"`
	AddressLines   *string  `json:"address_lines,omitempty"`
	PostalCode     *string  `json:"postal_code,omitempty"`
	Country        *string  `json:"country,omitempty"`
	CityCountry    *string  `json:"city_country,omitempty"`
}

// OriginMatchesLogin enforces exact matching origin (scheme + host + port) for silent login autofill.
func OriginMatchesLogin(itemOrigins []string, pageOrigin string) bool {
	normPage, err := rules.NormalizeOrigin(pageOrigin)
	if err != nil {
		return false
	}
	for _, allowed := range itemOrigins {
		normAllowed, err := rules.NormalizeOrigin(allowed)
		if err == nil && normAllowed == normPage {
			return true
		}
	}
	return false
}

func NormalizeKind(kind string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(kind)) {
	case storage.VaultKindLogin:
		return storage.VaultKindLogin, nil
	case storage.VaultKindCard:
		return storage.VaultKindCard, nil
	case storage.VaultKindIdentity:
		return storage.VaultKindIdentity, nil
	default:
		return "", fmt.Errorf("%w: kind must be login, card, or identity", ErrInvalidInput)
	}
}

// GenerateTOTP computes a standard 6-digit RFC 6238 SHA-1 TOTP code (30s period).
func GenerateTOTP(secret string, at time.Time) (string, error) {
	cleaned := strings.TrimSpace(secret)
	if strings.HasPrefix(strings.ToLower(cleaned), "otpauth://") {
		if u, err := url.Parse(cleaned); err == nil {
			if param := strings.TrimSpace(u.Query().Get("secret")); param != "" {
				cleaned = param
			}
		}
	}
	cleaned = strings.ToUpper(strings.NewReplacer(" ", "", "-", "").Replace(cleaned))
	if cleaned == "" {
		return "", errors.New("TOTP secret is empty")
	}
	key, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(strings.TrimRight(cleaned, "="))
	if err != nil || len(key) == 0 {
		return "", errors.New("invalid base32 TOTP secret")
	}
	defer clear(key)
	counter := uint64(at.Unix() / 30)
	var msg [8]byte
	binary.BigEndian.PutUint64(msg[:], counter)
	mac := hmac.New(sha1.New, key)
	_, _ = mac.Write(msg[:])
	sum := mac.Sum(nil)
	offset := sum[len(sum)-1] & 0x0f
	code := (uint32(sum[offset]&0x7f)<<24 |
		uint32(sum[offset+1])<<16 |
		uint32(sum[offset+2])<<8 |
		uint32(sum[offset+3])) % 1_000_000
	return fmt.Sprintf("%06d", code), nil
}
