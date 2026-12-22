package vault

import (
	"context"
	"slices"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const merchant = "https://shop.example"

func testCard(t *testing.T, service *Service) storage.VaultItem {
	t.Helper()
	card, err := service.Create(t.Context(), CreateInput{
		Kind: storage.VaultKindCard, PAN: "4242424242424242", CVV: "123",
		CardExpMonth: 12, CardExpYear: 2030, Origins: []string{merchant},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(card.Origins) != 0 {
		t.Fatal("card creation granted an origin")
	}
	return card
}

func fillCard(t *testing.T, tools mcpTools, id, origin string) (FillOutput, error) {
	t.Helper()
	req := &mcp.CallToolRequest{Extra: &mcp.RequestExtra{Header: mcpsession.Header("thread")}}
	_, result, err := tools.Fill(t.Context(), req, FillInput{
		ItemID: id, ExpectedOrigin: origin, Fields: map[string]string{"cc_number": "ax:1"},
	})
	return result, err
}

func TestCardRefusesInvalidMerchants(t *testing.T) {
	browser := &fakeBrowserFiller{}
	broker := &fakeInteractionBroker{decision: AllowSite}
	tools := mcpTools{testVault(t), browser, broker}
	card := testCard(t, tools.service)
	for _, invalid := range []string{
		"", "shop.example", "http://localhost", "http://shop.example", "https://*", "https://*.example",
		"https://user@shop.example", "https://:443", "https://shop.example:65536", "https://shop.example:",
		merchant + "/path", merchant + "?order", merchant + "#order",
	} {
		browser.origin = merchant
		if _, err := fillCard(t, tools, card.ID, invalid); err == nil {
			t.Errorf("accepted invalid expected origin %q", invalid)
		}
		browser.origin = invalid
		if _, err := fillCard(t, tools, card.ID, merchant); err == nil {
			t.Errorf("accepted invalid tab origin %q", invalid)
		}
		if _, err := fillCard(t, tools, card.ID, invalid); err == nil {
			t.Errorf("accepted invalid merchant %q", invalid)
		}
	}
	if len(broker.approvals) != 0 || len(browser.calls) != 0 {
		t.Fatalf("invalid origin caused %d prompts and %d fills", len(broker.approvals), len(browser.calls))
	}
}

func TestCardApprovalIsPerCardAndExactOrigin(t *testing.T) {
	ctx := t.Context()
	browser := &fakeBrowserFiller{origin: merchant}
	broker := &fakeInteractionBroker{decision: AllowSite}
	tools := mcpTools{testVault(t), browser, broker}
	card := testCard(t, tools.service)
	other := testCard(t, tools.service)
	if _, err := tools.service.Update(ctx, card.ID, UpdateInput{ReplaceOrigins: true, Origins: []string{merchant}}); err != nil {
		t.Fatal(err)
	}
	result, err := fillCard(t, tools, card.ID, "HTTPS://SHOP.EXAMPLE:443/")
	if err != nil || !slices.Equal(result.FilledSlots, []string{"cc_number"}) || result.Status != "filled" || len(broker.approvals) != 1 || broker.approvals[0].MerchantOrigin != merchant {
		t.Fatalf("expected explicit site approval for normalized origin: %+v %v", result, err)
	}
	_, listing, err := tools.List(ctx, nil, ListInput{Kind: "card"})
	if err != nil || len(listing.Items) != 2 {
		t.Fatalf("could not list cards: %v", err)
	}
	for _, item := range listing.Items {
		if len(item.Origins) > 0 {
			t.Error("agent listing revealed card approval history")
		}
	}
	broker.decision = "deny"
	result, err = fillCard(t, tools, card.ID, merchant)
	if err != nil || result.Status != "filled" || len(broker.approvals) != 1 || len(browser.calls) != 2 || !browser.calls[1].AllowPaymentIframes {
		t.Fatalf("saved site did not fill silently with payment iframe checks: %+v %v", result, err)
	}
	if result, err := fillCard(t, tools, other.ID, merchant); err != nil || result.Status != "denied" {
		t.Fatalf("site approval crossed cards: %+v %v", result, err)
	}
	for _, site := range []string{merchant + ":8443", "https://pay.shop.example", "https://shop.example.evil.test"} {
		browser.origin = site
		if _, err := fillCard(t, tools, card.ID, merchant); err == nil {
			t.Fatal("saved site bypassed live origin check")
		}
		if result, err := fillCard(t, tools, card.ID, site); err != nil || result.Status != "denied" {
			t.Fatalf("approval crossed to %s: %+v %v", site, result, err)
		}
	}
	if len(browser.calls) != 2 || len(broker.approvals) != 5 {
		t.Fatal("mismatched origin reached approval or fill")
	}
}

func TestCardRevocationOnlyRemovesTheRequestedSite(t *testing.T) {
	ctx := t.Context()
	browser := &fakeBrowserFiller{}
	broker := &fakeInteractionBroker{decision: AllowSite}
	tools := mcpTools{testVault(t), browser, broker}
	card := testCard(t, tools.service)
	const second = merchant + ":8443"
	for _, site := range []string{merchant, second} {
		browser.origin = site
		if _, err := fillCard(t, tools, card.ID, site); err != nil {
			t.Fatal(err)
		}
	}
	updated, err := tools.service.Update(ctx, card.ID, UpdateInput{
		Label: new("Work"), CardExpYear: new(2030),
		ReplaceOrigins: true, Origins: []string{merchant},
	})
	if err != nil || !slices.Equal(updated.Origins, []string{merchant, second}) {
		t.Fatalf("metadata edit lost approvals: %v %v", updated.Origins, err)
	}
	updated, err = tools.service.Update(ctx, card.ID, UpdateInput{RevokeOrigin: merchant})
	if err != nil || !slices.Equal(updated.Origins, []string{second}) {
		t.Fatalf("revoke failed: %v %v", updated.Origins, err)
	}
	broker.decision = "deny"
	if result, err := fillCard(t, tools, card.ID, second); err != nil || result.Status != "filled" {
		t.Fatalf("other site lost its approval: %+v %v", result, err)
	}
	browser.origin = merchant
	if result, err := fillCard(t, tools, card.ID, merchant); err != nil || result.Status != "denied" {
		t.Fatalf("revoked site still allowed: %+v %v", result, err)
	}
	if err := tools.service.Delete(ctx, card.ID); err != nil {
		t.Fatal(err)
	}
	browser.origin = second
	if _, err := fillCard(t, tools, card.ID, second); err == nil {
		t.Fatal("deleted card still allowed")
	}
}

func TestCardEditsRevokeApproval(t *testing.T) {
	browser := &fakeBrowserFiller{origin: merchant}
	broker := &fakeInteractionBroker{decision: AllowSite}
	tools := mcpTools{testVault(t), browser, broker}
	for _, edit := range []UpdateInput{
		{PAN: new("4444444444444242")}, {CVV: new("999")}, {CardExpMonth: new(6)}, {CardExpYear: new(2031)},
		{CardholderName: new("New Name")}, {BillingAddress: new("New address")},
	} {
		card := testCard(t, tools.service)
		if _, err := fillCard(t, tools, card.ID, merchant); err != nil {
			t.Fatal(err)
		}
		saved, err := tools.service.Get(t.Context(), card.ID)
		if err != nil || !slices.Equal(saved.Origins, []string{merchant}) {
			t.Fatalf("approval missing: %v %v", saved.Origins, err)
		}
		updated, err := tools.service.Update(t.Context(), card.ID, edit)
		if err != nil || len(updated.Origins) != 0 {
			t.Fatalf("card edit retained approvals: %v %v", updated.Origins, err)
		}
	}
}

func TestCardChangedOrNavigatedDuringSiteApproval(t *testing.T) {
	browser := &fakeBrowserFiller{origin: merchant}
	broker := &fakeInteractionBroker{decision: AllowSite}
	tools := mcpTools{testVault(t), browser, broker}
	card := testCard(t, tools.service)
	for _, change := range []func(context.Context) error{
		func(ctx context.Context) error {
			_, err := tools.service.Update(ctx, card.ID, UpdateInput{CVV: new("321")})
			return err
		},
		func(context.Context) error {
			browser.origin = "https://elsewhere.example"
			return nil
		},
	} {
		broker.beforeApprove = change
		if _, err := fillCard(t, tools, card.ID, merchant); err == nil || len(browser.calls) != 0 {
			t.Fatal("stale approval filled a card")
		}
		current, err := tools.service.Get(t.Context(), card.ID)
		if err != nil || len(current.Origins) != 0 {
			t.Fatalf("stale approval was saved: %v %v", current.Origins, err)
		}
	}
}

func TestCardEditDuringFillPreventsSavingSite(t *testing.T) {
	browser := &fakeBrowserFiller{origin: merchant}
	tools := mcpTools{testVault(t), browser, &fakeInteractionBroker{decision: AllowSite}}
	card := testCard(t, tools.service)
	browser.afterFill = func() {
		if _, err := tools.service.Update(t.Context(), card.ID, UpdateInput{CardExpYear: new(2031)}); err != nil {
			t.Fatal(err)
		}
	}
	result, err := fillCard(t, tools, card.ID, merchant)
	if err != nil || result.Status != "filled" || result.Reason == "" || len(browser.calls) != 1 {
		t.Fatalf("expected completed fill with a warning: %+v %v", result, err)
	}
	current, err := tools.service.Get(t.Context(), card.ID)
	if err != nil || current.CardExpYear != 2031 || len(current.Origins) != 0 {
		t.Fatalf("stale approval overwrote edit: %+v %v", current, err)
	}
}
