package vault

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	rules "github.com/gluonfield/jaz/protocol/vault"
)

type BlindFillField struct {
	Slot  string
	Ref   string
	Value string
}

type BlindFillRequest struct {
	ExpectedOrigin      string
	AllowPaymentIframes bool
	Fields              []BlindFillField
}

type BrowserFiller interface {
	ActivePageOrigin(ctx context.Context, sessionID string) (string, error)
	BlindFill(ctx context.Context, sessionID string, req BlindFillRequest) error
}

type CardDecision string

const (
	ApproveOnce = "approve_once"
	AllowSite   = "allow_site"
)

func (s *Service) fill(ctx context.Context, sessionID string, input FillInput, browser BrowserFiller, broker InteractionBroker) (FillOutput, error) {
	if browser == nil {
		return FillOutput{}, errors.New("browser backend is not connected; open this conversation in the Jaz desktop app")
	}
	if len(input.Fields) == 0 {
		return FillOutput{}, fmt.Errorf("%w: fields map must include at least one slot", ErrInvalidInput)
	}
	item, err := s.Get(ctx, input.ItemID)
	if err != nil {
		return FillOutput{}, err
	}
	origin, err := verifiedFillOrigin(ctx, browser, sessionID, item.Kind, input.ExpectedOrigin)
	if err != nil {
		return FillOutput{}, err
	}
	card := item.Kind == storage.VaultKindCard
	var decision CardDecision
	if card && !slices.Contains(item.Origins, origin) {
		if broker == nil {
			return FillOutput{}, ErrSessionRequired
		}
		decision, err = broker.ConfirmVaultFill(ctx, sessionID, cardApproval(item, origin, input.CheckoutSummary))
		if err != nil {
			return FillOutput{}, err
		}
		if decision != ApproveOnce && decision != AllowSite {
			return FillOutput{Status: "denied", Reason: "User denied card autofill."}, nil
		}
	}

	record, err := s.store.GetVaultItemRecord(ctx, item.ID)
	if err != nil {
		return FillOutput{}, err
	}
	if card && !record.Item.UpdatedAt.Equal(item.UpdatedAt) {
		return FillOutput{}, storage.ErrVaultItemChanged
	}
	if record.Item.Kind == storage.VaultKindLogin && !OriginMatchesLogin(record.Item.Origins, origin) {
		return FillOutput{}, ErrOriginMismatch
	}
	req := BlindFillRequest{ExpectedOrigin: origin, AllowPaymentIframes: card}
	slots := slices.Sorted(maps.Keys(input.Fields))
	req.Fields = make([]BlindFillField, len(slots))
	defer clear(req.Fields)
	for i, raw := range slots {
		slot := strings.ToLower(strings.TrimSpace(raw))
		ref := strings.TrimSpace(input.Fields[raw])
		if ref == "" {
			return FillOutput{}, fmt.Errorf("%w: empty element ref for slot %q", ErrInvalidInput, slot)
		}
		value, err := s.slotValue(record, slot)
		if err != nil {
			return FillOutput{}, err
		}
		slots[i] = slot
		req.Fields[i] = BlindFillField{Slot: slot, Ref: ref, Value: value}
	}
	if err := browser.BlindFill(ctx, sessionID, req); err != nil {
		return FillOutput{}, err
	}
	output := FillOutput{Status: "filled", FilledSlots: slots}
	if decision == AllowSite {
		record.Item.Origins = append(record.Item.Origins, origin)
		if _, err := s.store.UpdateVaultItem(ctx, record); err != nil {
			output.Reason = "Card filled once. Site approval could not be saved."
		}
	}
	return output, nil
}

func verifiedFillOrigin(ctx context.Context, browser BrowserFiller, sessionID, kind, expected string) (string, error) {
	normalize := rules.NormalizeOrigin
	if kind == storage.VaultKindCard {
		if sessionID == "" {
			return "", ErrSessionRequired
		}
		normalize = NormalizeMerchantOrigin
	}
	origin, err := normalize(expected)
	if err != nil {
		return "", err
	}
	live, err := browser.ActivePageOrigin(ctx, sessionID)
	if err != nil {
		return "", err
	}
	if current, err := normalize(live); err != nil || current != origin {
		return "", ErrOriginMismatch
	}
	return origin, nil
}

func cardApproval(item storage.VaultItem, origin, summary string) sessionevents.VaultApprovalSpec {
	return sessionevents.VaultApprovalSpec{
		ItemID:          item.ID,
		Kind:            item.Kind,
		Label:           item.Label,
		CardBrand:       item.CardBrand,
		CardLast4:       item.CardLast4,
		CardExpMonth:    item.CardExpMonth,
		CardExpYear:     item.CardExpYear,
		MerchantOrigin:  origin,
		CheckoutSummary: strings.TrimSpace(summary),
	}
}

func (s *Service) slotValue(record storage.VaultItemRecord, slot string) (string, error) {
	switch record.Item.Kind {
	case storage.VaultKindLogin:
		switch slot {
		case "username":
			return record.Item.Username, nil
		case "password":
			if record.Secret.Password == "" {
				return "", fmt.Errorf("%w: login has no password stored", ErrInvalidInput)
			}
			return record.Secret.Password, nil
		case "totp":
			if record.Secret.TOTPSecret == "" {
				return "", fmt.Errorf("%w: login has no TOTP secret stored", ErrInvalidInput)
			}
			return GenerateTOTP(record.Secret.TOTPSecret, s.now())
		default:
			return "", fmt.Errorf("%w: slot %q is not valid for login items", ErrInvalidInput, slot)
		}
	case storage.VaultKindCard:
		switch slot {
		case "cc_number":
			return record.Secret.PAN, nil
		case "cc_cvv":
			return record.Secret.CVV, nil
		case "cc_exp_month":
			return fmt.Sprintf("%02d", record.Item.CardExpMonth), nil
		case "cc_exp_year":
			return fmt.Sprintf("%04d", record.Item.CardExpYear), nil
		case "cc_exp_mmyy":
			return fmt.Sprintf("%02d/%02d", record.Item.CardExpMonth, record.Item.CardExpYear%100), nil
		case "cc_name":
			return record.Item.CardholderName, nil
		case "billing_address":
			return record.Secret.BillingAddress, nil
		default:
			return "", fmt.Errorf("%w: slot %q is not valid for card items", ErrInvalidInput, slot)
		}
	case storage.VaultKindIdentity:
		switch slot {
		case "email":
			return record.Item.Email, nil
		case "full_name":
			return record.Secret.FullName, nil
		case "phone":
			return record.Secret.Phone, nil
		case "address_lines":
			return record.Secret.AddressLines, nil
		case "postal_code":
			return record.Secret.PostalCode, nil
		case "country":
			return record.Secret.Country, nil
		default:
			return "", fmt.Errorf("%w: slot %q is not valid for identity items", ErrInvalidInput, slot)
		}
	default:
		return "", fmt.Errorf("%w: unsupported vault kind %q", ErrInvalidInput, record.Item.Kind)
	}
}
